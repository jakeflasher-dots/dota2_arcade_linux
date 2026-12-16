import { HealCredit, healFromSource } from "../../shared/health_credit";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { packNumbers, unpackNumbers } from "../../shared/number_wire";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Wave 3+4 Base Ability Replacements & Intrinsic Hooks (`10` Overhauls + `2` Intrinsic Companion Hooks):
 *   1. Legion Commander: `ot_legion_commander_duel` (*Gladiator's Duel*, Scepter) + `legion_commander_moment_of_courage` hook
 *   2. Mirana: `ot_mirana_invis` (*Solar Eclipse*)
 *   3. Dazzle: `dazzle_shadow_wave` (*Nothl Echo Wave* 0 Hz instant bounce hook, Scepter)
 *   4. Winter Wyvern: `ot_winter_wyvern_cold_embrace` (*Diamondize Carapace*, Shard) & `ot_winter_wyvern_winters_curse` (*Rimebound Curse*)
 *   5. Outworld Destroyer: `ot_obsidian_destroyer_astral_imprisonment` (*Astral Singularity*, Shard)
 *   6. Shadow Demon: `ot_shadow_demon_disruption` (*Fractured Reflection*)
 *   7. Pugna: `ot_pugna_decrepify` (*Nether Veil*) + mobile `pugna_life_drain` tether hook (Shard Nether Ward refract)
 *   8. Terrorblade: `ot_terrorblade_sunder` (*Desperation Soul Sever*)
 *   9. Razor: `razor_static_link` (*Storm Conduit / Voltage Snap* 0 Hz attack-charged hook, Shard)
 */

import { setPfxControlEntHitloc } from "../../modifiers/particle_bindings";
import { OverhaulHooks } from "../../core/overhaul_hooks_bridge";
import {
    BaseAbility,
    BaseModifier,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";
import { ProcBit } from "./ot_overhaul_common";

const MOD_FILE = "units/abilities/ot_overhaul_batch_e1.lua";

const E1 = {
    lcWardFuncs: undefined as ModifierFunction[] | undefined,
    lcRivalStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    lcScepterStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    miranaBlindFuncs: undefined as ModifierFunction[] | undefined,
    dazzleBlightFuncs: undefined as ModifierFunction[] | undefined,
    wyvernCarapaceFuncs: undefined as ModifierFunction[] | undefined,
    wyvernFuryFuncs: undefined as ModifierFunction[] | undefined,
    wyvernVesselStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    wyvernThrallStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    wyvernThrallFuncs: undefined as ModifierFunction[] | undefined,
    odPrisonStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    odPrisonFuncs: undefined as ModifierFunction[] | undefined,
    odShardStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    odShardFuncs: undefined as ModifierFunction[] | undefined,
    sdFractureFuncs: undefined as ModifierFunction[] | undefined,
    sdMrShredFuncs: undefined as ModifierFunction[] | undefined,
    pugnaVeilFuncs: undefined as ModifierFunction[] | undefined,
    pugnaDrainFuncs: undefined as ModifierFunction[] | undefined,
    tbPactFuncs: undefined as ModifierFunction[] | undefined,
    razorConduitFuncs: undefined as ModifierFunction[] | undefined,
    inMoCStrike: false,
};

const Int = {
    sv(ab: CDOTABaseAbility | undefined, key: string, fb: number): number {
        return Oh.readOverhaulOrAbilityVal(ab, key, fb);
    },

    val(ab: CDOTABaseAbility | undefined, overhaulId: string, key: string, fb: number): number {
        const v = Oh.getOverhaulVal(ab, overhaulId, key);
        if (v !== 0 || Oh.hasOverhaulValKey(overhaulId, key)) return v;
        return fb;
    },

    fxOwner(u: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
        if (u === undefined || u.IsNull()) return undefined;
        return Oh.resolveIllusionOwnerHero(u) ?? u;
    },

    hasScepter(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull()) return false;
        if (u.HasScepter() || u.HasModifier("modifier_item_ultimate_scepter_consumed")) return true;
        if (!Tw.IS_SRV) return false;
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

    playSfx(soundName: string, emitter: CDOTA_BaseNPC | undefined, minIntervalSec = 0.15, maxPerTick = 2): void {
        if (!Tw.IS_SRV || emitter === undefined || emitter.IsNull()) return;
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            hub.emitCombatSound(soundName, emitter, minIntervalSec, maxPerTick);
        }
    },

    resolveCastCenter(
        caster: CDOTA_BaseNPC,
        origin: Vector,
        target: CDOTA_BaseNPC | undefined,
        cursor: Vector,
        piercesBkb = false,
    ): Vector {
        if (target !== undefined && !target.IsNull() && target.IsAlive()) {
            return GetGroundPosition(target.GetAbsOrigin(), caster);
        }
        if (cursor.x !== 0 || cursor.y !== 0) {
            return GetGroundPosition(cursor, caster);
        }
        const near = Oh.pickClosestEnemy(
            Oh.queryOverhaulEnemies(caster.GetTeamNumber(), origin, 900, !piercesBkb),
            origin.x,
            origin.y,
        );
        if (near !== undefined && !near.IsNull()) {
            return GetGroundPosition(near.GetAbsOrigin(), caster);
        }
        return GetGroundPosition(origin, caster);
    },

    resolveEnemyTarget(
        caster: CDOTA_BaseNPC,
        origin: Vector,
        target: CDOTA_BaseNPC | undefined,
        cursor: Vector,
        searchRadius: number,
        piercesBkb: boolean,
    ): CDOTA_BaseNPC | undefined {
        if (
            target !== undefined &&
            !target.IsNull() &&
            target.IsAlive() &&
            target.GetTeamNumber() !== caster.GetTeamNumber() &&
            (piercesBkb || !target.IsMagicImmune())
        ) {
            return target;
        }
        const refPos = cursor.x !== 0 || cursor.y !== 0 ? cursor : origin;
        const foes = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), refPos, searchRadius, !piercesBkb);
        return Oh.pickClosestEnemy(foes, refPos.x, refPos.y);
    },

    resolveFriendlyRecipient(caster: CDOTA_BaseNPC, target: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC {
        const raw =
            target !== undefined &&
            !target.IsNull() &&
            target.IsAlive() &&
            target.GetTeamNumber() === caster.GetTeamNumber()
                ? target
                : caster;
        return Oh.resolveTangibleAllyAnchor(raw);
    },

    queryTangibleAllies(
        caster: CDOTA_BaseNPC,
        center: Vector,
        radius: number,
        alwaysIncludeAnchor: boolean,
    ): CDOTA_BaseNPC[] {
        const out: CDOTA_BaseNPC[] = [];
        if (!Tw.IS_SRV || caster.IsNull() || radius <= 0) return out;
        const found = FindUnitsInRadius(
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
        const seen: Record<number, true | undefined> = {};
        for (let i = 0; i < found.length; i++) {
            const u = found[i];
            if (
                u === undefined ||
                u.IsNull() ||
                !u.IsAlive() ||
                u.IsOutOfGame() ||
                u.GetUnitName() === "npc_ot_omg_vfx_carrier" ||
                !Tw.isEligibleCombatRecipient(u, caster)
            ) {
                continue;
            }
            const idx = Oh.entIdxOf(u);
            if (idx >= 0) {
                if (seen[idx] === true) continue;
                seen[idx] = true;
            }
            out.push(u);
        }
        if (alwaysIncludeAnchor) {
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (!anchor.IsNull() && anchor.IsAlive() && !Oh.isUnitDefeatedOrDead(anchor)) {
                const aIdx = Oh.entIdxOf(anchor);
                if (aIdx < 0 || seen[aIdx] !== true) {
                    out.push(anchor);
                }
            }
        }
        return out;
    },

    pickStrongestEnemy(enemies: CDOTA_BaseNPC[], exclude?: CDOTA_BaseNPC): CDOTA_BaseNPC | undefined {
        let best: CDOTA_BaseNPC | undefined;
        let bestScore = -1;
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e === exclude) continue;
            let score = e.GetMaxHealth();
            if (Oh.isBossUnit(e)) score += 1e7;
            else if (Oh.isCaptainOrEliteUnit(e) || Oh.countsAsHeroForOverhaul(e, 1)) score += 1e6;
            if (score > bestScore) {
                bestScore = score;
                best = e;
            }
        }
        return best;
    },

    shaveCooldown(ab: CDOTABaseAbility | undefined, sec: number): boolean {
        if (ab === undefined || ab.IsNull() || ab.GetLevel() <= 0 || sec <= 0) return false;
        if (ab.IsPassive() || ab.IsHidden() || ab.IsToggle()) return false;
        if (
            typeof ab.GetMaxAbilityCharges === "function" &&
            ab.GetMaxAbilityCharges(math.max(0, ab.GetLevel() - 1)) > 0
        ) {
            return false;
        }
        const rem = ab.GetCooldownTimeRemaining();
        if (rem <= 0.05) return false;
        ab.EndCooldown();
        const next = rem - sec;
        if (next > 0.05) {
            ab.StartCooldown(next);
        }
        return true;
    },

    shaveLongestBasicCooldown(unit: CDOTA_BaseNPC, skipAb: CDOTABaseAbility | undefined, sec: number): void {
        if (unit.IsNull() || sec <= 0) return;
        let best: CDOTABaseAbility | undefined;
        let bestRem = 0.05;
        const count = unit.GetAbilityCount();
        for (let i = 0; i < count; i++) {
            const ab = unit.GetAbilityByIndex(i);
            if (ab === undefined || ab.IsNull() || ab === skipAb || ab.IsItem() || ab.GetLevel() <= 0) continue;
            if (ab.GetAbilityType() === AbilityTypes.ULTIMATE) continue;
            if (ab.IsPassive() || ab.IsHidden() || ab.IsToggle()) continue;
            if (
                typeof ab.GetMaxAbilityCharges === "function" &&
                ab.GetMaxAbilityCharges(math.max(0, ab.GetLevel() - 1)) > 0
            ) {
                continue;
            }
            const rem = ab.GetCooldownTimeRemaining();
            if (rem > bestRem) {
                bestRem = rem;
                best = ab;
            }
        }
        if (best !== undefined) {
            Int.shaveCooldown(best, sec);
        }
    },

    pointToSegmentDistSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
        const vx = bx - ax;
        const vy = by - ay;
        const wx = px - ax;
        const wy = py - ay;
        const lenSq = vx * vx + vy * vy;
        if (lenSq <= 1e-4) return wx * wx + wy * wy;
        const t = math.max(0, math.min(1, (wx * vx + wy * vy) / lenSq));
        const dx = px - (ax + t * vx);
        const dy = py - (ay + t * vy);
        return dx * dx + dy * dy;
    },

    findFriendlyNetherWard(caster: CDOTA_BaseNPC, center: Vector): CDOTA_BaseNPC | undefined {
        if (!Tw.IS_SRV || caster.IsNull()) return undefined;
        const units = FindUnitsInRadius(
            caster.GetTeamNumber(),
            center,
            undefined,
            1600,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.OTHER + UnitTargetType.BASIC,
            UnitTargetFlags.INVULNERABLE,
            FindOrder.CLOSEST,
            false,
        );
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (u === undefined || u.IsNull() || !u.IsAlive()) continue;
            if (u.GetUnitName().indexOf("nether_ward") >= 0) {
                return u;
            }
        }
        return undefined;
    },
};

if (Tw.IS_SRV) {
    Oh.registerRoundCleanupCallback("batch_e1", () => {
        E1.inMoCStrike = false;
    });
}

// ============================================================================
// GROUP 1: Legion Commander, Mirana, Dazzle
// ============================================================================

function registerBatchE1Group1(): void {
    // ------------------------------------------------------------------------
    // 1. LEGION COMMANDER (`lc_gladiators_unite` — 0 Hz Gladiator's Duel + Scepter)
    //    + Intrinsic `legion_commander_moment_of_courage` hook
    // ------------------------------------------------------------------------

    @registerAbility("ot_legion_commander_duel")
    class ot_legion_commander_duel extends BaseAbility {
        GetAOERadius(): number {
            return this.GetSpecialValueFor("radius");
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const center = Int.resolveCastCenter(caster, origin, target, cursor, true);

            const baseRadius = math.max(120, Int.sv(this, "radius", 450));
            const radius = Tw.resolveUnitEffectiveRadius(caster, baseRadius);
            const duration = math.max(1.0, Int.sv(this, "duration", 5.0));
            const outerWardPct = math.max(0, math.min(90, Int.sv(this, "outer_ward_pct", 50)));
            const ringDmg = Oh.special(this, "ring_damage");
            const bossStepPct = math.max(5, Int.sv(this, "boss_hp_step_pct", 20));
            const triumphHealPct = math.max(0, Int.sv(this, "triumph_missing_hp_pct", 12));
            const triumphBarrier = Oh.special(this, "triumph_barrier");
            const scepterBkbDur = math.max(0.5, Int.sv(this, "scepter_bkb_dur", 2.0));
            const scepterRingExt = math.max(0, Int.sv(this, "scepter_triumph_ring_ext", 1.5));
            const scepterBkbExt = math.max(0, Int.sv(this, "scepter_triumph_bkb_ext", 1.0));
            const cleanseHeal = Oh.special(this, "cleanse_heal");
            const hasScepter = Int.hasScepter(caster);

            Int.playSfx("Hero_LegionCommander.Duel.Cast", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/legion/legion_weapon_voth_domosh/legion_commander_duel_arcana_fire.vpcf",
                pos: center,
                owner: Int.fxOwner(caster),
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, false);
            for (let i = 0; i < enemies.length; i++) {
                Oh.dealOverhaulSpellDamage(caster, enemies[i], this, ringDmg, DamageTypes.PHYSICAL);
            }

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (!anchor.IsNull() && anchor.IsAlive()) {
                if (triumphBarrier > 0) {
                    Oh.applyAllDamageBarrier(anchor, caster, this, triumphBarrier, duration);
                }
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_lc_gladiator_ward", {
                    duration,
                    cx: center.x,
                    cy: center.y,
                    radius,
                    ward_pct: outerWardPct,
                });
                if (hasScepter) {
                    anchor.Purge(false, true, false, true, false);
                    if (cleanseHeal > 0) healFromSource(this, anchor, cleanseHeal);
                    anchor.AddNewModifier(caster, this, "modifier_ot_oh_lc_scepter_resolve", {
                        duration: scepterBkbDur,
                    });
                    Int.playSfx("Hero_LegionCommander.PressTheAttack", anchor, 0.25, 2);
                }
            }

            const thinker = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_lc_gladiator_arena",
                {
                    duration,
                    radius,
                    ring_damage: ringDmg,
                    boss_hp_step_pct: bossStepPct,
                    triumph_missing_hp_pct: triumphHealPct,
                    triumph_barrier: triumphBarrier,
                    has_scepter: hasScepter ? 1 : 0,
                    scepter_ring_ext: scepterRingExt,
                    scepter_bkb_ext: scepterBkbExt,
                    cleanse_heal: cleanseHeal,
                    outer_ward_pct: outerWardPct,
                },
                center,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(thinker);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_lc_gladiator_ward")
    class modifier_ot_oh_lc_gladiator_ward extends UnitAmountModifier {
        private centerX = 0;
        private centerY = 0;
        private radiusSq = 450 * 450;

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
            return "legion_commander_duel";
        }
        OnCreated(params: { cx?: number; cy?: number; radius?: number; ward_pct?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.OnRefresh(params);
            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (parent !== undefined && !parent.IsNull()) {
                const pos = parent.GetAbsOrigin();
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/items/legion/legion_dark_carnival/legion_duel_carnival_ring_aura.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(caster ?? parent),
                );
                ParticleManager.SetParticleControlEnt(auraFx, 0, parent, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(auraFx, 1, parent, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(auraFx, 2, parent, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(auraFx, 7, parent, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(auraFx, false, false, -1, false, false);
            }
        }
        OnRefresh(params: { cx?: number; cy?: number; radius?: number; ward_pct?: number }): void {
            if (!Tw.IS_SRV) return;
            if (params?.cx !== undefined) this.centerX = params.cx;
            if (params?.cy !== undefined) this.centerY = params.cy;
            if (params?.radius !== undefined) {
                const r = math.max(120, params.radius);
                this.radiusSq = r * r;
            }
            const pct = params?.ward_pct ?? Int.sv(this.GetAbility(), "outer_ward_pct", 50);
            this.setAmount(math.max(0, math.min(90, pct)));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.lcWardFuncs ??= [
                ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || event === undefined) return 0;
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return 0;
            const atk = event.attacker;
            if (atk === undefined || atk.IsNull()) return 0;
            const ap = atk.GetAbsOrigin();
            const dx = ap.x - this.centerX;
            const dy = ap.y - this.centerY;
            if (dx * dx + dy * dy > this.radiusSq) {
                return -this.amount;
            }
            return 0;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_lc_scepter_resolve")
    class modifier_ot_oh_lc_scepter_resolve extends BaseModifier {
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
            return "legion_commander_press_the_attack";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (E1.lcScepterStates ??= {
                [ModifierState.DEBUFF_IMMUNE]: true,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_lc_duel_rival")
    class modifier_ot_oh_lc_duel_rival extends BaseModifier {
        private challenger: CDOTA_BaseNPC | undefined;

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
            return "legion_commander_duel";
        }
        OnCreated(params: { challenger_idx?: number }): void {
            if (!Tw.IS_SRV) return;
            this.OnRefresh(params);
        }
        OnRefresh(params: { challenger_idx?: number }): void {
            if (!Tw.IS_SRV) return;
            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (parent === undefined || parent.IsNull() || !parent.IsAlive()) return;
            let ch: CDOTA_BaseNPC | undefined;
            if (params?.challenger_idx !== undefined && params.challenger_idx >= 0) {
                ch = EntIndexToHScript(params.challenger_idx as EntityIndex) as CDOTA_BaseNPC | undefined;
            }
            if ((ch === undefined || ch.IsNull() || !ch.IsAlive()) && caster !== undefined && !caster.IsNull()) {
                ch = Oh.resolveTangibleAllyAnchor(caster);
            }
            this.challenger = ch;
            if (ch !== undefined && !ch.IsNull() && ch.IsAlive() && parent.GetAttackCapability() !== UnitAttackCapability.NO_ATTACK) {
                parent.SetForceAttackTarget(ch);
                parent.MoveToTargetToAttack(ch);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Oh.clearForceAttackTargetIfUntaunted(this.GetParent(), "modifier_ot_oh_lc_duel_rival");
            this.challenger = undefined;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (E1.lcRivalStates ??= {
                [ModifierState.TAUNTED]: true,
                [ModifierState.EVADE_DISABLED]: true,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_lc_gladiator_arena")
    class modifier_ot_oh_lc_gladiator_arena extends BaseModifier {
        private readonly triumphCredit = new HealCredit(this);
        private radius = 450;
        private ringDamage = 0;
        private bossStepPct = 20;
        private triumphHealPct = 12;
        private triumphBarrier = 0;
        private hasScepter = false;
        private scepterRingExt = 1.5;
        private scepterBkbExt = 1.0;
        private cleanseHeal = 140;
        private outerWardPct = 50;
        private extensionsUsed = 0;
        private subUnit: CDOTA_BaseNPC | undefined;
        private rival: CDOTA_BaseNPC | undefined;
        private rivalDmgAccum = 0;
        private rivalDmgStep = 0;
        private lastBossTriumphAt = -99;
        private inTriumph = false;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params: {
            radius?: number;
            ring_damage?: number;
            boss_hp_step_pct?: number;
            triumph_missing_hp_pct?: number;
            triumph_barrier?: number;
            has_scepter?: number;
            scepter_ring_ext?: number;
            scepter_bkb_ext?: number;
            cleanse_heal?: number;
            outer_ward_pct?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.radius = math.max(120, params?.radius ?? Int.sv(ab, "radius", 450));
            this.ringDamage = params?.ring_damage ?? Oh.special(ab, "ring_damage");
            this.bossStepPct = math.max(5, params?.boss_hp_step_pct ?? Int.sv(ab, "boss_hp_step_pct", 20));
            this.triumphHealPct = math.max(0, params?.triumph_missing_hp_pct ?? Int.sv(ab, "triumph_missing_hp_pct", 12));
            this.triumphBarrier = params?.triumph_barrier ?? Oh.special(ab, "triumph_barrier");
            this.hasScepter = (params?.has_scepter ?? 0) >= 1;
            this.scepterRingExt = math.max(0, params?.scepter_ring_ext ?? Int.sv(ab, "scepter_triumph_ring_ext", 1.5));
            this.scepterBkbExt = math.max(0, params?.scepter_bkb_ext ?? Int.sv(ab, "scepter_triumph_bkb_ext", 1.0));
            this.cleanseHeal = params?.cleanse_heal ?? Oh.special(ab, "cleanse_heal");
            this.outerWardPct = math.max(0, math.min(90, params?.outer_ward_pct ?? Int.sv(ab, "outer_ward_pct", 50)));

            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (parent === undefined || parent.IsNull() || caster === undefined || caster.IsNull()) {
                this.Destroy();
                return;
            }
            const pos = parent.GetAbsOrigin();
            const ringFx = Oh.createSpellParticle(
                "particles/econ/items/legion/legion_dark_carnival/legion_duel_carnival_ring.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControl(ringFx, 0, pos);
            ParticleManager.SetParticleControl(ringFx, 2, pos);
            ParticleManager.SetParticleControl(ringFx, 5, pos);
            ParticleManager.SetParticleControl(ringFx, 6, pos);
            ParticleManager.SetParticleControl(ringFx, 7, pos);
            ParticleManager.SetParticleControl(ringFx, 10, Vector(1, 0, 0));
            ParticleManager.SetParticleControl(ringFx, 61, Vector(0, 0, 0));
            this.AddParticle(ringFx, false, false, -1, false, false);

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            this.subUnit = !anchor.IsNull() && anchor.IsAlive() ? anchor : caster;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeAnyDeath(this.subUnit, this, this.onAnyDeath);
            }
            this.assignNextRival(undefined);
        }
        private clearRivalTracking(): void {
            if (this.rival !== undefined && !this.rival.IsNull()) {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) hub.unsubscribeMod(this.rival, this);
                const rMod = this.rival.FindModifierByName("modifier_ot_oh_lc_duel_rival");
                if (rMod !== undefined && !rMod.IsNull() && rMod.GetCaster() === this.GetCaster()) {
                    rMod.Destroy();
                }
            }
            this.rival = undefined;
            this.rivalDmgAccum = 0;
            this.rivalDmgStep = 0;
        }
        private assignNextRival(exclude: CDOTA_BaseNPC | undefined): void {
            this.clearRivalTracking();
            const parent = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (parent === undefined || parent.IsNull() || caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) return;

            const rem = this.GetRemainingTime();
            if (rem <= 0.15) return;
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), parent.GetAbsOrigin(), this.radius, false);
            const nextRival = Int.pickStrongestEnemy(enemies, exclude);
            if (nextRival === undefined || nextRival.IsNull() || !nextRival.IsAlive()) return;

            this.rival = nextRival;
            nextRival.AddNewModifier(caster, ab, "modifier_ot_oh_lc_duel_rival", {
                duration: math.max(0.5, rem),
                challenger_idx: Oh.entIdxOf(anchor),
            });
            if (Oh.isBossUnit(nextRival) || Oh.isCaptainOrEliteUnit(nextRival)) {
                this.rivalDmgAccum = 0;
                this.rivalDmgStep = math.max(40, nextRival.GetMaxHealth() * (this.bossStepPct * 0.01));
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeTarget(nextRival, "ON_TAKEDAMAGE", this, this.onRivalDamaged);
                }
            }
        }
        private onRivalDamaged(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.inTriumph || params === undefined) return;
            const dmg = params.damage ?? 0;
            if (dmg <= 0 || this.rivalDmgStep <= 0) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const atk = params.attacker;
            if (atk === undefined || atk.IsNull() || atk.GetTeamNumber() !== caster.GetTeamNumber()) return;
            const now = GameRules.GetGameTime();
            if (now - this.lastBossTriumphAt < 2.0) return;

            this.rivalDmgAccum += dmg;
            if (this.rivalDmgAccum >= this.rivalDmgStep) {
                this.rivalDmgAccum = 0;
                this.lastBossTriumphAt = now;
                const pos = this.rival !== undefined && !this.rival.IsNull() ? this.rival.GetAbsOrigin() : this.GetParent().GetAbsOrigin();
                this.triggerTriumph(pos, false);
            }
        }
        private onAnyDeath(deadUnit: CDOTA_BaseNPC, _killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || this.inTriumph || deadUnit === undefined || deadUnit.IsNull()) return;
            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (parent === undefined || parent.IsNull() || caster === undefined || caster.IsNull()) return;
            if (deadUnit.GetTeamNumber() === caster.GetTeamNumber() || deadUnit.IsBuilding() || deadUnit.IsOther()) return;

            const center = parent.GetAbsOrigin();
            const dp = deadUnit.GetAbsOrigin();
            const dx = dp.x - center.x;
            const dy = dp.y - center.y;
            const reach = this.radius + 100;
            if (dx * dx + dy * dy > reach * reach) return;

            this.triggerTriumph(dp, deadUnit === this.rival);
        }
        private triggerTriumph(burstPos: Vector, shiftRival: boolean): void {
            if (this.inTriumph) return;
            const parent = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (parent === undefined || parent.IsNull() || caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) return;
            if (!Oh.isActiveCombatOrFreePractice(anchor, true)) return;

            this.inTriumph = true;
            const center = parent.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/legion/legion_dark_carnival/legion_duel_carnival_start_ring_rope.vpcf",
                pos: burstPos,
                owner: Int.fxOwner(caster),
                extraPosCps: [7],
            });
            Int.playSfx("Hero_LegionCommander.Duel.Victory", anchor, 0.25, 2);

            const missingHp = math.max(0, anchor.GetMaxHealth() - anchor.GetHealth());
            const healAmt = missingHp * (this.triumphHealPct * 0.01) + (this.hasScepter ? this.cleanseHeal : 0);
            if (healAmt > 0) {
                this.triumphCredit.heal(anchor, healAmt, ab);
            }
            const rem = this.GetRemainingTime();
            let nextDur = rem;
            if (this.hasScepter) {
                anchor.Purge(false, true, false, true, false);
                if (this.extensionsUsed < 4 && this.scepterRingExt > 0) {
                    this.extensionsUsed += 1;
                    nextDur = rem + this.scepterRingExt;
                    this.SetDuration(nextDur, true);
                    anchor.AddNewModifier(caster, ab, "modifier_ot_oh_lc_gladiator_ward", {
                        duration: nextDur,
                        cx: center.x,
                        cy: center.y,
                        radius: this.radius,
                        ward_pct: this.outerWardPct,
                    });
                }
                const curBkb = anchor.FindModifierByName("modifier_ot_oh_lc_scepter_resolve");
                const bkbNext = (curBkb !== undefined && !curBkb.IsNull() ? curBkb.GetRemainingTime() : 0) + this.scepterBkbExt;
                if (bkbNext > 0) {
                    anchor.AddNewModifier(caster, ab, "modifier_ot_oh_lc_scepter_resolve", {
                        duration: math.min(6.0, bkbNext),
                    });
                }
            }
            if (this.triumphBarrier > 0) {
                Oh.applyAllDamageBarrier(anchor, caster, ab, this.triumphBarrier, math.max(2.0, nextDur));
            }
            if (this.ringDamage > 0) {
                const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, this.radius, false);
                for (let i = 0; i < enemies.length; i++) {
                    Oh.dealOverhaulSpellDamage(caster, enemies[i], ab, this.ringDamage * 0.6, DamageTypes.PHYSICAL);
                }
            }
            this.inTriumph = false;

            if (this.IsNull()) return;
            if (shiftRival || this.rival === undefined || this.rival.IsNull() || !this.rival.IsAlive()) {
                this.assignNextRival(this.rival);
            } else if (nextDur > rem && !caster.IsNull() && !anchor.IsNull() && anchor.IsAlive()) {
                const liveAb = ab !== undefined && !ab.IsNull() ? ab : undefined;
                this.rival.AddNewModifier(caster, liveAb, "modifier_ot_oh_lc_duel_rival", {
                    duration: math.max(0.5, nextDur),
                    challenger_idx: Oh.entIdxOf(anchor),
                });
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.clearRivalTracking();
            if (this.subUnit !== undefined) {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) hub.unsubscribeMod(this.subUnit, this);
                this.subUnit = undefined;
            }
            const bridge = Oh.getRosterBridgeLazy();
            if (bridge !== undefined) bridge.safeRemoveEntity(this.GetParent());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_lc_moc_self_hook")
    class modifier_ot_oh_lc_moc_self_hook extends BaseModifier {
        private readonly attackCredit = new HealCredit(this);
        private lastProcAt = -99;
        private attackCounter = 0;

        public shaveIcdAndAdvance(shaveSec: number): void {
            if (!Tw.IS_SRV) return;
            if (shaveSec > 0) this.lastProcAt -= shaveSec;
            this.attackCounter += 1;
        }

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
            if (!Tw.IS_SRV || E1.inMoCStrike || params === undefined || params.target === undefined || params.target.IsNull()) {
                return;
            }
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
                !Oh.isOverhaulActiveForUnit(p) ||
                !Oh.isActiveCombatOrFreePractice(p)
            ) {
                return;
            }
            const tgt = params.target;
            if (!tgt.IsAlive() || tgt.IsBuilding() || tgt.IsOther() || tgt.GetTeamNumber() === p.GetTeamNumber()) return;

            const now = GameRules.GetGameTime();
            const lv = math.max(0, ab.GetLevel() - 1);
            const icd = math.max(0.75, Oh.posOr(ab.GetCooldown(lv), 1.5) * 0.5);
            if (now - this.lastProcAt < icd) return;
            const trigAtks = Int.sv(ab, "trigger_attacks", 0);
            if (trigAtks > 0) {
                this.attackCounter += 1;
                if (this.attackCounter < trigAtks) return;
                this.attackCounter = 0;
            } else {
                const trigChance = math.max(5, math.min(100, Int.sv(ab, "trigger_chance", 25)));
                if (RandomInt(1, 100) > trigChance) return;
            }
            this.lastProcAt = now;

            const lsPct = Int.sv(ab, "hp_leech_percent", 55);
            const estDmg = math.max(params.damage ?? 0, p.GetAverageTrueAttackDamage(tgt));
            let healBasis = 0;

            E1.inMoCStrike = true;
            const firedAttack = Oh.fireGuardedAttack(p, tgt, ProcBit.WINDRUN_COUNTER, true, 100, false);
            if (firedAttack) {
                healBasis = estDmg;
            } else {
                healBasis = Oh.dealOverhaulSpellDamage(
                    p,
                    tgt,
                    ab,
                    estDmg,
                    DamageTypes.PHYSICAL,
                    DamageFlag.NO_SPELL_AMPLIFICATION,
                );
            }
            E1.inMoCStrike = false;

            if (healBasis > 0 && lsPct > 0) {
                const healTarget = Oh.resolveTangibleAllyAnchor(p);
                if (!healTarget.IsNull() && healTarget.IsAlive()) {
                    this.attackCredit.heal(healTarget, healBasis * (lsPct * 0.01), ab);
                }
            }
            Oh.burstFx({
                path: "particles/units/heroes/hero_legion_commander/legion_commander_courage_hit.vpcf",
                ent: tgt,
                owner: Int.fxOwner(p),
                extraPosCps: [1, 2],
            });
            Int.playSfx("Hero_LegionCommander.Courage", p, 0.25, 2);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }

    // ------------------------------------------------------------------------
    // 2. MIRANA (`mirana_solar_flare` — 0 Hz Solar Eclipse Blind & Lunar Marks)
    // ------------------------------------------------------------------------

    @registerAbility("ot_mirana_invis")
    class ot_mirana_invis extends BaseAbility {
        GetAOERadius(): number {
            return this.GetSpecialValueFor("radius");
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const center = anchor.GetAbsOrigin();
            const radius = Tw.resolveUnitEffectiveRadius(caster, math.max(200, Int.sv(this, "radius", 800)));
            const duration = math.max(1.5, Int.sv(this, "duration", 6.0));
            const blindPct = math.max(10, math.min(90, Int.sv(this, "blind_pct", 45)));
            const blindDur = math.max(0.8, Int.sv(this, "blind_duration", 3.5));
            const barrier = Oh.special(this, "barrier");
            const lanceDmg = Oh.special(this, "lance_damage");
            const bossMult = math.max(1.0, Int.sv(this, "boss_mult", 2.0));
            const markBarrier = Oh.special(this, "mark_barrier");
            const cdShave = math.max(0, Int.sv(this, "cd_shave", 1.0));
            const bossRearm = math.max(0.5, Int.sv(this, "boss_rearm_sec", 2.5));

            Int.playSfx("Ability.MoonlightShadow", anchor, 0.2, 2);
            Int.playSfx("Hero_Mirana.SolarFlare.Cast", anchor, 0.2, 2);

            if (!anchor.IsNull() && anchor.IsAlive()) {
                ProjectileManager.ProjectileDodge(anchor);
                if (barrier > 0) {
                    Oh.applyAllDamageBarrier(anchor, caster, this, barrier, duration);
                }
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_mirana_moonlight", {
                    duration,
                    lance_damage: lanceDmg,
                    boss_mult: bossMult,
                    mark_barrier: markBarrier,
                    cd_shave: cdShave,
                    boss_rearm: bossRearm,
                });
            }

            const fxOwn = Int.fxOwner(caster);
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                const isMajor = Oh.isBossUnit(e) || Oh.isCaptainOrEliteUnit(e) || Oh.countsAsHeroForOverhaul(e, 1);
                e.AddNewModifier(caster, this, "modifier_ot_oh_mirana_solar_blind", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, blindDur),
                    blind: blindPct,
                });
                e.AddNewModifier(caster, this, "modifier_ot_oh_mirana_lunar_mark", {
                    duration,
                    is_major: isMajor ? 1 : 0,
                });
                if (i === 0 || Tw.allowImpactFx(i, 4)) {
                    Oh.burstFx({
                        path: "particles/econ/items/mirana/mirana_2021_immortal/mirana_2021_immortal_moonlight_golden_ray.vpcf",
                        pos: e.GetAbsOrigin(),
                        owner: fxOwn,
                        cp1Hitloc: e,
                        extraPosCps: [2, 3, 5],
                    });
                }
            }
            if (enemies.length === 0) {
                Oh.burstFx({
                    path: "particles/econ/items/mirana/mirana_2021_immortal/mirana_2021_immortal_moonlight_golden_ray.vpcf",
                    pos: center,
                    owner: fxOwn,
                    cp1Hitloc: anchor,
                    extraPosCps: [2, 3, 5],
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_mirana_solar_blind")
    class modifier_ot_oh_mirana_solar_blind extends UnitAmountModifier {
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
            return "mirana_invis";
        }
        OnCreated(params: { blind?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.OnRefresh(params);
        }
        OnRefresh(params: { blind?: number }): void {
            if (!Tw.IS_SRV) return;
            const v = params?.blind ?? Int.sv(this.GetAbility(), "blind_pct", 45);
            this.setAmount(math.max(this.amount, v));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.miranaBlindFuncs ??= [
                ModifierFunction.MISS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMiss_Percentage(): number {
            return this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_mirana_lunar_mark")
    class modifier_ot_oh_mirana_lunar_mark extends BaseModifier {
        public readyAt = 0;
        public isMajor = false;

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
            return "mirana_starfall";
        }
        OnCreated(params: { is_major?: number }): void {
            if (!Tw.IS_SRV) return;
            this.readyAt = 0;
            this.isMajor = (params?.is_major ?? 0) >= 1;
            this.SetStackCount(1);
        }
        OnRefresh(params: { is_major?: number }): void {
            if (!Tw.IS_SRV) return;
            this.readyAt = 0;
            if (params?.is_major !== undefined) this.isMajor = params.is_major >= 1;
            this.SetStackCount(1);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_mirana_moonlight")
    class modifier_ot_oh_mirana_moonlight extends BaseModifier {
        private lanceDmg = 0;
        private bossMult = 2.0;
        private markBarrier = 0;
        private cdShave = 1.0;
        private bossRearm = 2.5;
        private inPop = false;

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
            return "mirana_invis";
        }
        OnCreated(params: {
            duration?: number;
            lance_damage?: number;
            boss_mult?: number;
            mark_barrier?: number;
            cd_shave?: number;
            boss_rearm?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            this.OnRefresh(params);
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const dur = math.max(1.0, params?.duration ?? this.GetDuration());
                const pos = p.GetAbsOrigin();
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/items/mirana/mirana_2021_immortal/mirana_2021_immortal_moonlight_golden_timer.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(caster ?? p),
                );
                ParticleManager.SetParticleControlEnt(auraFx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(auraFx, 1, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControl(auraFx, 2, Vector(dur, 0, 0));
                this.AddParticle(auraFx, false, false, -1, false, false);

                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onOwnerDealDamage, true);
                }
            }
        }
        OnRefresh(params: {
            lance_damage?: number;
            boss_mult?: number;
            mark_barrier?: number;
            cd_shave?: number;
            boss_rearm?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.lanceDmg = params?.lance_damage ?? Oh.special(ab, "lance_damage");
            this.bossMult = math.max(1.0, params?.boss_mult ?? Int.sv(ab, "boss_mult", 2.0));
            this.markBarrier = params?.mark_barrier ?? Oh.special(ab, "mark_barrier");
            this.cdShave = math.max(0, params?.cd_shave ?? Int.sv(ab, "cd_shave", 1.0));
            this.bossRearm = math.max(0.5, params?.boss_rearm ?? Int.sv(ab, "boss_rearm_sec", 2.5));
        }
        private onOwnerDealDamage(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.inPop || params === undefined) return;
            const dmg = params.damage ?? 0;
            if (dmg <= 0) return;
            const flags = params.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS | DamageFlag.NO_SPELL_LIFESTEAL)) !== 0) return;

            const owner = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            const tgt = params.unit;
            if (
                owner === undefined ||
                owner.IsNull() ||
                !owner.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === owner.GetTeamNumber() ||
                tgt.IsMagicImmune()
            ) {
                return;
            }
            const mark = tgt.FindModifierByNameAndCaster("modifier_ot_oh_mirana_lunar_mark", caster) as
                | modifier_ot_oh_mirana_lunar_mark
                | undefined;
            if (mark === undefined || mark.IsNull()) return;

            const now = GameRules.GetGameTime();
            if (now < mark.readyAt) return;

            const isMajor = mark.isMajor;
            if (isMajor) {
                mark.readyAt = now + this.bossRearm;
                mark.SetStackCount(0);
            } else {
                mark.Destroy();
            }

            this.inPop = true;
            const popDmg = this.lanceDmg * (isMajor ? this.bossMult : 1.0);
            Oh.burstFx({
                path: "particles/econ/items/mirana/mirana_crescent_arrow/mirana_spell_crescent_arrow_destruction.vpcf",
                pos: tgt.GetAbsOrigin(),
                owner: Int.fxOwner(caster),
                cp1Hitloc: tgt,
                extraPosCps: [2, 3],
            });
            Int.playSfx("Hero_Mirana.Starstorm.Impact", tgt, 0.12, 3);
            Oh.dealOverhaulSpellDamage(caster, tgt, ab, popDmg, DamageTypes.MAGICAL);

            if (this.markBarrier > 0 && owner.IsAlive()) {
                Oh.applyAllDamageBarrier(owner, caster, ab, this.markBarrier, math.max(2.0, this.GetRemainingTime()));
            }
            if (this.cdShave > 0) {
                const arrowAb = Oh.findAbilityOrOverhaul(owner, "mirana_arrow");
                const leapAb = Oh.findAbilityOrOverhaul(owner, "mirana_leap");
                const shavedArrow = Int.shaveCooldown(arrowAb, this.cdShave);
                const shavedLeap = Int.shaveCooldown(leapAb, this.cdShave);
                if (!shavedArrow && !shavedLeap) {
                    Int.shaveLongestBasicCooldown(owner, ab, this.cdShave);
                }
            }
            this.inPop = false;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }

    // ------------------------------------------------------------------------
    // 3. DAZZLE (`dazzle_destiny_wave` — 0 Hz Physical Nothl Echo Wave, Scepter)
    // ------------------------------------------------------------------------

    @registerModifier(MOD_FILE, "modifier_ot_oh_oracle_rain_enemy")
    class modifier_ot_oh_oracle_rain_enemy extends UnitAmountModifier {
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
            return "dazzle_shadow_wave";
        }
        OnCreated(params: { reduc?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            const defaultReduc = Oh.getOverhaulVal(this.GetAbility(), "dazzle_destiny_wave", "enemy_heal_reduc_pct");
            this.setAmount(params?.reduc ?? (defaultReduc > 0 ? defaultReduc : 50));
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/dazzle/dazzle_darkclaw/dazzle_darkclaw_talon.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(c ?? p),
                );
                ParticleManager.SetParticleControlEnt(fx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(fx, 1, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                setPfxControlEntHitloc(fx, 3, p, pos);
                ParticleManager.SetParticleControlEnt(fx, 4, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(fx, 5, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        OnRefresh(params: { reduc?: number }): void {
            if (!Tw.IS_SRV) return;
            const v = params?.reduc ?? Int.val(this.GetAbility(), "dazzle_destiny_wave", "enemy_heal_reduc_pct", 50);
            this.setAmount(math.max(this.amount, v));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.dazzleBlightFuncs ??= [
                Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierPropertyRestorationAmplification(): number {
            return -this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_overhaul_dazzle_wave_hook")
    class modifier_ot_overhaul_dazzle_wave_hook extends BaseModifier {
        private readonly echoCredit = new HealCredit(this);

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
            const waveAb = params.ability;
            if (waveAb.GetAbilityName() !== "dazzle_shadow_wave" || waveAb.GetLevel() <= 0) return;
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

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const rawTgt = params.target ?? waveAb.GetCursorTarget();
            const hasScepter = Int.hasScepter(caster);
            const maxTargets = math.max(2, math.floor(Int.sv(waveAb, "max_targets", 3) + 0.5));
            const baseBounceRad = math.max(300, Int.sv(waveAb, "bounce_radius", 475));
            const bounceRad = Tw.resolveUnitEffectiveRadius(caster, baseBounceRad);

            const echoDmg = Oh.getOverhaulVal(waveAb, "dazzle_destiny_wave", "echo_damage");
            const echoHeal = Oh.getOverhaulVal(waveAb, "dazzle_destiny_wave", "echo_heal");
            const blightDur = math.max(1.0, Oh.getOverhaulVal(waveAb, "dazzle_destiny_wave", "blight_duration"));
            const reducPct = math.max(10, Oh.getOverhaulVal(waveAb, "dazzle_destiny_wave", "enemy_heal_reduc_pct"));

            const startEnt =
                rawTgt !== undefined && !rawTgt.IsNull() && rawTgt.IsAlive() ? rawTgt : anchor;
            const alliesNear = Int.queryTangibleAllies(caster, startEnt.GetAbsOrigin(), bounceRad, true);
            const unusedBounces = math.max(1, maxTargets - math.min(maxTargets - 1, math.max(0, alliesNear.length - 1)));

            const fxOwn = Int.fxOwner(caster);
            const visited: Record<number, true | undefined> = {};
            let curPos = startEnt.GetAbsOrigin();
            let lastTarget: CDOTA_BaseNPC | undefined;
            let bouncesHit = 0;

            if (hasScepter && rawTgt !== undefined && !rawTgt.IsNull() && rawTgt.IsAlive() && rawTgt.GetTeamNumber() !== caster.GetTeamNumber()) {
                rawTgt.AddNewModifier(caster, waveAb, "modifier_ot_oh_oracle_rain_enemy", {
                    duration: Tw.scaleEnemyDebuffDur(caster, rawTgt, blightDur),
                    reduc: reducPct,
                });
                lastTarget = rawTgt;
            }

            for (let b = 0; b < unusedBounces; b++) {
                const candidates = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), curPos, bounceRad, false);
                if (candidates.length === 0) break;

                let nextE: CDOTA_BaseNPC | undefined;
                let bestDistSq = 1e18;
                for (let i = 0; i < candidates.length; i++) {
                    const c = candidates[i];
                    const idx = Oh.entIdxOf(c);
                    if (idx >= 0 && visited[idx] === true) continue;
                    const cp = c.GetAbsOrigin();
                    const dsq = (cp.x - curPos.x) * (cp.x - curPos.x) + (cp.y - curPos.y) * (cp.y - curPos.y);
                    if (dsq < bestDistSq) {
                        bestDistSq = dsq;
                        nextE = c;
                    }
                }
                if (nextE === undefined) {
                    // Ping-pong via Commander in 1v1 Boss fights so every unused bounce pays off.
                    const anchorPos = !anchor.IsNull() && anchor.IsAlive() ? anchor.GetAbsOrigin() : curPos;
                    const fallback = Oh.pickClosestEnemy(candidates, anchorPos.x, anchorPos.y, lastTarget) ?? candidates[0];
                    nextE = fallback;
                    curPos = anchorPos;
                }
                if (nextE === undefined || nextE.IsNull() || !nextE.IsAlive()) break;

                const nIdx = Oh.entIdxOf(nextE);
                if (nIdx >= 0) visited[nIdx] = true;
                const nextPos = nextE.GetAbsOrigin();

                const bounceDmg = Oh.getOverhaulVal(waveAb, "dazzle_destiny_wave", "echo_damage");
                if (bouncesHit < 4 || Tw.allowImpactFx(bouncesHit, 2)) {
                    Oh.burstFx({
                        path: "particles/econ/items/dazzle/dazzle_ti9/dazzle_shadow_wave_ti9.vpcf",
                        pos: curPos,
                        owner: fxOwn,
                        cp1Hitloc: nextE,
                        extraPosCps: [4],
                    });
                }
                const bounceHeal = Oh.getOverhaulVal(waveAb, "dazzle_destiny_wave", "echo_heal");
                if (bouncesHit === 0 || Tw.allowImpactFx(bouncesHit, 2)) {
                    Oh.burstFx({
                        path: "particles/econ/items/dazzle/dazzle_darkclaw/dazzle_darkclaw_talon_explosion.vpcf",
                        pos: nextPos,
                        owner: fxOwn,
                        extraPosCps: [5],
                    });
                }
                Oh.dealOverhaulSpellDamage(caster, nextE, waveAb, bounceDmg > 0 ? bounceDmg : echoDmg, DamageTypes.PHYSICAL);
                if (!nextE.IsNull() && nextE.IsAlive()) {
                    nextE.AddNewModifier(caster, waveAb, "modifier_ot_oh_oracle_rain_enemy", {
                        duration: Tw.scaleEnemyDebuffDur(caster, nextE, blightDur),
                        reduc: reducPct,
                    });
                }
                const effHeal = bounceHeal > 0 ? bounceHeal : echoHeal;
                if (effHeal > 0 && !anchor.IsNull() && anchor.IsAlive()) {
                    this.echoCredit.heal(anchor, effHeal, waveAb);
                }
                lastTarget = nextE;
                curPos = nextPos;
                bouncesHit += 1;
            }

            if (hasScepter && lastTarget !== undefined && !lastTarget.IsNull()) {
                const novaRad = Tw.resolveUnitEffectiveRadius(
                    caster,
                    math.max(180, Oh.getOverhaulVal(waveAb, "dazzle_destiny_wave", "scepter_nova_radius")),
                );
                const novaDmg = Oh.getOverhaulVal(waveAb, "dazzle_destiny_wave", "scepter_nova_damage");
                const novaPos = lastTarget.GetAbsOrigin();
                Oh.burstFx({
                    path: "particles/econ/items/dazzle/dazzle_darkclaw/dazzle_darkclaw_talon_explosion.vpcf",
                    pos: novaPos,
                    owner: fxOwn,
                    extraPosCps: [5],
                });
                const novaFoes = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), novaPos, novaRad, false);
                for (let i = 0; i < novaFoes.length; i++) {
                    const nf = novaFoes[i];
                    Oh.dealOverhaulSpellDamage(caster, nf, waveAb, novaDmg, DamageTypes.PHYSICAL);
                    if (!nf.IsNull() && nf.IsAlive()) {
                        nf.AddNewModifier(caster, waveAb, "modifier_ot_oh_oracle_rain_enemy", {
                            duration: Tw.scaleEnemyDebuffDur(caster, nf, blightDur),
                            reduc: reducPct,
                        });
                    }
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// ============================================================================
// GROUP 2: Winter Wyvern (`Diamondize Carapace` Shard & `Rimebound Curse`)
// ============================================================================

function registerBatchE1Group2(): void {
    // ------------------------------------------------------------------------
    // 4. WINTER WYVERN (`wyvern_diamondize_carapace` — KEEP_FIX 0 Hz + Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_winter_wyvern_cold_embrace")
    class ot_winter_wyvern_cold_embrace extends BaseAbility {
        GetAOERadius(): number {
            return this.GetSpecialValueFor("radius");
        }
        GetCooldown(level: number): number {
            const baseCd = super.GetCooldown(level);
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasShard(caster)) {
                return math.max(1.0, baseCd - this.GetSpecialValueFor("shard_cooldown_reduction"));
            }
            return baseCd;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            const target = this.GetCursorTarget();
            const recipient = Int.resolveFriendlyRecipient(caster, target);
            if (recipient.IsNull() || !recipient.IsAlive()) return;

            const duration = math.max(0.5, Int.sv(this, "duration", 4.5));
            const radius = Tw.resolveUnitEffectiveRadius(caster, math.max(120, Int.sv(this, "radius", 425)));
            Int.playSfx("Hero_Winter_Wyvern.ColdEmbrace.Cast", recipient, 0.15, 2);

            const maxHp = recipient.GetMaxHealth();
            const healPerSec =
                this.GetSpecialValueFor("base_heal_per_sec") +
                maxHp * (this.GetSpecialValueFor("max_hp_heal_pct") * 0.01);
            const barrierAmt = maxHp * (this.GetSpecialValueFor("barrier_pct") * 0.01);
            Oh.applyAllDamageBarrier(recipient, caster, this, barrierAmt, duration);

            recipient.AddNewModifier(caster, this, "modifier_ot_oh_wyvern_diamondize", {
                duration,
                heal_ps: healPerSec,
                radius,
                burst: Oh.special(this, "burst_damage"),
                slow_pct: Int.sv(this, "slow_pct", 35),
                slow_dur: Int.sv(this, "slow_duration", 3.0),
                shard_atk_pct: Int.hasShard(caster) ? Int.sv(this, "shard_bonus_atk_pct", 60) : 0,
                shard_fury_dur: Int.sv(this, "shard_fury_dur", 6.0),
            });
        }
    }

    interface DiamondizeParams {
        heal_ps?: number;
        radius?: number;
        burst?: number;
        slow_pct?: number;
        slow_dur?: number;
        shard_atk_pct?: number;
        shard_fury_dur?: number;
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wyvern_diamondize")
    class modifier_ot_oh_wyvern_diamondize extends UnitAmountModifier {
        private radius = 425;
        private burstDmg = 0;
        private slowPct = 35;
        private slowDur = 3.0;
        private shardAtkPct = 0;
        private shardFuryDur = 6.0;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return "winter_wyvern_cold_embrace";
        }
        GetStatusEffectName(): string {
            return Oh.spellParticle("particles/status_fx/status_effect_wyvern_curse_buff.vpcf");
        }
        OnCreated(params: DiamondizeParams): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.OnRefresh(params);
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const auraFx = Oh.createSpellParticle(
                    "particles/econ/events/frostivus_2023/dashboard_treasure_ambient_dryice.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(caster ?? p),
                );
                ParticleManager.SetParticleControlEnt(auraFx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(auraFx, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(auraFx, false, false, -1, false, false);
            }
        }
        OnRefresh(params?: DiamondizeParams): void {
            if (!Tw.IS_SRV || !params) return;
            if (params.heal_ps !== undefined) this.setAmount(params.heal_ps);
            this.radius = math.max(120, params.radius ?? this.radius);
            this.burstDmg = params.burst ?? this.burstDmg;
            this.slowPct = params.slow_pct ?? this.slowPct;
            this.slowDur = params.slow_dur ?? this.slowDur;
            this.shardAtkPct = params.shard_atk_pct ?? this.shardAtkPct;
            this.shardFuryDur = params.shard_fury_dur ?? this.shardFuryDur;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.wyvernCarapaceFuncs ??= [
                ModifierFunction.HEALTH_REGEN_CONSTANT,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierConstantHealthRegen(): number {
            return this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
        OnDestroy(): void {
            super.OnDestroy();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || !p.IsAlive() || caster === undefined || caster.IsNull()) return;
            if (this.GetRemainingTime() > FrameTime() * 1.5) return;
            if (!Oh.isActiveCombatOrFreePractice(p, true)) return;

            const pos = p.GetAbsOrigin();
            const fxOwn = Int.fxOwner(caster);
            Oh.burstFx({
                path: "particles/econ/items/winter_wyvern/winter_wyvern_ti7/wyvern_cold_embrace_ti7buff_ground_crack.vpcf",
                pos,
                owner: fxOwn,
            });
            Oh.burstFx({
                path: "particles/econ/events/frostivus/snowman_call_aoe.vpcf",
                pos,
                owner: fxOwn,
                radiusCp: 2,
                radius: this.radius,
            });
            Int.playSfx("Hero_Winter_Wyvern.SplinterBlast.Target", p, 0.15, 2);

            if (this.shardAtkPct > 0 || Int.hasShard(caster)) {
                const atkPct = this.shardAtkPct > 0 ? this.shardAtkPct : Int.sv(ab, "shard_bonus_atk_pct", 60);
                p.AddNewModifier(caster, ab, "modifier_ot_oh_wyvern_diamond_fury", {
                    duration: this.shardFuryDur,
                    atk_pct: atkPct,
                });
            }

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.radius, true);
            let clearest: CDOTA_BaseNPC | undefined;
            let clearestDsq = 1e18;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                const ep = e.GetAbsOrigin();
                const dsq = (ep.x - pos.x) * (ep.x - pos.x) + (ep.y - pos.y) * (ep.y - pos.y);
                if (dsq < clearestDsq) {
                    clearestDsq = dsq;
                    clearest = e;
                }
                Oh.dealOverhaulSpellDamage(caster, e, ab, this.burstDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, ab, this.slowPct, this.slowDur);
                }
            }

            if (clearest !== undefined && !clearest.IsNull()) {
                const cPos = clearest.GetAbsOrigin();
                const secRadius = this.radius * 0.85;
                const secEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), cPos, secRadius, true);
                const secDmg = this.burstDmg * 0.5;
                for (let i = 0; i < secEnemies.length; i++) {
                    const se = secEnemies[i];
                    if (se === undefined || se.IsNull() || !se.IsAlive() || se === clearest) continue;
                    if (Tw.allowImpactFx(i, 2)) {
                        Oh.burstFx({
                            path: "particles/econ/items/winter_wyvern/winter_wyvern_crownfall_back/wyvern_crownfall_immortal_splinter_blaste.vpcf",
                            pos: cPos,
                            owner: fxOwn,
                            cp1Hitloc: se,
                            extraPosCps: [3, 4],
                        });
                    }
                    Oh.dealOverhaulSpellDamage(caster, se, ab, secDmg, DamageTypes.MAGICAL);
                    if (!se.IsNull() && se.IsAlive()) {
                        Oh.applyGenericMsSlow(se, caster, ab, this.slowPct, this.slowDur * 0.75);
                    }
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wyvern_diamond_fury")
    class modifier_ot_oh_wyvern_diamond_fury extends UnitAmountModifier {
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
            return "winter_wyvern_cold_embrace";
        }
        OnCreated(params: { atk_pct?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.OnRefresh(params);
        }
        OnRefresh(params: { atk_pct?: number }): void {
            if (!Tw.IS_SRV) return;
            const v = params?.atk_pct ?? Int.sv(this.GetAbility(), "shard_bonus_atk_pct", 60);
            this.setAmount(math.max(this.amount, v));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.wyvernFuryFuncs ??= [
                ModifierFunction.DAMAGEOUTGOING_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierDamageOutgoing_Percentage(): number {
            return this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    // ------------------------------------------------------------------------
    // 5. WINTER WYVERN (`wyvern_rimebound_curse` — 0 Hz BKB-Piercing Mutiny + Bank)
    // ------------------------------------------------------------------------

    @registerAbility("ot_winter_wyvern_winters_curse")
    class ot_winter_wyvern_winters_curse extends BaseAbility {
        GetAOERadius(): number {
            return this.GetSpecialValueFor("radius");
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const vessel = Int.resolveEnemyTarget(caster, origin, target, cursor, 900, true);
            if (vessel === undefined || vessel.IsNull() || !vessel.IsAlive()) return;
            if (vessel.TriggerSpellAbsorb(this)) return;

            const center = vessel.GetAbsOrigin();
            const radius = Tw.resolveUnitEffectiveRadius(caster, math.max(150, Int.sv(this, "radius", 450)));
            const curseDur = math.max(1.0, Int.sv(this, "curse_duration", 2.5));
            const cursedBonusAs = math.max(10, Int.sv(this, "cursed_bonus_as", 65));
            const shatterDmg = Oh.special(this, "shatter_damage");
            const shatterIcd = math.max(0.15, Int.sv(this, "shatter_icd", 0.35));
            const collapsePct = math.max(5, Int.sv(this, "collapse_bank_pct", 20));
            const soloMult = math.max(1.0, Int.sv(this, "solo_bank_mult", 1.5));
            const collapseMin = Oh.special(this, "collapse_min_damage");
            const collapseBossCap = Oh.special(this, "collapse_boss_cap");

            // BKB-piercing basic dispel on primary Frozen Vessel.
            vessel.Purge(true, false, false, false, false);
            const effDur = math.max(1.25, Tw.scaleEnemyDebuffDur(caster, vessel, curseDur));

            Int.playSfx("Hero_Winter_Wyvern.WintersCurse.Cast", caster, 0.15, 2);
            Int.playSfx("Hero_Winter_Wyvern.WintersCurse.Target", vessel, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/events/frostivus_2023/dashboard_treasure_ambient_clouds.vpcf",
                pos: center,
                owner: Int.fxOwner(caster),
                extraPosCps: [3],
            });

            const nearbyEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, false);
            let thrallCount = 0;
            const vesselIdx = Oh.entIdxOf(vessel);
            for (let i = 0; i < nearbyEnemies.length; i++) {
                const e = nearbyEnemies[i];
                if (e === vessel || e.IsNull() || !e.IsAlive()) continue;
                thrallCount += 1;
                e.AddNewModifier(caster, this, "modifier_ot_oh_wyvern_rime_curse", {
                    duration: effDur,
                    vessel_idx: vesselIdx,
                    bonus_as: cursedBonusAs,
                });
            }

            vessel.AddNewModifier(caster, this, "modifier_ot_oh_wyvern_frozen_vessel", {
                duration: effDur,
                radius,
                shatter_damage: shatterDmg,
                shatter_icd: shatterIcd,
                collapse_bank_pct: collapsePct,
                solo_bank_mult: soloMult,
                collapse_min_damage: collapseMin,
                collapse_boss_cap: collapseBossCap,
                thrall_count: thrallCount,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wyvern_frozen_vessel")
    class modifier_ot_oh_wyvern_frozen_vessel extends BaseModifier {
        private radius = 450;
        private shatterDmg = 0;
        private shatterIcd = 0.35;
        private collapsePct = 20;
        private soloMult = 1.5;
        private collapseMin = 0;
        private collapseBossCap = 1000;
        private thrallCount = 0;
        private bankedDmg = 0;
        private lastShatterAt = -99;
        private detonated = false;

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
            return "winter_wyvern_winters_curse";
        }
        OnCreated(params: {
            radius?: number;
            shatter_damage?: number;
            shatter_icd?: number;
            collapse_bank_pct?: number;
            solo_bank_mult?: number;
            collapse_min_damage?: number;
            collapse_boss_cap?: number;
            thrall_count?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.radius = math.max(150, params?.radius ?? Int.sv(ab, "radius", 450));
            this.shatterDmg = params?.shatter_damage ?? Oh.special(ab, "shatter_damage");
            this.shatterIcd = math.max(0.15, params?.shatter_icd ?? Int.sv(ab, "shatter_icd", 0.35));
            this.collapsePct = math.max(5, params?.collapse_bank_pct ?? Int.sv(ab, "collapse_bank_pct", 20));
            this.soloMult = math.max(1.0, params?.solo_bank_mult ?? Int.sv(ab, "solo_bank_mult", 1.5));
            this.collapseMin = params?.collapse_min_damage ?? Oh.special(ab, "collapse_min_damage");
            this.collapseBossCap = params?.collapse_boss_cap ?? Oh.special(ab, "collapse_boss_cap");
            this.thrallCount = math.max(0, params?.thrall_count ?? 0);
            this.bankedDmg = 0;
            this.detonated = false;

            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const coreFx = Oh.createSpellParticle(
                    "particles/econ/items/winter_wyvern/winter_wyvern_crownfall_back/wyvern_crownfall_immortal_splinter_blastc.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(caster ?? p),
                );
                ParticleManager.SetParticleControlEnt(coreFx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                ParticleManager.SetParticleControlEnt(coreFx, 3, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(coreFx, false, false, -1, false, false);

                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onVesselAttacked);
                    hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onVesselDamaged);
                }
            }
        }
        private onVesselAttacked(_params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.detonated) return;
            const now = GameRules.GetGameTime();
            if (now - this.lastShatterAt < this.shatterIcd) return;
            this.lastShatterAt = now;

            const p = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || caster === undefined || caster.IsNull()) return;
            if (!Oh.isActiveCombatOrFreePractice(caster, true)) return;

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), p.GetAbsOrigin(), this.radius, true);
            for (let i = 0; i < enemies.length; i++) {
                Oh.dealOverhaulSpellDamage(caster, enemies[i], ab, this.shatterDmg, DamageTypes.MAGICAL);
            }
            Int.playSfx("Hero_Winter_Wyvern.SplinterBlast.Target", p, 0.25, 2);
        }
        private onVesselDamaged(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.detonated || params === undefined) return;
            const dmg = params.damage ?? 0;
            if (dmg <= 0) return;
            const flags = params.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return;

            const caster = this.GetCaster();
            const atk = params.attacker;
            const isSoloCommanderHit =
                this.thrallCount === 0 &&
                caster !== undefined &&
                !caster.IsNull() &&
                atk !== undefined &&
                !atk.IsNull() &&
                atk.GetTeamNumber() === caster.GetTeamNumber();
            this.bankedDmg += dmg * (isSoloCommanderHit ? this.soloMult : 1.0);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (E1.wyvernVesselStates ??= {
                [ModifierState.STUNNED]: true,
                [ModifierState.FROZEN]: true,
                [ModifierState.SPECIALLY_DENIABLE]: true,
            });
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV || this.detonated) return;
            this.detonated = true;
            const p = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && p !== undefined) hub.unsubscribeMod(p, this);
            if (p === undefined || p.IsNull() || caster === undefined || caster.IsNull()) return;
            if (!Oh.isActiveCombatOrFreePractice(caster, true)) return;

            const pos = p.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/winter_wyvern/winter_wyvern_ti7/wyvern_cold_embrace_ti7buff_ground_darken.vpcf",
                pos,
                owner: Int.fxOwner(caster),
            });
            Int.playSfx("Hero_Winter_Wyvern.WintersCurse.Target", p, 0.15, 2);

            const rawCollapse = math.max(this.collapseMin, this.bankedDmg * (this.collapsePct * 0.01));
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                const finalDmg =
                    this.collapseBossCap > 0 && Oh.isBossUnit(e)
                        ? math.min(rawCollapse, this.collapseBossCap)
                        : rawCollapse;
                Oh.dealOverhaulSpellDamage(caster, e, ab, finalDmg, DamageTypes.MAGICAL);
            }

            // Release any Maddened Thralls targeting this Vessel.
            const thrallScan = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.radius + 350, false);
            for (let i = 0; i < thrallScan.length; i++) {
                const tm = thrallScan[i].FindModifierByNameAndCaster("modifier_ot_oh_wyvern_rime_curse", caster);
                if (tm !== undefined && !tm.IsNull()) {
                    tm.Destroy();
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_wyvern_rime_curse")
    class modifier_ot_oh_wyvern_rime_curse extends BaseModifier {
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
            return "winter_wyvern_winters_curse";
        }
        private applyCurseTarget(params?: { vessel_idx?: number; bonus_as?: number }): void {
            const bonusAs = math.max(10, params?.bonus_as ?? Int.sv(this.GetAbility(), "cursed_bonus_as", 65));
            this.SetStackCount(math.floor(bonusAs + 0.5));
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && params?.vessel_idx !== undefined && params.vessel_idx >= 0) {
                const vessel = EntIndexToHScript(params.vessel_idx as EntityIndex) as CDOTA_BaseNPC | undefined;
                if (
                    vessel !== undefined &&
                    !vessel.IsNull() &&
                    vessel.IsAlive() &&
                    p.GetAttackCapability() !== UnitAttackCapability.NO_ATTACK
                ) {
                    p.SetForceAttackTargetAlly(vessel);
                    p.MoveToTargetToAttack(vessel);
                }
            }
        }
        OnCreated(params?: { vessel_idx?: number; bonus_as?: number }): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const thrallFx = Oh.createSpellParticle(
                    "particles/econ/events/frostivus_2023/dashboard_treasure_ambient_dryice_fleks.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(caster ?? p),
                );
                ParticleManager.SetParticleControlEnt(thrallFx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                setPfxControlEntHitloc(thrallFx, 3, p, pos);
                this.AddParticle(thrallFx, false, false, -1, false, false);
            }
            this.applyCurseTarget(params);
        }
        OnRefresh(params?: { vessel_idx?: number; bonus_as?: number }): void {
            if (!Tw.IS_SRV) return;
            this.applyCurseTarget(params);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            Oh.clearForceAttackTargetAllyIfUntaunted(p, "modifier_ot_oh_wyvern_rime_curse");
            Oh.clearForceAttackTargetIfUntaunted(p, "modifier_ot_oh_wyvern_rime_curse");
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (E1.wyvernThrallStates ??= {
                [ModifierState.COMMAND_RESTRICTED]: true,
                [ModifierState.TAUNTED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.wyvernThrallFuncs ??= [
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return this.GetStackCount();
        }
        OnTooltip(): number {
            return this.GetStackCount();
        }
    }
}

// ============================================================================
// GROUP 3: Outworld Destroyer (`Astral Singularity` Shard) & Shadow Demon (`Fractured Reflection`)
// ============================================================================

function registerBatchE1Group3(): void {
    // ------------------------------------------------------------------------
    // 6. OUTWORLD DESTROYER (`od_astral_singularity` — KEEP_FIX + Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_obsidian_destroyer_astral_imprisonment")
    class ot_obsidian_destroyer_astral_imprisonment extends BaseAbility {
        GetAOERadius(): number {
            let r = this.GetSpecialValueFor("radius");
            const caster = this.GetCaster();
            if (caster !== undefined && !caster.IsNull() && Int.hasShard(caster)) {
                r += this.GetSpecialValueFor("shard_bonus_radius");
            }
            return r;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const enemyTarget =
                target !== undefined && !target.IsNull() && target.IsAlive() && target.GetTeamNumber() !== caster.GetTeamNumber()
                    ? target
                    : undefined;
            if (enemyTarget !== undefined && enemyTarget.TriggerSpellAbsorb(this)) return;
            const center = Int.resolveCastCenter(caster, origin, enemyTarget, cursor);

            const hasShard = Int.hasShard(caster);
            const baseRadius = math.max(100, Int.sv(this, "radius", 460)) + (hasShard ? Int.sv(this, "shard_bonus_radius", 100) : 0);
            const radius = Tw.resolveUnitEffectiveRadius(caster, baseRadius);
            const prisonDur = math.max(0.5, Int.sv(this, "prison_duration", 1.8));
            const dmg = Oh.special(this, "damage");
            const pullDist = Int.sv(this, "pull_distance", 180);
            const manaRestore = Oh.special(this, "mana_restore");
            const selfBarrier = Oh.special(this, "self_barrier");
            const shardSurgeMs = Int.sv(this, "shard_surge_ms_pct", 30);
            const shardManaPct = Int.sv(this, "shard_mana_restore_pct", 4);

            const fxOwn = Int.fxOwner(caster);
            Int.playSfx("Hero_ObsidianDestroyer.AstralImprisonment.Cast", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/outworld_devourer/od_ti8/od_ti8_santies_eclipse_area_ring_flash_glow.vpcf",
                pos: center,
                owner: fxOwn,
            });

            const hub = Tw.getItemEventHub();
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, true);
            let majorHits = 0;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (Oh.countsAsHeroForOverhaul(e)) majorHits += 1;
                e.AddNewModifier(caster, this, "modifier_ot_oh_od_astral_prison", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, prisonDur),
                });
                if (pullDist > 0 && !Oh.isDisplacementImmuneUnit(e)) {
                    const ep = e.GetAbsOrigin();
                    const dx = center.x - ep.x;
                    const dy = center.y - ep.y;
                    const d = math.sqrt(dx * dx + dy * dy);
                    if (d > 48) {
                        const step = math.min(pullDist, d - 40);
                        const dest = GetGroundPosition(Vector(ep.x + (dx / d) * step, ep.y + (dy / d) * step, ep.z), e);
                        if (hub !== undefined) {
                            hub.displaceUnitAirSafe(e, dest, ep);
                        } else {
                            FindClearSpaceForUnit(e, dest, true);
                        }
                    }
                }
            }

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (!anchor.IsNull() && anchor.IsAlive()) {
                if (enemies.length > 0) {
                    let totalMana = 0;
                    if (manaRestore > 0) {
                        const extraMajors = math.min(4, math.max(0, majorHits - 1));
                        totalMana += manaRestore * (1 + extraMajors * 0.5);
                    }
                    if (hasShard && shardManaPct > 0) {
                        const cappedCount = math.min(6, enemies.length);
                        totalMana += anchor.GetMaxHealth() > 0 ? anchor.GetMaxMana() * (shardManaPct * 0.01 * cappedCount) : 0;
                    }
                    if (totalMana > 0) anchor.GiveMana(totalMana);
                }
                if (selfBarrier > 0) {
                    Oh.applyAllDamageBarrier(anchor, caster, this, selfBarrier, 4.0);
                }
                if (hasShard) {
                    anchor.AddNewModifier(caster, this, "modifier_ot_oh_od_shard_surge", {
                        duration: 4.0,
                        ms: shardSurgeMs,
                    });
                    Oh.burstFx({
                        path: "particles/econ/items/outworld_devourer/od_ti8/od_ti8_santies_eclipse_blinkout_a.vpcf",
                        pos: anchor.GetAbsOrigin(),
                        owner: fxOwn,
                        extraPosCps: [1],
                    });
                }
            }

            // Align collapse delay to SR-scaled primary target duration so high-SR Bosses cannot casually walk out.
            const collapseDur =
                enemyTarget !== undefined && !enemyTarget.IsNull()
                    ? math.max(0.5, Tw.scaleEnemyDebuffDur(caster, enemyTarget, prisonDur))
                    : prisonDur;

            const thinker = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_od_singularity_thinker",
                { duration: collapseDur, radius, damage: dmg, pull_distance: pullDist },
                center,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(thinker);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_od_astral_prison")
    class modifier_ot_oh_od_astral_prison extends BaseModifier {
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
            return "obsidian_destroyer_astral_imprisonment";
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/outworld_devourer/od_shards_exile/od_shards_exile_staff.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(caster ?? p),
                );
                ParticleManager.SetParticleControlEnt(fx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                setPfxControlEntHitloc(fx, 1, p, pos);
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (E1.odPrisonStates ??= {
                [ModifierState.ROOTED]: true,
                [ModifierState.SILENCED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.odPrisonFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return math.max(0, this.GetRemainingTime());
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_od_shard_surge")
    class modifier_ot_oh_od_shard_surge extends UnitAmountModifier {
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
            return "obsidian_destroyer_astral_imprisonment";
        }
        OnCreated(params: { ms?: number }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            this.OnRefresh(params);
        }
        OnRefresh(params: { ms?: number }): void {
            if (!Tw.IS_SRV) return;
            const v = params?.ms ?? Int.sv(this.GetAbility(), "shard_surge_ms_pct", 30);
            this.setAmount(math.max(this.amount, v));
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (E1.odShardStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.odShardFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.amount;
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_od_singularity_thinker")
    class modifier_ot_oh_od_singularity_thinker extends BaseModifier {
        private radius = 460;
        private dmg = 0;
        private pullDist = 180;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params: { radius?: number; damage?: number; pull_distance?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.radius = math.max(100, params?.radius ?? Int.sv(ab, "radius", 460));
            this.dmg = params?.damage ?? Oh.special(ab, "damage");
            this.pullDist = params?.pull_distance ?? Int.sv(ab, "pull_distance", 180);
            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (parent !== undefined && !parent.IsNull() && caster !== undefined && !caster.IsNull()) {
                const pos = parent.GetAbsOrigin();
                const orbFx = Oh.createSpellParticle(
                    "particles/econ/items/outworld_devourer/od_shards_exile/od_shards_exile_prison_top_orb.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    Int.fxOwner(caster),
                );
                ParticleManager.SetParticleControl(orbFx, 0, pos);
                ParticleManager.SetParticleControl(orbFx, 2, Vector(pos.x, pos.y, pos.z + 90));
                this.AddParticle(orbFx, false, false, -1, false, false);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.collapse();
            const bridge = Oh.getRosterBridgeLazy();
            if (bridge !== undefined) bridge.safeRemoveEntity(this.GetParent());
        }
        private collapse(): void {
            const parent = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (parent === undefined || parent.IsNull() || caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (!Oh.isActiveCombatOrFreePractice(anchor, true) && !Oh.isActiveCombatOrFreePractice(caster, true)) return;

            const pos = parent.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/outworld_devourer/od_shards_exile/od_shards_exile_prison_end.vpcf",
                pos,
                owner: Int.fxOwner(caster),
            });
            Int.playSfx("Hero_ObsidianDestroyer.AstralImprisonment.End", parent, 0.15, 2);

            const hub = Tw.getItemEventHub();
            const softPull = this.pullDist * 0.5;
            if (softPull > 0) {
                const rim = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.radius + 100, true);
                for (let i = 0; i < rim.length; i++) {
                    const e = rim[i];
                    if (Oh.isDisplacementImmuneUnit(e)) continue;
                    const ep = e.GetAbsOrigin();
                    const dx = pos.x - ep.x;
                    const dy = pos.y - ep.y;
                    const d = math.sqrt(dx * dx + dy * dy);
                    if (d > 48) {
                        const step = math.min(softPull, d - 40);
                        const dest = GetGroundPosition(Vector(ep.x + (dx / d) * step, ep.y + (dy / d) * step, ep.z), e);
                        if (hub !== undefined) hub.displaceUnitAirSafe(e, dest, ep);
                        else FindClearSpaceForUnit(e, dest, true);
                    }
                }
            }

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.radius, true);
            for (let i = 0; i < enemies.length; i++) {
                Oh.dealOverhaulSpellDamage(caster, enemies[i], ab, this.dmg, DamageTypes.MAGICAL);
            }
        }
    }

    // ------------------------------------------------------------------------
    // 7. SHADOW DEMON (`sd_fractured_prism` — 0 Hz Twin Reflection Stereo Echo)
    // ------------------------------------------------------------------------

    @registerAbility("ot_shadow_demon_disruption")
    class ot_shadow_demon_disruption extends BaseAbility {
        GetAOERadius(): number {
            return this.GetSpecialValueFor("radius");
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const victim = Int.resolveEnemyTarget(caster, origin, target, cursor, 850, false);
            if (victim === undefined || victim.IsNull() || !victim.IsAlive()) return;
            if (victim.TriggerSpellAbsorb(this)) return;

            const slashRad = Tw.resolveUnitEffectiveRadius(caster, math.max(120, Int.sv(this, "radius", 240)));
            const fracDur = math.max(1.5, Int.sv(this, "fracture_duration", 4.5));
            const slowPct = math.max(10, Int.sv(this, "slow_pct", 35));
            const slowDur = math.max(0.5, Int.sv(this, "slow_duration", 1.2));
            const echoPct = math.max(5, Int.sv(this, "echo_pct", 18));
            const echoBossCap = Oh.special(this, "echo_boss_cap");
            const echoIcd = math.max(0.2, Int.sv(this, "echo_icd", 0.45));
            const slashDmg = Oh.special(this, "slash_damage");
            const maxPoisonProcs = math.max(1, math.floor(Int.sv(this, "max_poison_procs", 2) + 0.5));
            const mrShredPct = math.max(1, Int.sv(this, "mr_shred_pct", 4));
            const mrMaxStacks = math.max(1, math.floor(Int.sv(this, "mr_shred_max_stacks", 3) + 0.5));
            const mrDur = math.max(1.0, Int.sv(this, "mr_shred_duration", 4.0));

            Int.playSfx("Hero_ShadowDemon.Disruption.Cast", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/shadow_demon/sd_ti7_shadow_poison/sd_ti7_golden_shadow_poison_release_crush_carrier.vpcf",
                pos: victim.GetAbsOrigin(),
                owner: Int.fxOwner(caster),
                extraPosCps: [2, 3, 4],
            });

            Oh.applyGenericMsSlow(victim, caster, this, slowPct, slowDur);
            victim.AddNewModifier(caster, this, "modifier_ot_oh_sd_fractured_root", {
                duration: math.max(2.0, Tw.scaleEnemyDebuffDur(caster, victim, fracDur)),
                slash_radius: slashRad,
                echo_pct: echoPct,
                echo_boss_cap: echoBossCap,
                echo_icd: echoIcd,
                slash_damage: slashDmg,
                max_poison_procs: maxPoisonProcs,
                mr_shred_pct: mrShredPct,
                mr_max_stacks: mrMaxStacks,
                mr_dur: mrDur,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sd_mr_shred")
    class modifier_ot_oh_sd_mr_shred extends BaseModifier {
        private perStack = 4;
        private maxStacks = 3;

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
            return "shadow_demon_disruption";
        }
        OnCreated(params: { per_stack?: number; max_stacks?: number }): void {
            if (!Tw.IS_SRV) return;
            this.perStack = math.max(1, params?.per_stack ?? Int.sv(this.GetAbility(), "mr_shred_pct", 4));
            this.maxStacks = math.max(1, math.floor(params?.max_stacks ?? Int.sv(this.GetAbility(), "mr_shred_max_stacks", 3)));
            this.SetStackCount(this.perStack);
        }
        OnRefresh(params: { per_stack?: number; max_stacks?: number }): void {
            if (!Tw.IS_SRV) return;
            this.perStack = math.max(1, params?.per_stack ?? this.perStack);
            this.maxStacks = math.max(1, math.floor(params?.max_stacks ?? this.maxStacks));
            const cap = this.perStack * this.maxStacks;
            this.SetStackCount(math.min(cap, this.GetStackCount() + this.perStack));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.sdMrShredFuncs ??= [
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.GetStackCount();
        }
        OnTooltip(): number {
            return this.GetStackCount();
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sd_fractured_root")
    class modifier_ot_oh_sd_fractured_root extends BaseModifier {
        private slashRadius = 240;
        private echoPct = 18;
        private echoBossCap = 220;
        private echoIcd = 0.45;
        private slashDmg = 55;
        private maxPoisonProcs = 2;
        private mrShredPct = 4;
        private mrMaxStacks = 3;
        private mrDur = 4.0;
        private poisonProcs = 0;
        private lastEchoAt = -99;
        private inEcho = false;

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
            return "shadow_demon_disruption";
        }
        OnCreated(params: {
            slash_radius?: number;
            echo_pct?: number;
            echo_boss_cap?: number;
            echo_icd?: number;
            slash_damage?: number;
            max_poison_procs?: number;
            mr_shred_pct?: number;
            mr_max_stacks?: number;
            mr_dur?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            this.OnRefresh(params);
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const glowFx = Oh.createSpellParticle(
                    "particles/econ/items/shadow_demon/gate_of_hell/gate_of_hell_disruption_glow.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                this.AddParticle(glowFx, false, false, -1, false, false);

                const rayFx = Oh.createSpellParticle(
                    "particles/econ/items/shadow_demon/gate_of_hell/gate_of_hell_disruption_ray.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                this.AddParticle(rayFx, false, false, -1, false, false);

                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onVictimDamaged);
                }
            }
        }
        OnRefresh(params: {
            slash_radius?: number;
            echo_pct?: number;
            echo_boss_cap?: number;
            echo_icd?: number;
            slash_damage?: number;
            max_poison_procs?: number;
            mr_shred_pct?: number;
            mr_max_stacks?: number;
            mr_dur?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.slashRadius = math.max(120, params?.slash_radius ?? Int.sv(ab, "radius", 240));
            this.echoPct = math.max(5, params?.echo_pct ?? Int.sv(ab, "echo_pct", 18));
            this.echoBossCap = params?.echo_boss_cap ?? Oh.special(ab, "echo_boss_cap");
            this.echoIcd = math.max(0.2, params?.echo_icd ?? Int.sv(ab, "echo_icd", 0.45));
            this.slashDmg = params?.slash_damage ?? Oh.special(ab, "slash_damage");
            this.maxPoisonProcs = math.max(1, math.floor(params?.max_poison_procs ?? Int.sv(ab, "max_poison_procs", 2)));
            this.mrShredPct = math.max(1, params?.mr_shred_pct ?? Int.sv(ab, "mr_shred_pct", 4));
            this.mrMaxStacks = math.max(1, math.floor(params?.mr_max_stacks ?? Int.sv(ab, "mr_shred_max_stacks", 3)));
            this.mrDur = math.max(1.0, params?.mr_dur ?? Int.sv(ab, "mr_shred_duration", 4.0));
            this.poisonProcs = 0;
            this.SetStackCount(math.floor(this.echoPct + 0.5));
        }
        private onVictimDamaged(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.inEcho || params === undefined) return;
            const dmg = params.damage ?? 0;
            if (dmg <= 0) return;
            const flags = params.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS | DamageFlag.NO_SPELL_LIFESTEAL)) !== 0) return;

            const victim = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            const atk = params.attacker;
            if (
                victim === undefined ||
                victim.IsNull() ||
                !victim.IsAlive() ||
                victim.IsMagicImmune() ||
                caster === undefined ||
                caster.IsNull() ||
                atk === undefined ||
                atk.IsNull() ||
                atk.GetTeamNumber() !== caster.GetTeamNumber()
            ) {
                return;
            }
            const now = GameRules.GetGameTime();
            if (now - this.lastEchoAt < this.echoIcd) return;
            this.lastEchoAt = now;

            this.inEcho = true;
            const pos = victim.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/shadow_demon/sd_ti7_shadow_poison/sd_ti7_golden_shadow_poison_release_core.vpcf",
                pos,
                owner: Int.fxOwner(caster),
                extraPosCps: [2, 3],
            });
            Int.playSfx("Hero_ShadowDemon.ShadowPoison.Impact", victim, 0.2, 2);

            // Reflection #1: Mirrored Stereo Echo (capped cleanly on Bosses/Captains, no double-amp).
            let mirrorDmg = dmg * (this.echoPct * 0.01);
            if (this.echoBossCap > 0 && (Oh.isBossUnit(victim) || Oh.isCaptainOrEliteUnit(victim))) {
                mirrorDmg = math.min(mirrorDmg, this.echoBossCap);
            }
            if (mirrorDmg > 0) {
                Oh.dealOverhaulSpellDamage(
                    caster,
                    victim,
                    ab,
                    mirrorDmg,
                    DamageTypes.MAGICAL,
                    DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL,
                );
            }

            // Reflection #2: 240r Flank Slash applying Shadow Poison (if learned, max 2/cast) or stacking MR shred in OMG.
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const poisonAb = Oh.findAbilityOrOverhaul(anchor, "shadow_demon_shadow_poison");
            const applyPoison =
                poisonAb !== undefined &&
                !poisonAb.IsNull() &&
                poisonAb.GetLevel() > 0 &&
                this.poisonProcs < this.maxPoisonProcs;
            if (applyPoison) this.poisonProcs += 1;

            const slashFoes = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.slashRadius, true);
            for (let i = 0; i < slashFoes.length; i++) {
                const sf = slashFoes[i];
                Oh.dealOverhaulSpellDamage(
                    caster,
                    sf,
                    ab,
                    this.slashDmg,
                    DamageTypes.MAGICAL,
                    DamageFlag.NO_SPELL_LIFESTEAL,
                );
                if (!sf.IsNull() && sf.IsAlive()) {
                    if (applyPoison && poisonAb !== undefined) {
                        sf.AddNewModifier(caster, poisonAb, "modifier_ot_oh_sd_auto_poison", {
                            duration: Tw.scaleEnemyDebuffDur(caster, sf, Oh.posOr(poisonAb.GetSpecialValueFor("poison_duration"), 7.0)),
                            sbd: Oh.special(poisonAb, "stack_base_dmg"),
                            mas: Oh.posOr(poisonAb.GetSpecialValueFor("max_auto_stacks"), 4),
                        });
                    } else {
                        sf.AddNewModifier(caster, ab, "modifier_ot_oh_sd_mr_shred", {
                            duration: Tw.scaleEnemyDebuffDur(caster, sf, this.mrDur),
                            per_stack: this.mrShredPct,
                            max_stacks: this.mrMaxStacks,
                        });
                    }
                }
            }
            this.inEcho = false;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.sdFractureFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.GetStackCount();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// ============================================================================
// GROUP 4: Pugna, Terrorblade, Razor
// ============================================================================

function registerBatchE1Group4(): void {
    // ------------------------------------------------------------------------
    // 8. PUGNA (`pugna_nether_veil` KEEP_FIX + mobile `pugna_life_drain` Shard hook)
    // ------------------------------------------------------------------------

    @registerAbility("ot_pugna_decrepify")
    class ot_pugna_decrepify extends BaseAbility {
        GetAOERadius(): number {
            return this.GetSpecialValueFor("radius");
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const center = Int.resolveCastCenter(caster, origin, target, cursor);

            const radius = Tw.resolveUnitEffectiveRadius(caster, math.max(100, Int.sv(this, "radius", 360)));
            const veilDmg = Oh.special(this, "veil_damage");
            const debuffDur = math.max(0.5, Int.sv(this, "debuff_duration", 7.0));
            const magicAmpPct = Int.sv(this, "magic_amp_pct", 40);
            const slowPct = Int.sv(this, "slow_pct", 30);

            const fxOwn = Int.fxOwner(caster);
            Int.playSfx("Hero_Pugna.Decrepify", caster, 0.15, 2);
            Oh.burstFx({
                path: "particles/econ/items/pugna/dark_carnival/pugna_carnival_netherblast_pre_ring.vpcf",
                pos: center,
                owner: fxOwn,
                radiusCp: 1,
                radius,
                maxDurSec: 0.8,
            });
            Oh.burstFx({
                path: "particles/econ/items/pugna/dark_carnival/pugna_carnival_netherblast_flash_b.vpcf",
                pos: center,
                owner: fxOwn,
            });

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, this, veilDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "modifier_ot_oh_pugna_nether_veil", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, debuffDur),
                        magic_amp: magicAmpPct,
                        slow: slowPct,
                    });
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_pugna_nether_veil")
    class modifier_ot_oh_pugna_nether_veil extends BaseModifier {
        private magicAmpPct = 25;
        private slowPct = 30;
        private txSyncedOnce = false;
        private txScratch = { amp: 25, slow: 30 };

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
            return "pugna_decrepify";
        }
        OnCreated(params: { magic_amp?: number; slow?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.magicAmpPct = params?.magic_amp ?? Int.sv(ab, "magic_amp_pct", 25);
            this.slowPct = params?.slow ?? Int.sv(ab, "slow_pct", 30);
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/pugna/dark_carnival/pugna_carnival_life_drain_beam_cable.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(c ?? p),
                );
                ParticleManager.SetParticleControlEnt(fx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                setPfxControlEntHitloc(fx, 1, p, pos);
                this.AddParticle(fx, false, false, -1, false, false);
            }
            this.SetHasCustomTransmitterData(true);
            this.txSyncedOnce = true;
            this.SendBuffRefreshToClients();
        }
        OnRefresh(params: { magic_amp?: number; slow?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const nAmp = math.max(this.magicAmpPct, params?.magic_amp ?? Int.sv(ab, "magic_amp_pct", this.magicAmpPct));
            const nSlow = math.max(this.slowPct, params?.slow ?? Int.sv(ab, "slow_pct", this.slowPct));
            const changed = !this.txSyncedOnce || nAmp !== this.magicAmpPct || nSlow !== this.slowPct;
            this.magicAmpPct = nAmp;
            this.slowPct = nSlow;
            if (!changed) return;
            this.txSyncedOnce = true;
            this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { amp: number; slow: number } {
            this.txScratch.amp = this.magicAmpPct;
            this.txScratch.slow = this.slowPct;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { amp?: number; slow?: number } | undefined): void {
            data = unpackNumbers(data);
            if (data?.amp !== undefined) this.magicAmpPct = data.amp;
            if (data?.slow !== undefined) this.slowPct = data.slow;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.pugnaVeilFuncs ??= [
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.magicAmpPct;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.magicAmpPct;
        }
        OnTooltip2(): number {
            return this.slowPct;
        }
    }

    // The healing filter owns the exact pre-heal deficit. Only the synchronous
    // heal from this beam may grant mana. Nested beams restore their caller.
    let drainTarget: CDOTA_BaseNPC | undefined;
    let drainSource = -1;
    const giveDrainMana = (target: CDOTA_BaseNPC, overflow: number, source: number): void => {
        if (target !== drainTarget || (source > 0 && source !== drainSource)) return;
        OverhaulHooks.onDrainOverheal = undefined;
        target.GiveMana(overflow);
    };

    @registerModifier(MOD_FILE, "modifier_ot_oh_pugna_mobile_drain")
    class modifier_ot_oh_pugna_mobile_drain extends UnitAmountModifier {
        private readonly drainCredit = new HealCredit(this);
        private readonly transferCredit = new HealCredit(this);
        private beamPfx: ParticleID | undefined;
        private anchorEnt: CDOTA_BaseNPC | undefined;
        private wardEnt: CDOTA_BaseNPC | undefined;
        private tickAmount = 0;
        private sourceIndex = -1;
        private breakRange = 1050;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            const p = this.GetParent();
            const c = this.GetCaster();
            return p !== undefined && !p.IsNull() && c !== undefined && !c.IsNull() && p.GetTeamNumber() !== c.GetTeamNumber();
        }
        IsPurgable(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.MULTIPLE;
        }
        GetTexture(): string {
            return "pugna_life_drain";
        }
        OnCreated(params: {
            ward_idx?: number;
            scale_pct?: number;
            override_dps?: number;
        }): void {
            super.OnCreated();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (p === undefined || p.IsNull() || caster === undefined || caster.IsNull()) {
                this.Destroy();
                return;
            }
            const scalePct = math.max(10, params?.scale_pct ?? 100);
            const overrideDps = math.max(0, params?.override_dps ?? 0);
            const dps = overrideDps > 0 ? overrideDps : Oh.special(ab, "life_drain") * (scalePct * 0.01);
            this.tickAmount = dps * 0.25;
            this.sourceIndex = Oh.entIdxOf(ab);
            this.breakRange =
                (ab !== undefined && !ab.IsNull()
                    ? math.max(700, ab.GetEffectiveCastRange(caster.GetAbsOrigin(), p))
                    : 700) +
                Int.sv(ab, "drain_buffer", 200) +
                150;
            this.anchorEnt = Oh.resolveTangibleAllyAnchor(caster);
            if (params?.ward_idx !== undefined && params.ward_idx >= 0) {
                this.wardEnt = EntIndexToHScript(params.ward_idx as EntityIndex) as CDOTA_BaseNPC | undefined;
            }
            this.setAmount(dps);
            this.StartIntervalThink(0.25);
        }
        private ensureBeam(src: CDOTA_BaseNPC, dst: CDOTA_BaseNPC): void {
            if (this.beamPfx !== undefined) return;
            const friendly = src.GetTeamNumber() === dst.GetTeamNumber();
            const beamVpcf =
                this.wardEnt !== undefined
                    ? friendly
                        ? "particles/units/heroes/hero_pugna/pugna_shard_life_give.vpcf"
                        : "particles/units/heroes/hero_pugna/pugna_shard_life_drain.vpcf"
                    : friendly
                      ? "particles/units/heroes/hero_pugna/pugna_life_give.vpcf"
                      : "particles/units/heroes/hero_pugna/pugna_life_drain.vpcf";
            const pfx = Oh.createSpellParticle(beamVpcf, ParticleAttachment.CUSTOMORIGIN, Int.fxOwner(src));
            setPfxControlEntHitloc(pfx, 0, src);
            setPfxControlEntHitloc(pfx, 1, dst);
            this.beamPfx = pfx;
            this.AddParticle(pfx, false, false, -1, false, false);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const tgt = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (tgt === undefined || tgt.IsNull() || !tgt.IsAlive() || caster === undefined || caster.IsNull()) {
                this.Destroy();
                return;
            }
            const anchor =
                this.anchorEnt !== undefined && !this.anchorEnt.IsNull()
                    ? this.anchorEnt
                    : Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive() || !Oh.isActiveCombatOrFreePractice(anchor, true)) {
                this.Destroy();
                return;
            }
            let beamSrc = anchor;
            if (this.wardEnt !== undefined) {
                if (this.wardEnt.IsNull() || !this.wardEnt.IsAlive()) {
                    this.Destroy();
                    return;
                }
                beamSrc = this.wardEnt;
            } else if (caster.IsChanneling() && tgt.HasModifier("modifier_pugna_life_drain")) {
                return;
            }
            const sp = beamSrc.GetAbsOrigin();
            const tp = tgt.GetAbsOrigin();
            const dx = tp.x - sp.x;
            const dy = tp.y - sp.y;
            if (dx * dx + dy * dy > this.breakRange * this.breakRange) {
                this.Destroy();
                return;
            }
            this.ensureBeam(beamSrc, tgt);

            const tickAmt = this.tickAmount;
            if (tgt.GetTeamNumber() !== caster.GetTeamNumber()) {
                if (tgt.IsInvulnerable() || tgt.IsMagicImmune()) return;
                const dealt = Oh.dealOverhaulSpellDamage(caster, tgt, ab, tickAmt, DamageTypes.MAGICAL);
                if (dealt > 0 && anchor.IsAlive()) {
                    const priorHook = OverhaulHooks.onDrainOverheal;
                    const priorTarget = drainTarget;
                    const priorSource = drainSource;
                    drainTarget = anchor;
                    drainSource = this.sourceIndex;
                    OverhaulHooks.onDrainOverheal = giveDrainMana;
                    this.drainCredit.heal(anchor, dealt, ab);
                    OverhaulHooks.onDrainOverheal = priorHook;
                    drainTarget = priorTarget;
                    drainSource = priorSource;
                }
            } else if (tgt !== anchor) {
                this.transferCredit.heal(tgt, tickAmt, ab);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.pugnaDrainFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.amount;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_pugna_drain_hook")
    class modifier_ot_oh_pugna_drain_hook extends BaseModifier {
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
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const ab = params.ability;
            if (ab.GetAbilityName() !== "pugna_life_drain") return;
            if (!Oh.isOverhaulActiveForUnit(p)) return;

            const tgt = params.target ?? ab.GetCursorTarget();
            if (tgt === undefined || tgt.IsNull() || !tgt.IsAlive()) return;
            if (
                tgt.GetTeamNumber() !== p.GetTeamNumber() &&
                !tgt.HasModifier("modifier_pugna_life_drain") &&
                !p.IsChanneling()
            ) {
                return;
            }
            const rawChan = ab.GetChannelTime();
            const dur = rawChan > 0.5 ? math.min(10.0, rawChan) : math.max(4.0, Int.sv(ab, "AbilityDuration", 6.0));
            Int.playSfx("Hero_Pugna.LifeDrain.Cast", p, 0.2, 2);
            tgt.AddNewModifier(p, ab, "modifier_ot_oh_pugna_mobile_drain", { duration: dur, scale_pct: 100 });

            Oh.scheduleOverhaulTimer(0.03, () => {
                if (!p.IsNull() && p.IsAlive() && p.IsChanneling()) {
                    p.InterruptChannel();
                }
                return undefined;
            });

            if (Int.hasShard(p)) {
                const wardPct = ab.GetSpecialValueFor("shard_damage_pct_from_ward");
                if (wardPct > 0) {
                    const anchor = Oh.resolveTangibleAllyAnchor(p);
                    const ward = Int.findFriendlyNetherWard(p, anchor.GetAbsOrigin());
                    if (ward !== undefined && !ward.IsNull() && ward.IsAlive()) {
                        const wp = ward.GetAbsOrigin();
                        const foes = Oh.queryOverhaulEnemies(p.GetTeamNumber(), wp, 1050, true);
                        const sec =
                            Oh.pickClosestEnemy(foes, wp.x, wp.y, tgt) ??
                            (tgt.GetTeamNumber() !== p.GetTeamNumber() ? tgt : undefined);
                        if (sec !== undefined && !sec.IsNull() && sec.IsAlive()) {
                            sec.AddNewModifier(p, ab, "modifier_ot_oh_pugna_mobile_drain", {
                                duration: dur,
                                ward_idx: Oh.entIdxOf(ward),
                                scale_pct: wardPct,
                            });
                        }
                    }
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }

    // ------------------------------------------------------------------------
    // 9. TERRORBLADE (`tb_soul_sever` — 0 Hz Desperation Soul Sever & Backlash Pact)
    // ------------------------------------------------------------------------

    @registerAbility("ot_terrorblade_sunder")
    class ot_terrorblade_sunder extends BaseAbility {
        GetAOERadius(): number {
            return this.GetSpecialValueFor("radius");
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const primary = Int.resolveEnemyTarget(caster, origin, target, cursor, 850, true);
            if (primary === undefined || primary.IsNull() || !primary.IsAlive()) return;
            if (primary.TriggerSpellAbsorb(this)) return;

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const center = primary.GetAbsOrigin();
            const radius = Tw.resolveUnitEffectiveRadius(caster, math.max(120, Int.sv(this, "radius", 325)));
            const baseDmg = Oh.special(this, "base_damage");
            const curHpRatio = Int.sv(this, "current_hp_ratio", 0.14);
            const hpDmgCap = Oh.special(this, "boss_hp_dmg_cap");
            const splashDmg = Oh.special(this, "splash_damage");
            const maxDespMult = math.max(1.0, Int.sv(this, "max_desp_mult", 2.2));
            const clutchFloorPct = math.max(0, Int.sv(this, "clutch_floor_pct", 20));
            const healRatio = math.max(0, Int.sv(this, "heal_ratio", 0.65));
            const vampPct = math.max(10, Int.sv(this, "vamp_pct", 35));
            const backlashPct = math.max(5, Int.sv(this, "backlash_pct", 25));
            const contractDur = math.max(1.0, Int.sv(this, "contract_duration", 5.0));

            const anchorMaxHp = math.max(1, anchor.GetMaxHealth());
            const anchorHpFrac = anchor.GetHealth() / anchorMaxHp;
            const despT = math.max(0, math.min(1, (1.0 - anchorHpFrac) / 0.75));
            const despMult = 1.0 + despT * (maxDespMult - 1.0);

            const fxOwn = Int.fxOwner(caster);
            Int.playSfx("Hero_Terrorblade.Sunder.Cast", caster, 0.15, 2);
            Int.playSfx("Hero_Terrorblade.Sunder.Target", primary, 0.15, 2);

            Oh.burstFx({
                path: "particles/econ/items/terrorblade/dreadhunt/dreadhunt_skadi_projectile_launch.vpcf",
                pos: origin,
                owner: fxOwn,
                extraPosCps: [3],
            });
            Oh.burstFx({
                path: "particles/econ/items/terrorblade/terrorblade_back_ti8/terrorblade_sunder_ti8_ground_scorch.vpcf",
                pos: center,
                owner: fxOwn,
                extraPosCps: [3, 16],
            });
            Oh.burstFx({
                path: "particles/econ/items/terrorblade/dreadhunt/dreadhunt_skadi_projectile_explosion.vpcf",
                pos: center,
                owner: fxOwn,
                cp1Pos: origin,
                extraPosCps: [3],
            });

            // Single ApplyDamage per unit: PURE primary (strictly capped % HP across ALL units) + 325r Magic splash.
            const hpChunk = math.min(primary.GetHealth() * curHpRatio, hpDmgCap);
            const primaryTotal = (baseDmg + hpChunk) * despMult;
            let totalDealt = Oh.dealOverhaulSpellDamage(
                caster,
                primary,
                this,
                primaryTotal,
                DamageTypes.PURE,
                DamageFlag.NO_SPELL_AMPLIFICATION,
            );
            if (!primary.IsNull() && primary.IsAlive()) {
                primary.AddNewModifier(caster, this, "modifier_ot_oh_tb_soul_contract_debuff", {
                    duration: Tw.scaleEnemyDebuffDur(caster, primary, contractDur),
                    vamp: vampPct,
                    backlash: backlashPct,
                });
            }

            const splashEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, true);
            const scaledSplash = splashDmg * despMult;
            for (let i = 0; i < splashEnemies.length; i++) {
                const e = splashEnemies[i];
                if (e === primary || e.IsNull() || !e.IsAlive()) continue;
                if (Tw.allowImpactFx(i, 3)) {
                    Oh.burstFx({
                        path: "particles/econ/items/terrorblade/dreadhunt/dreadhunt_skadi_projectile_explosion.vpcf",
                        pos: e.GetAbsOrigin(),
                        owner: fxOwn,
                        cp1Pos: origin,
                        extraPosCps: [3],
                    });
                }
                totalDealt += Oh.dealOverhaulSpellDamage(caster, e, this, scaledSplash, DamageTypes.MAGICAL);
            }

            if (!anchor.IsNull() && anchor.IsAlive()) {
                const missingHp = math.max(0, anchorMaxHp - anchor.GetHealth());
                const clutchFloor = missingHp * (clutchFloorPct * 0.01);
                const siphonHeal = math.min(totalDealt * healRatio, anchorMaxHp * 0.45);
                const finalHeal = clutchFloor + siphonHeal;
                if (finalHeal > 0) {
                    healFromSource(this, anchor, finalHeal);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_tb_soul_contract_debuff")
    class modifier_ot_oh_tb_soul_contract_debuff extends BaseModifier {
        private readonly pactCredit = new HealCredit(this);
        private vampPct = 35;
        private backlashPct = 25;
        private txSyncedOnce = false;
        private txScratch = { v: 35, b: 25 };
        private inBacklash = false;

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
            return "terrorblade_sunder";
        }
        OnCreated(params: { vamp?: number; backlash?: number }): void {
            if (!Tw.IS_SRV) return;
            this.OnRefresh(params);
            const p = this.GetParent();
            const caster = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const trailFx = Oh.createSpellParticle(
                    "particles/econ/items/terrorblade/dreadhunt/dreadhunt_skadi_projectile_trail.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    Int.fxOwner(caster ?? p),
                );
                ParticleManager.SetParticleControlEnt(trailFx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                setPfxControlEntHitloc(trailFx, 3, p, pos);
                this.AddParticle(trailFx, false, false, -1, false, false);

                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onVictimDamaged);
                    hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onVictimDealtDamage, true);
                }
            }
            this.SetHasCustomTransmitterData(true);
            this.txSyncedOnce = true;
            this.SendBuffRefreshToClients();
        }
        OnRefresh(params: { vamp?: number; backlash?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const nVamp = math.max(this.vampPct, params?.vamp ?? Int.sv(ab, "vamp_pct", 35));
            const nBack = math.max(this.backlashPct, params?.backlash ?? Int.sv(ab, "backlash_pct", 25));
            const changed = !this.txSyncedOnce || nVamp !== this.vampPct || nBack !== this.backlashPct;
            this.vampPct = nVamp;
            this.backlashPct = nBack;
            if (!changed) return;
            this.txSyncedOnce = true;
            this.SendBuffRefreshToClients();
        }
        private onVictimDamaged(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.inBacklash || params === undefined) return;
            const dmg = params.damage ?? 0;
            if (dmg <= 0) return;
            const flags = params.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS | DamageFlag.NO_SPELL_LIFESTEAL)) !== 0) return;

            const caster = this.GetCaster();
            const atk = params.attacker;
            if (caster === undefined || caster.IsNull() || atk === undefined || atk.IsNull()) return;
            if (atk.GetTeamNumber() !== caster.GetTeamNumber()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (!anchor.IsNull() && anchor.IsAlive()) {
                this.pactCredit.heal(anchor, dmg * (this.vampPct * 0.01), this.GetAbility());
            }
        }
        private onVictimDealtDamage(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.inBacklash || params === undefined) return;
            const dmg = params.damage ?? 0;
            if (dmg <= 0) return;
            const flags = params.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS | DamageFlag.NO_SPELL_LIFESTEAL)) !== 0) return;

            const victim = this.GetParent();
            const caster = this.GetCaster();
            const hitUnit = params.unit;
            if (
                victim === undefined ||
                victim.IsNull() ||
                !victim.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                hitUnit === undefined ||
                hitUnit.IsNull()
            ) {
                return;
            }
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (hitUnit !== anchor && hitUnit !== caster) return;

            this.inBacklash = true;
            Oh.dealOverhaulSpellDamage(
                caster,
                victim,
                this.GetAbility(),
                dmg * (this.backlashPct * 0.01),
                DamageTypes.PURE,
                DamageFlag.REFLECTION | DamageFlag.NO_SPELL_LIFESTEAL | DamageFlag.NO_SPELL_AMPLIFICATION,
            );
            this.inBacklash = false;
        }
        AddCustomTransmitterData(): { v: number; b: number } {
            this.txScratch.v = this.vampPct;
            this.txScratch.b = this.backlashPct;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { v?: number; b?: number } | undefined): void {
            data = unpackNumbers(data);
            if (data?.v !== undefined) this.vampPct = data.v;
            if (data?.b !== undefined) this.backlashPct = data.b;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.tbPactFuncs ??= [ModifierFunction.TOOLTIP, ModifierFunction.TOOLTIP2]);
        }
        OnTooltip(): number {
            return this.vampPct;
        }
        OnTooltip2(): number {
            return this.backlashPct;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }

    // ------------------------------------------------------------------------
    // 10. RAZOR (`razor_static_lifedrain` — 0 Hz Storm Conduit & Voltage Snap, Shard)
    // ------------------------------------------------------------------------

    @registerModifier(MOD_FILE, "modifier_ot_oh_razor_storm_conduit")
    class modifier_ot_oh_razor_storm_conduit extends BaseModifier {
        private readonly snapCredit = new HealCredit(this);
        private anchor: CDOTA_BaseNPC | undefined;
        private sapPerStack = 6;
        private maxStacks = 8;
        private snapBase = 80;
        private snapPerStack = 35;
        private corridorWidth = 175;
        private snapHealPct = 45;
        private breakRangeSq = 850 * 850;
        private hasShard = false;
        private shardSlowPerStack = 6;
        private shardJoltDmg = 75;
        private shardJoltRad = 450;
        private sapTotal = 0;
        private slowTotal = 0;
        private txSyncedOnce = false;
        private txScratch = { sap: 0, slow: 0 };
        private snapped = false;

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
            return "razor_static_link";
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const tgt = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (tgt === undefined || tgt.IsNull() || caster === undefined || caster.IsNull()) {
                this.Destroy();
                return;
            }
            this.anchor = Oh.resolveTangibleAllyAnchor(caster);
            this.hasShard = Int.hasShard(caster);
            this.sapPerStack = math.max(1, Oh.getOverhaulVal(ab, "razor_static_lifedrain", "drain_attack"));
            this.maxStacks = math.max(2, math.floor(Oh.getOverhaulVal(ab, "razor_static_lifedrain", "max_stacks") + 0.5));
            this.snapBase = Oh.getOverhaulVal(ab, "razor_static_lifedrain", "snap_base_damage");
            this.snapPerStack = Oh.getOverhaulVal(ab, "razor_static_lifedrain", "snap_damage_per_stack");
            this.corridorWidth = math.max(100, Oh.getOverhaulVal(ab, "razor_static_lifedrain", "corridor_width"));
            this.snapHealPct = math.max(0, Oh.getOverhaulVal(ab, "razor_static_lifedrain", "snap_heal_pct"));
            this.shardSlowPerStack = math.max(0, Oh.getOverhaulVal(ab, "razor_static_lifedrain", "shard_slow_per_stack"));
            this.shardJoltDmg = Oh.getOverhaulVal(ab, "razor_static_lifedrain", "shard_jolt_damage");
            this.shardJoltRad = Tw.resolveUnitEffectiveRadius(
                caster,
                math.max(250, Oh.getOverhaulVal(ab, "razor_static_lifedrain", "shard_jolt_radius")),
            );
            const shardBreakBonus = this.hasShard
                ? math.max(0, Oh.getOverhaulVal(ab, "razor_static_lifedrain", "shard_break_range_bonus"))
                : 0;
            const castRange = ab !== undefined && !ab.IsNull() ? math.max(550, ab.GetEffectiveCastRange(caster.GetAbsOrigin(), tgt)) : 550;
            const breakRange = castRange + Int.sv(ab, "drain_range_buffer", 250) + shardBreakBonus + 100;
            this.breakRangeSq = breakRange * breakRange;
            this.snapped = false;

            // Attach Arcana tether beam using hitloc CP0 (caster) & CP1 (target).
            const _tetherTag = Oh.getOverhaulVal(ab, "razor_static_lifedrain", "drain_attack");
            if (_tetherTag >= 0) {
                const beamFx = Oh.createSpellParticle(
                    "particles/econ/items/razor/razor_arcana/razor_arcana_static_link_beam_dark.vpcf",
                    ParticleAttachment.CUSTOMORIGIN,
                    Int.fxOwner(caster),
                );
                setPfxControlEntHitloc(beamFx, 0, this.anchor);
                setPfxControlEntHitloc(beamFx, 1, tgt);
                this.AddParticle(beamFx, false, false, -1, false, false);
            }

            // Start with 1 initial coil charge on tether latch.
            this.SetStackCount(1);
            this.sapTotal = this.sapPerStack;
            this.slowTotal = this.hasShard ? this.shardSlowPerStack : 0;
            this.SetHasCustomTransmitterData(true);
            this.txSyncedOnce = true;
            this.SendBuffRefreshToClients();

            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(this.anchor, "ON_ATTACK_LANDED", this, this.onOwnerAttackLanded, true);
                hub.subscribeTarget(tgt, "ON_DEATH", this, this.onLinkedTargetDeath);
            }
        }
        private syncWire(): void {
            this.txSyncedOnce = true;
            this.SendBuffRefreshToClients();
        }
        private onLinkedTargetDeath(_params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || this.snapped) return;
            this.triggerVoltageSnap();
            if (!this.IsNull()) this.Destroy();
        }
        private onOwnerAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.snapped || params === undefined) return;
            const tgt = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            const anchor = this.anchor;
            if (
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                anchor === undefined ||
                anchor.IsNull() ||
                !anchor.IsAlive()
            ) {
                this.Destroy();
                return;
            }
            if (params.target !== tgt) return;

            const cp = anchor.GetAbsOrigin();
            const tp = tgt.GetAbsOrigin();
            const dx = tp.x - cp.x;
            const dy = tp.y - cp.y;
            if (dx * dx + dy * dy > this.breakRangeSq) {
                this.triggerVoltageSnap();
                if (!this.IsNull()) this.Destroy();
                return;
            }

            const nextStacks = math.min(this.maxStacks, this.GetStackCount() + 1);
            this.SetStackCount(nextStacks);
            this.sapTotal = nextStacks * this.sapPerStack;
            this.slowTotal = this.hasShard ? math.min(60, nextStacks * this.shardSlowPerStack) : 0;
            this.syncWire();

            const _atkTag = Oh.getOverhaulVal(ab, "razor_static_lifedrain", "snap_damage_per_stack");
            if (_atkTag >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/razor/razor_arcana/razor_arcana_strike_top_sword.vpcf",
                    pos: tp,
                    owner: Int.fxOwner(caster),
                    cp1Pos: cp,
                });
            }

            // Aghanim's Shard: every 3rd stack triggers a mini Storm Surge jolt hitting target + up to 2 nearby foes.
            if (this.hasShard && nextStacks % 3 === 0 && this.shardJoltDmg > 0) {
                Int.playSfx("Hero_Razor.UnstableCurrent.Target", tgt, 0.2, 2);
                const joltFoes = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), tp, this.shardJoltRad, true);
                let hits = 0;
                for (let i = 0; i < joltFoes.length && hits < 3; i++) {
                    const jf = joltFoes[i];
                    Oh.dealOverhaulSpellDamage(caster, jf, ab, this.shardJoltDmg, DamageTypes.MAGICAL);
                    if (!jf.IsNull() && jf.IsAlive() && jf !== tgt) {
                        Oh.applyGenericMsSlow(jf, caster, ab, math.min(40, this.shardSlowPerStack * 3), 1.5);
                    }
                    hits += 1;
                }
            }

            if (nextStacks >= this.maxStacks) {
                this.triggerVoltageSnap();
                if (!this.IsNull()) this.Destroy();
            }
        }
        private triggerVoltageSnap(): void {
            if (this.snapped) return;
            this.snapped = true;
            const tgt = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            const anchor = this.anchor;
            if (
                tgt === undefined ||
                tgt.IsNull() ||
                caster === undefined ||
                caster.IsNull() ||
                anchor === undefined ||
                anchor.IsNull()
            ) {
                return;
            }
            if (!Oh.isActiveCombatOrFreePractice(anchor, true) && !Oh.isActiveCombatOrFreePractice(caster, true)) {
                return;
            }

            const stacks = math.max(1, this.GetStackCount());
            const snapDmg = this.snapBase + stacks * this.snapPerStack;
            const cp = anchor.GetAbsOrigin();
            const tp = tgt.GetAbsOrigin();

            const _snapTag = Oh.getOverhaulVal(ab, "razor_static_lifedrain", "snap_base_damage");
            if (_snapTag >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/razor/razor_arcana/razor_arcana_static_link_v2_end.vpcf",
                    pos: tp,
                    cp1Pos: cp,
                    owner: Int.fxOwner(caster),
                });
            }
            Int.playSfx("Hero_Razor.StormSurge.Proc", tgt, 0.15, 2);

            const mid = Vector((cp.x + tp.x) * 0.5, (cp.y + tp.y) * 0.5, tp.z);
            const halfLen = math.sqrt((tp.x - cp.x) * (tp.x - cp.x) + (tp.y - cp.y) * (tp.y - cp.y)) * 0.5;
            const scanRad = halfLen + this.corridorWidth + 64;
            const widthSq = this.corridorWidth * this.corridorWidth;

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), mid, scanRad, true);
            let totalDealt = 0;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e !== tgt) {
                    const ep = e.GetAbsOrigin();
                    if (Int.pointToSegmentDistSq(ep.x, ep.y, cp.x, cp.y, tp.x, tp.y) > widthSq) {
                        continue;
                    }
                }
                totalDealt += Oh.dealOverhaulSpellDamage(caster, e, ab, snapDmg, DamageTypes.MAGICAL);
            }
            if (totalDealt > 0 && this.snapHealPct > 0 && anchor.IsAlive()) {
                this.snapCredit.heal(anchor, totalDealt * (this.snapHealPct * 0.01), ab);
            }
        }
        AddCustomTransmitterData(): { sap: number; slow: number } {
            this.txScratch.sap = this.sapTotal;
            this.txScratch.slow = this.slowTotal;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { sap?: number; slow?: number } | undefined): void {
            data = unpackNumbers(data);
            if (data?.sap !== undefined) this.sapTotal = data.sap;
            if (data?.slow !== undefined) this.slowTotal = data.slow;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (E1.razorConduitFuncs ??= [
                ModifierFunction.PREATTACK_BONUS_DAMAGE,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierPreAttack_BonusDamage(): number {
            const p = this.GetParent();
            // Avoid double-sapping if combat_event_hub's legacy fallback debuff is concurrently active.
            if (p !== undefined && !p.IsNull() && p.HasModifier("mod_ot_u_static_link_debuff")) {
                return 0;
            }
            return -this.sapTotal;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowTotal;
        }
        OnTooltip(): number {
            return this.sapTotal;
        }
        OnTooltip2(): number {
            return this.slowTotal;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                if (this.anchor !== undefined) hub.unsubscribeMod(this.anchor, this);
                hub.unsubscribeMod(this.GetParent(), this);
            }
            if (!this.snapped) {
                this.triggerVoltageSnap();
            }
            this.anchor = undefined;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_razor_static_lifedrain_hook")
    class modifier_ot_oh_razor_static_lifedrain_hook extends BaseModifier {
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
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const ab = params.ability;
            if (ab.GetAbilityName() !== "razor_static_link") return;
            if (!Oh.isOverhaulActiveForUnit(p) || !Oh.isActiveCombatOrFreePractice(p)) return;

            const tgt = params.target ?? ab.GetCursorTarget();
            if (tgt === undefined || tgt.IsNull() || !tgt.IsAlive() || tgt.GetTeamNumber() === p.GetTeamNumber()) {
                return;
            }
            const hasNativeLink =
                tgt.HasModifier("modifier_razor_static_link_debuff") ||
                p.HasModifier("modifier_razor_static_link_buff");
            if (!hasNativeLink) {
                if (tgt.IsHero()) return;
                if (tgt.TriggerSpellAbsorb(ab)) return;
            }
            const dur = math.max(3.0, math.min(10.0, Int.sv(ab, "drain_length", 8.0)));
            const existing = tgt.FindModifierByNameAndCaster("modifier_ot_oh_razor_storm_conduit", p);
            if (existing !== undefined && !existing.IsNull()) {
                existing.Destroy();
            }
            tgt.AddNewModifier(p, ab, "modifier_ot_oh_razor_storm_conduit", { duration: dur });
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) hub.unsubscribeMod(this.GetParent(), this);
        }
    }
}

registerBatchE1Group1();
registerBatchE1Group2();
registerBatchE1Group3();
registerBatchE1Group4();

Oh.registerIntrinsicOverhaulHook("legion_commander_moment_of_courage", "modifier_ot_oh_lc_moc_self_hook");
Oh.registerIntrinsicOverhaulHook("dazzle_shadow_wave", "modifier_ot_overhaul_dazzle_wave_hook");
Oh.registerIntrinsicOverhaulHook("pugna_life_drain", "modifier_ot_oh_pugna_drain_hook");
Oh.registerIntrinsicOverhaulHook("razor_static_link", "modifier_ot_oh_razor_static_lifedrain_hook");
