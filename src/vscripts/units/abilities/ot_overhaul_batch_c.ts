import { healFromSource } from "../../shared/health_credit";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Batch C Overhauls (5 surviving):
 *  - Spirit Breaker (`sb_commanders_regalia` [RD: 0 Hz Spectral Stampede Aura], `sb_frenzied_whistle` [KF + Shard])
 *  - Mars (`mars_legion_standard` [KF + Scepter])
 *  - Marci (`marci_porters_gauntlets` [KF + MotionHorizontal hold], `marci_spring_boots` [RD: ot_marci_companion_run + Scepter/Shard])
 */

import { readAbilityManaCost } from "../../core/ability_amounts";
import { setPfxControlEntHitloc } from "../../modifiers/particle_bindings";
import {
    BaseAbility,
    BaseModifier,
    BaseModifierMotionBoth,
    BaseModifierMotionHorizontal,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";

const MOD_FILE = "units/abilities/ot_overhaul_batch_c.lua";

interface MarciHeldEntry {
    unit: CDOTA_BaseNPC;
    ox: number;
    oy: number;
    h: number;
}

interface MarsBulwarkRedirectEntry {
    mod: CDOTA_Buff;
    parent: CDOTA_BaseNPC;
    ab: CDOTABaseAbility | undefined;
    abLv: number;
    chance: number;
    redirRangeSq: number;
    frontCos: number;
    sideCos: number;
    frontRedPct: number;
    sideRedPct: number;
}

const BC = {
    stampedeStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    sbChargeFuncs: undefined as ModifierFunction[] | undefined,
    bulwarkPassiveFuncs: undefined as ModifierFunction[] | undefined,
    bulwarkDisarmStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    bulwarkEmptyStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    heldEnemyStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    heldEnemyFuncs: undefined as ModifierFunction[] | undefined,
    marciHasteStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    heldUnitsByMarci: {} as Record<number, MarciHeldEntry[] | undefined>,
    marsFormationIdxByEnt: {} as Record<number, number | undefined>,
    activeBulwarkEntries: [] as MarsBulwarkRedirectEntry[],
    inBulwarkRedirect: false,
};

const BC_FFI = {
    resetPropSeq(this: void, prop: CBaseEntity, seqName: string): void {
        (prop as CBaseAnimatingActivity).ResetSequence(seqName);
    },
    dealRedirectDamage(
        this: void,
        attacker: CDOTA_BaseNPC,
        mars: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        dmg: number,
    ): void {
        if (dmg <= 0 || mars.IsNull() || !mars.IsAlive()) return;
        Tw.getItemEventHub()?.dealSafeDamage(
            attacker,
            mars,
            ab,
            dmg,
            DamageTypes.PHYSICAL,
            DamageFlag.NO_SPELL_AMPLIFICATION,
        );
    },
};

function pfxOwner(u: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
    return Oh.resolveIllusionOwnerHero(u) ?? u;
}

if (Tw.IS_SRV) {
    Oh.registerRoundCleanupCallback("batch_c", () => {
        BC.heldUnitsByMarci = {};
        BC.marsFormationIdxByEnt = {};
        BC.activeBulwarkEntries.length = 0;
        Oh.setOverhaulDamageHookActive("mars_bulwark_redirect", false);
        BC.inBulwarkRedirect = false;
    });
}

// ============================================================================
// 18.2 SPIRIT BREAKER — Spectral Stampede (`spirit_breaker_bulldoze`, REDESIGN)
// ============================================================================

function computeGreaterBashStats(
    sb: CDOTA_BaseNPC,
    fbLv: number,
    bonusMsOverride = 0,
): { dmg: number; stun: number; kbDist: number; kbDur: number } {
    const pct = math.max(
        Oh.hook.greaterBashMinPercent,
        Oh.getLinkedAbilitySpecial(sb, "spirit_breaker_greater_bash", "damage", fbLv),
    );
    const ms = math.max(310, sb.GetMoveSpeedModifier(sb.GetBaseMoveSpeed(), false) + bonusMsOverride);
    const stun = math.max(0.9, Oh.getLinkedAbilitySpecial(sb, "spirit_breaker_greater_bash", "duration", fbLv));
    const kbDist = math.max(140, Oh.getLinkedAbilitySpecial(sb, "spirit_breaker_greater_bash", "knockback_distance", fbLv));
    const kbDur = math.max(0.35, Oh.getLinkedAbilitySpecial(sb, "spirit_breaker_greater_bash", "knockback_duration", fbLv));
    return { dmg: ms * (pct * 0.01), stun, kbDist, kbDur };
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_sb_stampede_trample extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const enemy = this.GetParent();
        const sb = this.GetCaster();
        const ab = this.GetAbility();
        if (
            enemy === undefined ||
            enemy.IsNull() ||
            !enemy.IsAlive() ||
            Oh.isUnitDefeatedOrDead(enemy) ||
            enemy.IsInvulnerable() ||
            enemy.IsMagicImmune() ||
            sb === undefined ||
            sb.IsNull() ||
            !sb.IsAlive() ||
            ab === undefined ||
            ab.IsNull() ||
            !Oh.isActiveCombatOrFreePractice(sb)
        ) {
            return;
        }
        const auraMod = sb.FindModifierByName(
            "modifier_ot_overhaul_sb_stampede_aura",
        ) as modifier_ot_overhaul_sb_stampede_aura | undefined;
        if (auraMod === undefined || auraMod.IsNull()) return;
        if (!auraMod.tryStampTrample(enemy)) return;

        const fbLv = Oh.getOverhaulVal(ab, "sb_commanders_regalia", "unlearned_bash_fallback_lvl");
        const powerMult = Oh.getOverhaulVal(ab, "sb_commanders_regalia", "greater_bash_power_pct") * 0.01;
        const stunScale = Oh.getOverhaulVal(ab, "sb_commanders_regalia", "echo_pct") * 0.01;
        const stats = computeGreaterBashStats(sb, fbLv);
        const dmg = stats.dmg * powerMult;

        Oh.burstFx({
            path: "particles/econ/events/fall_2022/shivas/shivas_guard_fall2022_active_pulse.vpcf",
            pos: enemy.GetAbsOrigin(),
            owner: sb,
        });
        Tw.getItemEventHub()?.emitCombatSound("Hero_Spirit_Breaker.GreaterBash", enemy, 0.15, 3);

        Oh.dealOverhaulSpellDamage(sb, enemy, ab, dmg, DamageTypes.MAGICAL);
        if (!enemy.IsNull() && enemy.IsAlive()) {
            const stunDur = Tw.scaleEnemyDebuffDur(sb, enemy, stats.stun * stunScale);
            if (stunDur > 0) {
                enemy.AddNewModifier(sb, ab, "modifier_bashed", { duration: stunDur });
            }
            if (!Oh.isDisplacementImmuneUnit(enemy)) {
                const sp = sb.GetAbsOrigin();
                enemy.AddNewModifier(sb, ab, "modifier_knockback", {
                    center_x: sp.x,
                    center_y: sp.y,
                    center_z: sp.z,
                    duration: stats.kbDur,
                    knockback_duration: stats.kbDur,
                    knockback_distance: stats.kbDist * powerMult,
                    knockback_height: 40,
                    should_stun: 0,
                });
            }
        }

        const barAmt = Oh.getOverhaulVal(ab, "sb_commanders_regalia", "return_barrier_per_hit");
        const barCap = Oh.getOverhaulVal(ab, "sb_commanders_regalia", "max_shield");
        const barDur = Oh.getOverhaulVal(ab, "sb_commanders_regalia", "barrier_duration");
        if (barAmt > 0 && !sb.IsNull() && sb.IsAlive()) {
            Oh.applyOverhaulAllBarrier(sb, sb, ab, barAmt, barDur, barCap);
        }
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_sb_stampede_aura extends BaseModifier {
    private trampleRadius = 220;
    private trampleIcd = 1.5;
    private lastTrampleByEnt: Record<number, number | undefined> = {};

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
        return "spirit_breaker_bulldoze";
    }
    GetEffectName(): string {
        return "particles/econ/items/spirit_breaker/spirit_breaker_iron_surge/spirit_breaker_charge_wave_iron.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    private readAuraVals(): void {
        const ab = this.GetAbility();
        this.trampleRadius = Oh.posOr(Oh.getOverhaulVal(ab, "sb_commanders_regalia", "radius"), 220);
        this.trampleIcd = math.max(0.25, Oh.getOverhaulVal(ab, "sb_commanders_regalia", "target_icd"));
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (BC.stampedeStates ??= {
            [ModifierState.NO_UNIT_COLLISION]: true,
        });
    }
    IsAura(): boolean {
        return true;
    }
    GetModifierAura(): string {
        return "modifier_ot_overhaul_sb_stampede_trample";
    }
    GetAuraRadius(): number {
        return this.trampleRadius;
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
    GetAuraDuration(): number {
        return 0.1;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.lastTrampleByEnt = {};
        this.readAuraVals();
        const p = this.GetParent();
        const _rad = Oh.getOverhaulVal(this.GetAbility(), "sb_commanders_regalia", "radius");
        if (p !== undefined && !p.IsNull() && _rad >= 0) {
            const cracks = Oh.createSpellParticle(
                "particles/econ/items/spirit_breaker/spirit_breaker_iron_surge/spirit_breaker_charge_cracks_iron.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                pfxOwner(p),
            );
            ParticleManager.SetParticleControlEnt(cracks, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", p.GetAbsOrigin(), true);
            this.AddParticle(cracks, false, false, -1, false, false);
        }
    }
    OnRefresh(): void {
        if (!Tw.IS_SRV) return;
        this.readAuraVals();
    }
    public tryStampTrample(enemy: CDOTA_BaseNPC): boolean {
        const eIdx = Oh.entIdxOf(enemy);
        if (eIdx < 0) return false;
        const now = GameRules.GetGameTime();
        if (now - (this.lastTrampleByEnt[eIdx] ?? -99) < this.trampleIcd) return false;
        this.lastTrampleByEnt[eIdx] = now;
        return true;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_sb_bulldoze_hook extends BaseModifier {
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
            Tw.getItemEventHub()?.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
        }
    }
    private onCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "spirit_breaker_bulldoze") return;
        const p = this.GetParent();
        const ab = params.ability;
        if (
            p === undefined ||
            p.IsNull() ||
            Tw.isWeakIllusion(p) ||
            !Oh.isOverhaulActiveForUnit(p) ||
            !Oh.isActiveCombatOrFreePractice(p)
        ) {
            return;
        }
        const cfgDur = Oh.getOverhaulVal(ab, "sb_commanders_regalia", "buff_duration");
        const bullMod = p.FindModifierByName("modifier_spirit_breaker_bulldoze");
        const rem = bullMod !== undefined && !bullMod.IsNull() ? bullMod.GetRemainingTime() : 0;
        const effDur = math.max(rem, cfgDur);
        const target = Oh.resolveTangibleAllyAnchor(p);
        if (!target.IsNull() && target.IsAlive()) {
            target.AddNewModifier(p, ab, "modifier_ot_overhaul_sb_stampede_aura", { duration: effDur });
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("spirit_breaker_bulldoze", "modifier_ot_overhaul_sb_bulldoze_hook");

// ============================================================================
// 18.1 SPIRIT BREAKER — Frenzied Whistle (`ot_spirit_breaker_charge_of_darkness`, KEEP_FIX + Shard)
// ============================================================================

function applySpiritBreakerBashToTarget(
    sb: CDOTA_BaseNPC,
    target: CDOTA_BaseNPC,
    ab: CDOTABaseAbility | undefined,
    stunOverride?: number,
    bonusMsOverride = 0,
): void {
    if (!Tw.IS_SRV || sb.IsNull() || target.IsNull() || Oh.isUnitDefeatedOrDead(target) || target.IsInvulnerable()) return;
    const stats = computeGreaterBashStats(sb, 1, bonusMsOverride);
    const _rad = Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "bash_radius");
    const tp = target.GetAbsOrigin();
    if (_rad >= 0) {
        Oh.burstFx({
            path: "particles/econ/events/fall_2022/teleport/teleport_start_fall2022_splats_instant.vpcf",
            pos: tp,
            owner: sb,
        });
        const _stun = Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "stun_duration");
        if (_stun >= 0) {
            const bitsFx = Oh.createSpellParticle(
                "particles/econ/items/spirit_breaker/spirit_breaker_weapon_ti8/spirit_breaker_bash_ti8_bits.vpcf",
                ParticleAttachment.WORLDORIGIN,
                pfxOwner(sb),
            );
            ParticleManager.SetParticleControl(bitsFx, 0, tp);
            setPfxControlEntHitloc(bitsFx, 1, target, tp);
            Tw.destroyTimedParticle(bitsFx, 0.35);
        }
    }
    Tw.getItemEventHub()?.emitCombatSound("Hero_Spirit_Breaker.GreaterBash", target, 0.12, 3);

    Oh.dealOverhaulSpellDamage(sb, target, ab, stats.dmg, DamageTypes.MAGICAL);
    if (!target.IsNull() && target.IsAlive()) {
        const d = Tw.scaleEnemyDebuffDur(sb, target, stunOverride ?? stats.stun);
        target.AddNewModifier(sb, ab, "modifier_bashed", { duration: d });
        if (!Oh.isDisplacementImmuneUnit(target)) {
            const sp = sb.GetAbsOrigin();
            target.AddNewModifier(sb, ab, "modifier_knockback", {
                center_x: sp.x,
                center_y: sp.y,
                center_z: sp.z,
                duration: stats.kbDur,
                knockback_duration: stats.kbDur,
                knockback_distance: stats.kbDist,
                knockback_height: 45,
                should_stun: 0,
            });
        }
    }
}

function findFarthestChargeChainTarget(
    sb: CDOTA_BaseNPC,
    originPos: Vector,
    excludeTarget: CDOTA_BaseNPC | undefined,
    radius: number,
    hitSet?: Record<number, true | undefined>,
): CDOTA_BaseNPC | undefined {
    const enemies = Oh.queryOverhaulEnemies(sb.GetTeamNumber(), originPos, radius, false);
    let best: CDOTA_BaseNPC | undefined;
    let bestDsq = -1;
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e === undefined || e.IsNull() || !e.IsAlive() || e === excludeTarget) continue;
        const eIdx = Oh.entIdxOf(e);
        if (hitSet !== undefined && eIdx >= 0 && hitSet[eIdx] === true) continue;
        const ep = e.GetAbsOrigin();
        const dx = ep.x - originPos.x;
        const dy = ep.y - originPos.y;
        const dsq = dx * dx + dy * dy;
        if (dsq > bestDsq) {
            bestDsq = dsq;
            best = e;
        }
    }
    return best;
}

function createChargeMarker(caster: CDOTA_BaseNPC, target: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined): ParticleID {
    const _r = Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "chain_search_radius");
    const tp = target.GetAbsOrigin();
    const mark = Oh.createSpellParticle(
        "particles/econ/items/spirit_breaker/spirit_breaker_iron_surge/spirit_breaker_purple_charge_target_mark_iron.vpcf",
        ParticleAttachment.CUSTOMORIGIN,
        pfxOwner(caster),
    );
    if (_r >= 0) {
        ParticleManager.SetParticleControlEnt(mark, 0, target, ParticleAttachment.OVERHEAD_FOLLOW, "", tp, true);
        ParticleManager.SetParticleControlEnt(mark, 1, target, ParticleAttachment.OVERHEAD_FOLLOW, "", tp, true);
    }
    return mark;
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_sb_charge_motion extends BaseModifierMotionHorizontal {
    private targetEnt: CDOTA_BaseNPC | undefined;
    private targetMarker?: ParticleID;
    private lastTargetPos = Vector(0, 0, 128);
    private chainIdx = 0;
    private baseSpeed = 350;
    private bonusPerChain = 25;
    private bashRad = 275;
    private stunDur = 1.6;
    private bashedInLeg: Record<number, true | undefined> = {};
    private hitChainTargets: Record<number, true | undefined> = {};
    private strideAccum = 0;
    private cancelKey = "";
    private lockedCooldown = false;
    private motionApplied = false;
    private clientSpeedFrame = -1;
    private clientBaseSpd = 350;
    private clientPerChain = 25;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "spirit_breaker_charge_of_darkness";
    }
    GetStatusEffectName(): string {
        return "particles/econ/items/spirit_breaker/spirit_breaker_iron_surge/status_effect_iron_surge.vpcf";
    }
    private readClientChargeBase(): number {
        return math.max(275, Oh.getOverhaulVal(this.GetAbility(), "sb_frenzied_whistle", "movement_speed"));
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BC.sbChargeFuncs ??= [
            ModifierFunction.OVERRIDE_ANIMATION,
            ModifierFunction.TRANSLATE_ACTIVITY_MODIFIERS,
            ModifierFunction.MOVESPEED_BONUS_CONSTANT,
            ModifierFunction.IGNORE_MOVESPEED_LIMIT,
            ModifierFunction.ON_ORDER,
        ]);
    }
    GetOverrideAnimation(): GameActivity {
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull() && p.GetUnitName() === "npc_dota_hero_spirit_breaker") {
            return GameActivity.DOTA_SPIRIT_BREAKER_CHARGE_POSE;
        }
        return GameActivity.DOTA_RUN;
    }
    GetActivityTranslationModifiers(): string {
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull() && p.GetUnitName() === "npc_dota_hero_spirit_breaker") {
            return "charge";
        }
        return "";
    }
    GetModifierMoveSpeedBonus_Constant(): number {
        if (Tw.IS_SRV) {
            return this.baseSpeed + this.chainIdx * this.bonusPerChain;
        }
        const frame = GetFrameCount();
        if (this.clientSpeedFrame !== frame) {
            this.clientSpeedFrame = frame;
            const ab = this.GetAbility();
            const p = this.GetParent();
            const shardBonus =
                p !== undefined && !p.IsNull() && p.HasModifier("modifier_item_aghanims_shard")
                    ? Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "speed_bonus")
                    : 0;
            this.clientBaseSpd = this.readClientChargeBase() + shardBonus;
            this.clientPerChain = Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "bonus_ms_per_chain");
        }
        return this.clientBaseSpd + this.GetStackCount() * this.clientPerChain;
    }
    GetModifierIgnoreMovespeedLimit(): 0 | 1 {
        return 1;
    }
    OnOrder(params: ModifierUnitEvent): void {
        if (!Tw.IS_SRV || params === undefined) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || params.unit !== p) return;
        const ot = params.order_type;
        if (ot === UnitOrder.STOP || ot === UnitOrder.HOLD_POSITION) {
            this.Destroy();
        }
    }
    private markTarget(target: CDOTA_BaseNPC): void {
        this.lastTargetPos = target.GetAbsOrigin();
        if (this.targetMarker === undefined) {
            this.targetMarker = createChargeMarker(this.GetParent(), target, this.GetAbility());
            this.AddParticle(this.targetMarker, true, false, -1, false, false);
        } else {
            ParticleManager.SetParticleControlEnt(
                this.targetMarker, 0, target, ParticleAttachment.OVERHEAD_FOLLOW, "", this.lastTargetPos, true,
            );
            ParticleManager.SetParticleControlEnt(
                this.targetMarker, 1, target, ParticleAttachment.OVERHEAD_FOLLOW, "", this.lastTargetPos, true,
            );
        }
    }
    OnCreated(params: { tgt_idx?: number; spd?: number; chain_ms?: number; rad?: number; stun?: number }): void {
        if (!Tw.IS_SRV) return;
        this.targetEnt =
            params.tgt_idx !== undefined
                ? (EntIndexToHScript(params.tgt_idx as EntityIndex) as CDOTA_BaseNPC | undefined)
                : undefined;
        this.baseSpeed = math.max(275, params.spd ?? 350);
        this.bonusPerChain = params.chain_ms ?? 25;
        this.bashRad = params.rad ?? 275;
        this.stunDur = params.stun ?? 1.6;
        this.chainIdx = 0;
        this.strideAccum = 65;
        this.SetStackCount(0);
        this.bashedInLeg = {};
        this.hitChainTargets = {};
        if (this.targetEnt !== undefined && !this.targetEnt.IsNull()) {
            const tIdx = Oh.entIdxOf(this.targetEnt);
            if (tIdx >= 0) this.hitChainTargets[tIdx] = true;
        }
        this.lockedCooldown = false;
        this.motionApplied = false;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || !this.ApplyHorizontalMotionController()) {
            this.Destroy();
            return;
        }
        this.motionApplied = true;
        if (this.targetEnt !== undefined && !this.targetEnt.IsNull()) this.markTarget(this.targetEnt);
        const ab = this.GetAbility();
        if (ab !== undefined && !ab.IsNull()) {
            ab.EndCooldown();
            ab.SetActivated(false);
            this.lockedCooldown = true;
        }
        const _ms = Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "movement_speed");
        if (_ms >= 0) {
            const fx = Oh.createSpellParticle(
                "particles/econ/items/spirit_breaker/spirit_breaker_iron_surge/spirit_breaker_purple_charge_wave_iron.vpcf",
                ParticleAttachment.CUSTOMORIGIN,
                pfxOwner(p),
            );
            ParticleManager.SetParticleControlEnt(fx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", p.GetAbsOrigin(), true);
            this.AddParticle(fx, false, false, -1, false, false);
        }
        this.cancelKey = `sb_charge_${Oh.entIdxOf(p)}`;
        Oh.registerMotionCancelHook(this.cancelKey, () => {
            if (!this.IsNull()) this.Destroy();
        });
    }
    OnRefresh(params: { tgt_idx?: number; spd?: number; chain_ms?: number; rad?: number; stun?: number }): void {
        if (!Tw.IS_SRV) return;
        this.targetEnt =
            params.tgt_idx !== undefined
                ? (EntIndexToHScript(params.tgt_idx as EntityIndex) as CDOTA_BaseNPC | undefined)
                : this.targetEnt;
        if (params.spd !== undefined) this.baseSpeed = math.max(275, params.spd);
        if (params.chain_ms !== undefined) this.bonusPerChain = params.chain_ms;
        if (params.rad !== undefined) this.bashRad = params.rad;
        if (params.stun !== undefined) this.stunDur = params.stun;
        this.chainIdx = 0;
        this.strideAccum = 65;
        this.SetStackCount(0);
        this.bashedInLeg = {};
        this.hitChainTargets = {};
        if (this.targetEnt !== undefined && !this.targetEnt.IsNull()) {
            const tIdx = Oh.entIdxOf(this.targetEnt);
            if (tIdx >= 0) this.hitChainTargets[tIdx] = true;
            this.markTarget(this.targetEnt);
        }
    }
    UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
        if (
            !Tw.IS_SRV ||
            me.IsNull() ||
            !me.IsAlive() ||
            me.IsStunned() ||
            me.IsHexed() ||
            me.IsRooted() ||
            me.IsOutOfGame() ||
            !Oh.isActiveCombatOrFreePractice(me)
        ) {
            this.Destroy();
            return;
        }
        const ab = this.GetAbility();
        if (this.targetEnt !== undefined && !this.targetEnt.IsNull() && !Oh.isUnitDefeatedOrDead(this.targetEnt)) {
            this.lastTargetPos = this.targetEnt.GetAbsOrigin();
        } else {
            const graceR = Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "target_death_grace_radius");
            const nearList = Oh.queryOverhaulEnemies(me.GetTeamNumber(), this.lastTargetPos, graceR, false);
            const near = Oh.pickClosestEnemy(nearList, this.lastTargetPos.x, this.lastTargetPos.y);
            if (near !== undefined) {
                this.targetEnt = near;
                const nIdx = Oh.entIdxOf(near);
                if (nIdx >= 0) this.hitChainTargets[nIdx] = true;
                this.markTarget(near);
            } else {
                if (this.tryStartNextWhistleChain(me, ab)) {
                    return;
                }
                this.Destroy();
                return;
            }
        }

        const cur = me.GetAbsOrigin();
        const dx = this.lastTargetPos.x - cur.x;
        const dy = this.lastTargetPos.y - cur.y;
        const dist = math.sqrt(dx * dx + dy * dy);
        const effSpeed = math.max(300, me.GetMoveSpeedModifier(me.GetBaseMoveSpeed(), false));
        const step = effSpeed * dt;

        // Stride-throttled spatial path bash query (~every 65u instead of every 30 Hz tick).
        this.strideAccum += step;
        if (this.strideAccum >= 65) {
            this.strideAccum = 0;
            const pathEnemies = Oh.queryOverhaulEnemies(me.GetTeamNumber(), cur, this.bashRad, false);
            for (let i = 0; i < pathEnemies.length; i++) {
                if (this.IsNull() || me.IsNull() || !me.IsAlive()) return;
                const e = pathEnemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e === this.targetEnt) continue;
                const eIdx = Oh.entIdxOf(e);
                if (eIdx >= 0 && this.bashedInLeg[eIdx] !== true) {
                    this.bashedInLeg[eIdx] = true;
                    applySpiritBreakerBashToTarget(me, e, ab);
                    if (this.IsNull() || me.IsNull() || !me.IsAlive()) return;
                }
            }
        }

        if (dist <= step + 80) {
            if (this.targetEnt !== undefined && !this.targetEnt.IsNull() && !Oh.isUnitDefeatedOrDead(this.targetEnt)) {
                const tIdx = Oh.entIdxOf(this.targetEnt);
                if (tIdx >= 0) this.hitChainTargets[tIdx] = true;
                applySpiritBreakerBashToTarget(me, this.targetEnt, ab, this.stunDur);
                if (this.IsNull() || me.IsNull() || !me.IsAlive()) return;
                if (this.targetEnt !== undefined && !this.targetEnt.IsNull()) {
                    Tw.getItemEventHub()?.emitCombatSound("Hero_Spirit_Breaker.Charge.Impact", this.targetEnt, 0.15, 2);
                }
            }
            if (this.tryStartNextWhistleChain(me, ab)) {
                return;
            }
            if (!this.IsNull()) {
                this.Destroy();
            }
            return;
        }

        me.SetForwardVector(Vector(dx / dist, dy / dist, 0));
        const nextPos = GetGroundPosition(Vector(cur.x + (dx / dist) * step, cur.y + (dy / dist) * step, cur.z), me);
        me.SetAbsOrigin(nextPos);
    }
    private tryStartNextWhistleChain(me: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined): boolean {
        if (ab === undefined || ab.IsNull()) return false;
        const shardExtra = me.HasModifier("modifier_item_aghanims_shard")
            ? math.max(0, math.floor(Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "extra_targets")))
            : 0;
        const maxExtra = Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "max_extra_charges") + shardExtra;
        if (this.chainIdx >= maxExtra || me.IsSilenced() || me.IsStunned() || me.IsRooted()) return false;

        const mc = readAbilityManaCost(ab, math.max(0, ab.GetLevel() - 1)) * Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "mana_cost_mult");
        if (me.GetMana() < mc) return false;

        const searchR = Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "chain_search_radius");
        const nextTarget = findFarthestChargeChainTarget(me, me.GetAbsOrigin(), this.targetEnt, searchR, this.hitChainTargets);
        if (nextTarget === undefined) return false;

        if (mc > 0) me.SpendMana(mc, ab);
        this.chainIdx += 1;
        this.SetStackCount(this.chainIdx);
        this.targetEnt = nextTarget;
        const nIdx = Oh.entIdxOf(nextTarget);
        if (nIdx >= 0) this.hitChainTargets[nIdx] = true;
        this.markTarget(nextTarget);
        this.bashedInLeg = {};
        this.strideAccum = 65;
        this.SetDuration(8.0, true);
        const _hopMs = Oh.getOverhaulVal(ab, "sb_frenzied_whistle", "bonus_ms_per_chain");
        if (_hopMs >= 0) {
            Oh.burstFx({
                path: "particles/econ/events/fall_2022/blink/blink_dagger_crack_spawner_crack_bright_fall2022.vpcf",
                pos: me.GetAbsOrigin(),
                owner: me,
            });
        }
        Tw.getItemEventHub()?.emitCombatSound("Hero_Spirit_Breaker.ChargeOfDarkness", me, 0.15, 2);
        return true;
    }
    OnHorizontalMotionInterrupted(): void {
        this.Destroy();
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        if (this.cancelKey !== "") Oh.registerMotionCancelHook(this.cancelKey, undefined);
        if (this.lockedCooldown) {
            this.lockedCooldown = false;
            const ab = this.GetAbility();
            if (ab !== undefined && !ab.IsNull()) {
                ab.SetActivated(true);
                const effCd = ab.GetEffectiveCooldown(math.max(0, ab.GetLevel() - 1));
                if (effCd > 0) ab.StartCooldown(effCd);
            }
        }
        const p = this.GetParent();
        if (this.motionApplied && p !== undefined && !p.IsNull()) {
            this.motionApplied = false;
            p.RemoveHorizontalMotionController(this);
            Tw.getItemEventHub()?.displaceUnitAirSafe(p, GetGroundPosition(p.GetAbsOrigin(), p));
        }
    }
}

@registerAbility()
export class ot_spirit_breaker_charge_of_darkness extends BaseAbility {
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        const target = this.GetCursorTarget();
        if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || Oh.isUnitDefeatedOrDead(target)) {
            return;
        }
        if (target.TriggerSpellAbsorb(this)) return;

        const hasShard = caster.HasModifier("modifier_item_aghanims_shard");
        const shardSpd = hasShard ? Oh.getOverhaulVal(this, "sb_frenzied_whistle", "speed_bonus") : 0;
        const shardChains = hasShard ? Oh.getOverhaulVal(this, "sb_frenzied_whistle", "extra_targets") : 0;
        const spd = Oh.getOverhaulVal(this, "sb_frenzied_whistle", "movement_speed") + shardSpd;
        const chainMs = Oh.getOverhaulVal(this, "sb_frenzied_whistle", "bonus_ms_per_chain");
        const bashRad = Oh.getOverhaulVal(this, "sb_frenzied_whistle", "bash_radius");
        const stunDur = Oh.getOverhaulVal(this, "sb_frenzied_whistle", "stun_duration");

        Tw.getItemEventHub()?.emitCombatSound("Hero_Spirit_Breaker.ChargeOfDarkness", caster);
        Oh.burstFx({
            path: "particles/econ/events/fall_2022/blink/blink_dagger_crack_spawner_crack_bright_fall2022.vpcf",
            pos: Oh.resolveTangibleAllyAnchor(caster).GetAbsOrigin(),
            owner: caster,
        });

        if (Oh.isSyntheticOrProxyCast(caster)) {
            const maxExtra = Oh.getOverhaulVal(this, "sb_frenzied_whistle", "max_extra_charges") + shardChains;
            const searchR = Oh.getOverhaulVal(this, "sb_frenzied_whistle", "chain_search_radius");
            const hopMc =
                readAbilityManaCost(this, math.max(0, this.GetLevel() - 1)) *
                Oh.getOverhaulVal(this, "sb_frenzied_whistle", "mana_cost_mult");
            const manaActor = Oh.unwrapProxyOnly(caster);
            const hitSet: Record<number, true | undefined> = {};

            const startPos = caster.GetAbsOrigin();
            const initTp = target.GetAbsOrigin();
            const d0 = math.sqrt((initTp.x - startPos.x) * (initTp.x - startPos.x) + (initTp.y - startPos.y) * (initTp.y - startPos.y));
            const spd0 = math.max(300, caster.GetMoveSpeedModifier(caster.GetBaseMoveSpeed(), false) + spd);
            const delay0 = math.max(0.15, math.min(0.85, d0 / spd0));
            Tw.destroyTimedParticle(createChargeMarker(caster, target, this), delay0);

            let curTarget: CDOTA_BaseNPC | undefined = target;
            let lastFromPos = initTp;
            let hop = 0;

            Oh.scheduleOverhaulTimer(delay0, () => {
                if (caster.IsNull() || !Oh.isActiveCombatOrFreePractice(caster)) return undefined;
                if (curTarget !== undefined && !curTarget.IsNull() && !Oh.isUnitDefeatedOrDead(curTarget)) {
                    lastFromPos = curTarget.GetAbsOrigin();
                    const tIdx = Oh.entIdxOf(curTarget);
                    if (tIdx >= 0) hitSet[tIdx] = true;
                    applySpiritBreakerBashToTarget(caster, curTarget, this, stunDur, spd + hop * chainMs);
                    Tw.getItemEventHub()?.emitCombatSound("Hero_Spirit_Breaker.Charge.Impact", curTarget, 0.15, 2);
                }
                if (hop >= maxExtra || caster.IsSilenced() || caster.IsStunned() || caster.IsRooted()) {
                    return undefined;
                }
                if (hopMc > 0 && manaActor.GetMana() < hopMc) {
                    return undefined;
                }
                const nextT = findFarthestChargeChainTarget(caster, lastFromPos, curTarget, searchR, hitSet);
                if (nextT === undefined) {
                    return undefined;
                }
                if (hopMc > 0) manaActor.SpendMana(hopMc, this);
                const np = nextT.GetAbsOrigin();
                const dist = math.sqrt((np.x - lastFromPos.x) * (np.x - lastFromPos.x) + (np.y - lastFromPos.y) * (np.y - lastFromPos.y));
                hop += 1;
                curTarget = nextT;
                const legSpd = math.max(300, caster.GetMoveSpeedModifier(caster.GetBaseMoveSpeed(), false) + spd + hop * chainMs);
                Tw.getItemEventHub()?.emitCombatSound("Hero_Spirit_Breaker.ChargeOfDarkness", caster, 0.15, 2);
                const delay = math.max(0.15, math.min(0.85, dist / legSpd));
                Tw.destroyTimedParticle(createChargeMarker(caster, nextT, this), delay);
                return delay;
            });
            return;
        }

        caster.AddNewModifier(caster, this, "modifier_ot_overhaul_sb_charge_motion", {
            duration: 10.0,
            tgt_idx: target.entindex(),
            spd,
            chain_ms: chainMs,
            rad: bashRad,
            stun: stunDur,
        });
    }
}

// ============================================================================
// 19.2 MARS — Legion Standard (`ot_mars_bulwark`, KEEP_FIX + Scepter)
// ============================================================================

function computeMarsBulwarkReductionPct(
    mars: CDOTA_BaseNPC,
    ab: CDOTABaseAbility | undefined,
    attacker: CDOTA_BaseNPC,
): number {
    const pp = mars.GetAbsOrigin();
    const ap = attacker.GetAbsOrigin();
    const dx = ap.x - pp.x;
    const dy = ap.y - pp.y;
    const d = math.sqrt(dx * dx + dy * dy);
    if (d < 1) return 0;
    const fwd = mars.GetForwardVector();
    const frontDot = (dx * fwd.x + dy * fwd.y) / d;

    const frontHalfRad = ((Oh.getOverhaulVal(ab, "mars_legion_standard", "forward_angle") * 0.5) * math.pi) / 180.0;
    const sideHalfRad = ((Oh.getOverhaulVal(ab, "mars_legion_standard", "side_angle") * 0.5) * math.pi) / 180.0;
    if (frontDot >= math.cos(frontHalfRad)) {
        return Oh.getOverhaulVal(ab, "mars_legion_standard", "physical_damage_reduction");
    }
    if (frontDot >= math.cos(sideHalfRad)) {
        return Oh.getOverhaulVal(ab, "mars_legion_standard", "physical_damage_reduction_side");
    }
    return 0;
}

function syncMarsBulwarkEntryCache(entry: MarsBulwarkRedirectEntry): void {
    const ab = entry.ab;
    const hasAb = ab !== undefined && !ab.IsNull() && ab.GetLevel() > 0;
    entry.abLv = hasAb ? ab.GetLevel() : 0;
    const rawChance = hasAb ? Oh.getOverhaulVal(ab, "mars_legion_standard", "redirect_chance") : 70;
    entry.chance = rawChance > 0 ? rawChance : hasAb ? 0 : 70;
    const rawRange = hasAb ? Oh.getOverhaulVal(ab, "mars_legion_standard", "redirect_range") : 900;
    const redirRange = rawRange > 0 ? rawRange : 900;
    entry.redirRangeSq = redirRange * redirRange;
    const frontHalfRad = ((Oh.getOverhaulVal(ab, "mars_legion_standard", "forward_angle") * 0.5) * math.pi) / 180.0;
    const sideHalfRad = ((Oh.getOverhaulVal(ab, "mars_legion_standard", "side_angle") * 0.5) * math.pi) / 180.0;
    entry.frontCos = math.cos(frontHalfRad);
    entry.sideCos = math.cos(sideHalfRad);
    entry.frontRedPct = Oh.getOverhaulVal(ab, "mars_legion_standard", "physical_damage_reduction");
    entry.sideRedPct = Oh.getOverhaulVal(ab, "mars_legion_standard", "physical_damage_reduction_side");
}

function computeMarsBulwarkReductionPctFromEntry(
    mars: CDOTA_BaseNPC,
    entry: MarsBulwarkRedirectEntry,
    attacker: CDOTA_BaseNPC,
): number {
    const pp = mars.GetAbsOrigin();
    const ap = attacker.GetAbsOrigin();
    const dx = ap.x - pp.x;
    const dy = ap.y - pp.y;
    const d = math.sqrt(dx * dx + dy * dy);
    if (d < 1) return 0;
    const fwd = mars.GetForwardVector();
    const frontDot = (dx * fwd.x + dy * fwd.y) / d;
    if (frontDot >= entry.frontCos) return entry.frontRedPct;
    if (frontDot >= entry.sideCos) return entry.sideRedPct;
    return 0;
}

function handleMarsBulwarkRedirectFilter(
    ev: DamageFilterEvent,
    attacker: CDOTA_BaseNPC | undefined,
    victim: CDOTA_BaseNPC,
    inflictor: CDOTABaseAbility | undefined,
    _damageFlags: number,
): boolean {
    if (BC.activeBulwarkEntries.length === 0 || BC.inBulwarkRedirect) return true;
    if (
        inflictor !== undefined ||
        ev.damagetype_const !== DamageTypes.PHYSICAL ||
        ev.damage <= 0 ||
        attacker === undefined ||
        attacker.IsNull() ||
        !attacker.IsRangedAttacker() ||
        victim.IsNull() ||
        !victim.IsAlive() ||
        attacker.GetTeamNumber() === victim.GetTeamNumber()
    ) {
        return true;
    }

    const vTeam = victim.GetTeamNumber();
    const vp = victim.GetAbsOrigin();
    let chosenMars: CDOTA_BaseNPC | undefined;
    let chosenEntry: MarsBulwarkRedirectEntry | undefined;

    for (let i = BC.activeBulwarkEntries.length - 1; i >= 0; i--) {
        const entry = BC.activeBulwarkEntries[i];
        if (entry.mod.IsNull() || entry.parent.IsNull() || !entry.parent.IsAlive()) {
            BC.activeBulwarkEntries.splice(i, 1);
            continue;
        }
        const mars = Oh.resolveTangibleAllyAnchor(entry.parent);
        if (
            mars.IsNull() ||
            !mars.IsAlive() ||
            mars === victim ||
            mars.GetTeamNumber() !== vTeam ||
            mars.IsInvulnerable() ||
            mars.IsOutOfGame() ||
            mars.IsStunned() ||
            mars.IsHexed()
        ) {
            continue;
        }
        const curLv = entry.ab !== undefined && !entry.ab.IsNull() ? entry.ab.GetLevel() : 0;
        if (curLv !== entry.abLv) {
            syncMarsBulwarkEntryCache(entry);
        }
        if (entry.chance <= 0) continue;
        const mp = mars.GetAbsOrigin();
        const dx = vp.x - mp.x;
        const dy = vp.y - mp.y;
        if (dx * dx + dy * dy > entry.redirRangeSq) continue;
        if (RandomFloat(0, 100) <= entry.chance) {
            chosenMars = mars;
            chosenEntry = entry;
            break;
        }
    }

    if (BC.activeBulwarkEntries.length === 0) {
        Oh.setOverhaulDamageHookActive("mars_bulwark_redirect", false);
    }
    if (chosenMars === undefined || chosenEntry === undefined) return true;

    const chosenAb = chosenEntry.ab;
    const vArmor = victim.GetPhysicalArmorValue(false);
    const vArmMult = math.max(0.05, 1.0 - (0.06 * vArmor) / (1.0 + 0.06 * math.abs(vArmor)));
    const preArmor = ev.damage / vArmMult;
    const redPct = chosenMars.PassivesDisabled() ? 0 : computeMarsBulwarkReductionPctFromEntry(chosenMars, chosenEntry, attacker);
    const redirDmg = preArmor * math.max(0, 1.0 - redPct * 0.01);
    const _ch = Oh.getOverhaulVal(chosenAb, "mars_legion_standard", "redirect_chance");
    if (_ch >= 0) {
        Oh.burstFx({
            path: "particles/units/heroes/hero_mars/mars_shield_of_mars.vpcf",
            ent: chosenMars,
            cp1Pos: attacker.GetAbsOrigin(),
            owner: chosenMars,
        });
    }
    Tw.getItemEventHub()?.emitCombatSound("Hero_Mars.Shield.BlockSmall", chosenMars, 0.12, 3);

    ev.damage = 0;
    BC.inBulwarkRedirect = true;
    pcall(BC_FFI.dealRedirectDamage, attacker, chosenMars, chosenAb, redirDmg);
    BC.inBulwarkRedirect = false;
    return false;
}

if (Tw.IS_SRV) {
    Oh.registerOverhaulHook({
        id: "mars_bulwark_redirect",
        onDamageFilter: handleMarsBulwarkRedirectFilter,
    });
    Oh.setOverhaulDamageHookActive("mars_bulwark_redirect", BC.activeBulwarkEntries.length > 0);
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_mars_bulwark_passive extends BaseModifier {
    private lastBlockFxAt = -99;

    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BC.bulwarkPassiveFuncs ??= [ModifierFunction.INCOMING_PHYSICAL_DAMAGE_PERCENTAGE]);
    }
    GetModifierIncomingPhysicalDamage_Percentage(event: ModifierAttackEvent): number {
        if (!Tw.IS_SRV || event === undefined || event.attacker === undefined || event.attacker.IsNull()) return 0;
        if (event.damage_category !== DamageCategory.ATTACK) return 0;
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (p === undefined || p.IsNull() || ab === undefined || ab.IsNull() || p.PassivesDisabled()) return 0;
        const red = computeMarsBulwarkReductionPct(p, ab, event.attacker);
        if (red > 0) {
            const now = GameRules.GetGameTime();
            if (now - this.lastBlockFxAt >= 0.25) {
                this.lastBlockFxAt = now;
                const _f = Oh.getOverhaulVal(ab, "mars_legion_standard", "forward_angle");
                if (_f >= 0) {
                    Oh.burstFx({
                        path: "particles/units/heroes/hero_mars/mars_shield_of_mars.vpcf",
                        ent: p,
                        cp1Pos: event.attacker.GetAbsOrigin(),
                        owner: p,
                    });
                }
                Tw.getItemEventHub()?.emitCombatSound("Hero_Mars.Shield.BlockSmall", p, 0.15, 3);
            }
        }
        return -red;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_mars_legion_phalanx extends BaseModifier {
    private soldierProps: CBaseEntity[] = [];
    private soldierResetIdleAt: number[] = [];
    private formation = 0;
    private shouldDisarm = false;
    private hasScepter = false;
    private desiredSoldierCount = 4;
    private nextAttackAt = 0;
    private strikeInterval = 1.2;
    private reach = 275;
    private bonusDamage = 75;
    private knockbackDist = 325;
    private knockbackDuration = 0.3;
    private slow = 30;
    private slowDuration = 1.0;
    private lastX = 1e9;
    private lastY = 1e9;
    private lastFwdX = 0;
    private lastFwdY = 0;
    private lastForm = -1;
    private curInterval = -1;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "mars_bulwark";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return this.shouldDisarm
            ? (BC.bulwarkDisarmStates ??= { [ModifierState.DISARMED]: true })
            : (BC.bulwarkEmptyStates ??= {});
    }
    private setThinkRate(rate: number): void {
        if (this.curInterval !== rate) {
            this.curInterval = rate;
            this.StartIntervalThink(rate);
        }
    }
    private syncVals(p: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        const scepter = p.HasScepter();
        this.hasScepter = scepter;
        this.shouldDisarm = Oh.getOverhaulVal(ab, "mars_legion_standard", "remove_self_disarm") === 0;
        const baseCnt = math.max(1, math.floor(Oh.getOverhaulVal(ab, "mars_legion_standard", "soldier_count")));
        const extraCnt = scepter
            ? math.max(0, math.floor(Oh.getOverhaulVal(ab, "mars_legion_standard", "spirit_count")))
            : 0;
        this.desiredSoldierCount = baseCnt + extraCnt;

        const baseInt = Oh.getOverhaulVal(ab, "mars_legion_standard", "soldier_atk_interval");
        const scepRed = scepter ? Oh.getOverhaulVal(ab, "mars_legion_standard", "scepter_cd_reduction") : 0;
        this.strikeInterval = math.max(0.4, baseInt - scepRed);
        this.reach = Oh.getOverhaulVal(ab, "mars_legion_standard", "soldier_reach");
        this.bonusDamage = Oh.getOverhaulVal(ab, "mars_legion_standard", "soldier_flat_bonus_dmg");
        const baseKb = Oh.getOverhaulVal(ab, "mars_legion_standard", "knockback_dist");
        const scepKbAdd = scepter ? Oh.getOverhaulVal(ab, "mars_legion_standard", "bonus_knockback_dist") : 0;
        this.knockbackDist = baseKb + scepKbAdd;
        this.knockbackDuration = Oh.getOverhaulVal(ab, "mars_legion_standard", "knockback_dur");
        const baseSlow = Oh.getOverhaulVal(ab, "mars_legion_standard", "slow_pct");
        const scepSlow = scepter ? Oh.getOverhaulVal(ab, "mars_legion_standard", "move_slow_pct") : 0;
        this.slow = baseSlow + scepSlow;
        this.slowDuration = Oh.getOverhaulVal(ab, "mars_legion_standard", "slow_duration");
    }
    private reconcileSoldierProps(org: Vector): void {
        while (this.soldierProps.length > this.desiredSoldierCount) {
            const prop = this.soldierProps.pop();
            this.soldierResetIdleAt.pop();
            if (prop !== undefined && !prop.IsNull()) Oh.safeRemoveOverhaulUnit(prop);
            this.lastForm = -1;
        }
        while (this.soldierProps.length < this.desiredSoldierCount) {
            const prop = Oh.spawnVisualProp(
                "aghsfort_mars_bulwark_soldier",
                "models/heroes/mars/mars_soldier.vmdl",
                org,
                1,
                "soldier_shield_idle",
            );
            if (prop === undefined) break;
            this.soldierProps.push(prop);
            this.soldierResetIdleAt.push(0);
            this.lastForm = -1;
        }
    }
    OnCreated(params: { form?: number }): void {
        if (!Tw.IS_SRV) return;
        this.formation = (params.form ?? 0) % 3;
        this.SetStackCount(this.formation + 1);
        this.curInterval = -1;
        this.lastX = 1e9;
        this.lastY = 1e9;
        this.lastForm = -1;
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (p === undefined || p.IsNull() || ab === undefined || ab.IsNull()) {
            this.Destroy();
            return;
        }

        // Only register global ranged-redirect DamageFilter for multi-unit enemy teams (drop solo Commander overhead).
        if (p.GetTeamNumber() === DotaTeam.BADGUYS) {
            const entry: MarsBulwarkRedirectEntry = {
                mod: this,
                parent: p,
                ab,
                abLv: -1,
                chance: 0,
                redirRangeSq: 0,
                frontCos: 0,
                sideCos: 0,
                frontRedPct: 0,
                sideRedPct: 0,
            };
            syncMarsBulwarkEntryCache(entry);
            BC.activeBulwarkEntries.push(entry);
            Oh.setOverhaulDamageHookActive("mars_bulwark_redirect", true);
        }

        this.syncVals(p, ab);
        const anchor = Oh.resolveTangibleAllyAnchor(p);
        const org = anchor.GetAbsOrigin();
        const _solCnt = Oh.getOverhaulVal(ab, "mars_legion_standard", "soldier_count");
        if (_solCnt >= 0) {
            const shieldFx = Oh.createSpellParticle(
                "particles/econ/items/mars/mars_fall20_arena_champion/mars_fall20_arena_champion_shield_mouth.vpcf",
                ParticleAttachment.CUSTOMORIGIN,
                pfxOwner(p),
            );
            ParticleManager.SetParticleControlEnt(shieldFx, 0, anchor, ParticleAttachment.ABSORIGIN_FOLLOW, "", org, true);
            this.AddParticle(shieldFx, false, false, -1, false, false);
        }

        this.reconcileSoldierProps(org);
        this.updateSoldierPositions(false);
        this.setThinkRate(Oh.isActiveCombatOrFreePractice(p) ? 0.1 : 0.5);
    }
    OnRefresh(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (p === undefined || p.IsNull() || ab === undefined || ab.IsNull()) return;
        this.syncVals(p, ab);
        this.reconcileSoldierProps(Oh.resolveTangibleAllyAnchor(p).GetAbsOrigin());
        for (let i = 0; i < BC.activeBulwarkEntries.length; i++) {
            if (BC.activeBulwarkEntries[i].mod === this) {
                syncMarsBulwarkEntryCache(BC.activeBulwarkEntries[i]);
                break;
            }
        }
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (p === undefined || p.IsNull() || !p.IsAlive() || ab === undefined || ab.IsNull()) {
            this.Destroy();
            return;
        }
        if (p.HasScepter() !== this.hasScepter) {
            this.syncVals(p, ab);
            this.reconcileSoldierProps(Oh.resolveTangibleAllyAnchor(p).GetAbsOrigin());
        }

        const now = GameRules.GetGameTime();
        for (let i = 0; i < this.soldierProps.length; i++) {
            const resetAt = this.soldierResetIdleAt[i] ?? 0;
            if (resetAt > 0 && now >= resetAt) {
                this.soldierResetIdleAt[i] = 0;
                const prop = this.soldierProps[i];
                if (prop !== undefined && !prop.IsNull()) {
                    pcall(BC_FFI.resetPropSeq, prop, "soldier_shield_idle");
                }
            }
        }
        const inCombat = Oh.isActiveCombatOrFreePractice(p);
        this.setThinkRate(inCombat ? 0.1 : 0.5);
        const doStrike = inCombat && now >= this.nextAttackAt;
        if (doStrike) this.nextAttackAt = now + this.strikeInterval;
        this.updateSoldierPositions(doStrike);
    }
    private autoAdaptFormationIfAi(p: CDOTA_BaseNPC, org: Vector, fwd: Vector, enemies: readonly CDOTA_BaseNPC[]): void {
        const soa = (globalThis as unknown as {
            __otUnitStateSoA?: { flags?: Record<number, number>; manualOrderHoldUntil?: Record<number, number> };
        }).__otUnitStateSoA;
        const pIdx = Oh.entIdxOf(p);
        const isCommander =
            p.IsRealHero() &&
            p.GetTeamNumber() === DotaTeam.GOODGUYS &&
            pIdx >= 0 &&
            ((soa?.flags?.[pIdx] ?? 0) & Tw.TwUnitFlag.IS_COMMANDER) !== 0;
        if (isCommander) {
            const manualMode = Oh.getOverhaulRuntimeHost()?.isManualControl() === true;
            const manualHold = (soa?.manualOrderHoldUntil?.[pIdx] ?? 0) > GameRules.GetGameTime();
            const inActiveCombat = Tw.getItemEventHub()?.isUnitInActiveCombat(p) === true;
            if (manualMode || manualHold || !inActiveCombat) return;
        }
        if (enemies.length === 0) return;

        let frontCnt = 0;
        let rearCnt = 0;
        let leftCnt = 0;
        let rightCnt = 0;
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive()) continue;
            const ep = e.GetAbsOrigin();
            const dx = ep.x - org.x;
            const dy = ep.y - org.y;
            const d = math.sqrt(dx * dx + dy * dy);
            if (d < 1) {
                frontCnt += 1;
                continue;
            }
            const dot = (dx * fwd.x + dy * fwd.y) / d;
            const cross = dx * fwd.y - dy * fwd.x;
            if (dot >= 0.34) frontCnt += 1;
            else if (dot <= -0.5) rearCnt += 1;
            else if (cross >= 0) rightCnt += 1;
            else leftCnt += 1;
        }
        const sectors = (frontCnt > 0 ? 1 : 0) + (rearCnt > 0 ? 1 : 0) + (leftCnt > 0 ? 1 : 0) + (rightCnt > 0 ? 1 : 0);
        let nextForm = this.formation;
        if (sectors >= 3 || (frontCnt >= 1 && rearCnt >= 1 && enemies.length >= 3)) {
            nextForm = 1;
        } else if (rearCnt >= 1 && rearCnt > frontCnt) {
            nextForm = 2;
        } else if (frontCnt >= 1) {
            nextForm = 0;
        }
        if (nextForm !== this.formation) {
            this.formation = nextForm;
            this.SetStackCount(this.formation + 1);
            this.lastForm = -1;
        }
    }
    private computeSlotOffsetAndDir(
        idx: number,
        total: number,
        fwdX: number,
        fwdY: number,
    ): { ox: number; oy: number; sx: number; sy: number } {
        const rx = fwdY;
        const ry = -fwdX;
        const cnt = math.max(1, total);
        if (this.formation === 0) {
            const lat = (idx - (cnt - 1) * 0.5) * 105;
            return { ox: fwdX * 70 + rx * lat, oy: fwdY * 70 + ry * lat, sx: fwdX, sy: fwdY };
        }
        if (this.formation === 1) {
            const ang = (2.0 * math.pi * idx) / cnt;
            const ca = math.cos(ang);
            const sa = math.sin(ang);
            const dx = fwdX * ca - fwdY * sa;
            const dy = fwdX * sa + fwdY * ca;
            return { ox: dx * 145, oy: dy * 145, sx: dx, sy: dy };
        }
        const side = idx % 2 === 0 ? 1 : -1;
        const rank = math.floor(idx / 2) + 1;
        const bx = -fwdX * (75 * rank) + rx * (side * 95 * rank);
        const by = -fwdY * (75 * rank) + ry * (side * 95 * rank);
        const len = math.sqrt(bx * bx + by * by);
        return { ox: bx, oy: by, sx: len > 1 ? bx / len : -fwdX, sy: len > 1 ? by / len : -fwdY };
    }
    private updateSoldierPositions(strikeNow: boolean): void {
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (p === undefined || p.IsNull() || !p.IsAlive() || ab === undefined || ab.IsNull()) {
            this.Destroy();
            return;
        }
        const anchor = Oh.resolveTangibleAllyAnchor(p);
        const org = anchor.GetAbsOrigin();
        const fwd = anchor.GetForwardVector();
        const movedOrTurned =
            math.abs(org.x - this.lastX) > 2 ||
            math.abs(org.y - this.lastY) > 2 ||
            math.abs(fwd.x - this.lastFwdX) > 0.02 ||
            math.abs(fwd.y - this.lastFwdY) > 0.02 ||
            this.lastForm !== this.formation;

        if (!strikeNow && !movedOrTurned) return;

        const reach = this.reach;
        const volEnemies = strikeNow ? Oh.queryOverhaulEnemies(p.GetTeamNumber(), org, 480, false, true) : undefined;
        if (volEnemies !== undefined) {
            this.autoAdaptFormationIfAi(p, org, fwd, volEnemies);
        }

        const needReposition = movedOrTurned || this.lastForm !== this.formation;
        if (needReposition) {
            this.lastX = org.x;
            this.lastY = org.y;
            this.lastFwdX = fwd.x;
            this.lastFwdY = fwd.y;
            this.lastForm = this.formation;
        }

        const hitThisVolley: Record<number, true | undefined> | undefined = volEnemies && volEnemies.length > 0 ? {} : undefined;
        const probeRad = reach * 0.65;
        const now = hitThisVolley ? GameRules.GetGameTime() : 0;
        const total = this.soldierProps.length;

        for (let i = 0; i < total; i++) {
            const prop = this.soldierProps[i];
            const g = this.computeSlotOffsetAndDir(i, total, fwd.x, fwd.y);
            const spos = GetGroundPosition(Vector(org.x + g.ox, org.y + g.oy, org.z), anchor);
            if (needReposition && prop !== undefined && !prop.IsNull()) {
                prop.SetAbsOrigin(spos);
                prop.SetForwardVector(Vector(g.sx, g.sy, 0));
            }

            if (volEnemies && hitThisVolley) {
                const probeX = spos.x + g.sx * (reach * 0.5);
                const probeY = spos.y + g.sy * (reach * 0.5);
                let struckAny = false;

                for (let k = 0; k < volEnemies.length; k++) {
                    const e = volEnemies[k];
                    if (e === undefined || e.IsNull() || !e.IsAlive()) continue;
                    const eIdx = Oh.entIdxOf(e);
                    if (eIdx >= 0 && hitThisVolley[eIdx] === true) continue;
                    const ep = e.GetAbsOrigin();
                    const dx = ep.x - probeX;
                    const dy = ep.y - probeY;
                    const effR = probeRad + e.GetPaddedCollisionRadius();
                    if (dx * dx + dy * dy > effR * effR) continue;

                    if (eIdx >= 0) hitThisVolley[eIdx] = true;
                    struckAny = true;

                    const strikeDmg = anchor.GetAverageTrueAttackDamage(e) + this.bonusDamage;
                    Oh.dealOverhaulSpellDamage(p, e, ab, strikeDmg, DamageTypes.PHYSICAL, DamageFlag.NO_SPELL_AMPLIFICATION);
                    if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                        if (this.knockbackDist > 0 && !Oh.isDisplacementImmuneUnit(e)) {
                            e.AddNewModifier(p, ab, "modifier_knockback", {
                                center_x: spos.x,
                                center_y: spos.y,
                                center_z: spos.z,
                                duration: this.knockbackDuration,
                                knockback_duration: this.knockbackDuration,
                                knockback_distance: this.knockbackDist,
                                knockback_height: 20,
                                should_stun: 0,
                            });
                        }
                        Oh.applyGenericMsSlow(e, p, ab, this.slow, this.slowDuration);
                    }
                }

                if (struckAny) {
                    if (prop !== undefined && !prop.IsNull()) {
                        pcall(BC_FFI.resetPropSeq, prop, "mars_soldier_attack");
                        this.soldierResetIdleAt[i] = now + 0.5;
                    }
                    const tipPos = Vector(spos.x + g.sx * reach, spos.y + g.sy * reach, spos.z + 48);
                    const _sr = Oh.getOverhaulVal(ab, "mars_legion_standard", "soldier_reach");
                    if (_sr >= 0) {
                        Oh.burstFx({
                            path: "particles/econ/items/mars/mars_crimson_witness_2021/mars_crimson_witness_fall20_immortal_shield_bash_ground_projected.vpcf",
                            pos: spos,
                            owner: p,
                        });
                    }
                    const _kb = Oh.getOverhaulVal(ab, "mars_legion_standard", "knockback_dist");
                    if (_kb >= 0) {
                        Oh.burstFx({
                            path: "particles/econ/items/mars/mars_ti9_immortal/mars_ti9_immortal_spear_end.vpcf",
                            pos: spos,
                            cp1Pos: tipPos,
                            extraPosCps: [2, 3],
                            owner: p,
                        });
                    }
                    Tw.getItemEventHub()?.emitCombatSound("Hero_Mars.Phalanx.Attack", anchor, 0.25, 2);
                }
            }
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        for (let i = BC.activeBulwarkEntries.length - 1; i >= 0; i--) {
            if (BC.activeBulwarkEntries[i].mod === this) {
                BC.activeBulwarkEntries.splice(i, 1);
            }
        }
        if (BC.activeBulwarkEntries.length === 0) {
            Oh.setOverhaulDamageHookActive("mars_bulwark_redirect", false);
        }
        for (let i = 0; i < this.soldierProps.length; i++) {
            const prop = this.soldierProps[i];
            if (prop !== undefined && !prop.IsNull()) {
                Oh.safeRemoveOverhaulUnit(prop);
            }
        }
        this.soldierProps.length = 0;
        this.soldierResetIdleAt.length = 0;
    }
}

@registerAbility()
export class ot_mars_bulwark extends BaseAbility {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_overhaul_mars_bulwark_passive";
    }
    OnToggle(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull()) return;
        const _hasScepter = caster.HasScepter();
        if (this.GetToggleState()) {
            const cIdx = Oh.entIdxOf(caster);
            const nextForm = ((BC.marsFormationIdxByEnt[cIdx] ?? -1) + 1) % 3;
            BC.marsFormationIdxByEnt[cIdx] = nextForm;
            caster.RemoveModifierByName("modifier_ot_overhaul_mars_legion_phalanx");
            caster.AddNewModifier(caster, this, "modifier_ot_overhaul_mars_legion_phalanx", {
                form: nextForm,
                scepter: _hasScepter ? 1 : 0,
            });
            Tw.getItemEventHub()?.emitCombatSound("Hero_Mars.Shield.Block", caster, 0.2, 1);
        } else {
            caster.RemoveModifierByName("modifier_ot_overhaul_mars_legion_phalanx");
            Tw.getItemEventHub()?.emitCombatSound("Hero_Mars.Shield.BlockSmall", caster, 0.2, 1);
        }
    }
}

// ============================================================================
// 20.1 MARCI — Porter's Gauntlets (`ot_marci_grapple` + `ot_marci_grapple_throw`, KEEP_FIX)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_marci_held_enemy extends BaseModifierMotionHorizontal {
    private ox = 0;
    private oy = 0;
    private liftH = 180;
    private motionApplied = false;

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
        return "marci_grapple";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (BC.heldEnemyStates ??= {
            [ModifierState.STUNNED]: true,
            [ModifierState.NO_UNIT_COLLISION]: true,
        });
    }
    DeclareFunctions(): ModifierFunction[] {
        return (BC.heldEnemyFuncs ??= [ModifierFunction.OVERRIDE_ANIMATION]);
    }
    GetOverrideAnimation(): GameActivity {
        return GameActivity.DOTA_FLAIL;
    }
    OnCreated(params?: { ox?: number; oy?: number; h?: number }): void {
        if (!Tw.IS_SRV) return;
        this.ox = params?.ox ?? 0;
        this.oy = params?.oy ?? 0;
        this.liftH = params?.h ?? 180;
        this.motionApplied = false;
        if (!this.ApplyHorizontalMotionController()) {
            this.Destroy();
            return;
        }
        this.motionApplied = true;
    }
    UpdateHorizontalMotion(me: CDOTA_BaseNPC, _dt: number): void {
        if (!Tw.IS_SRV || me.IsNull() || !me.IsAlive() || Oh.isUnitDefeatedOrDead(me)) {
            this.Destroy();
            return;
        }
        const marci = this.GetCaster();
        if (
            marci === undefined ||
            marci.IsNull() ||
            !marci.IsAlive() ||
            marci.IsStunned() ||
            marci.IsHexed() ||
            !Oh.isActiveCombatOrFreePractice(marci)
        ) {
            const ctrl =
                marci !== undefined && !marci.IsNull()
                    ? (marci.FindModifierByName("modifier_ot_overhaul_marci_hold_controller") as
                          | modifier_ot_overhaul_marci_hold_controller
                          | undefined)
                    : undefined;
            if (ctrl !== undefined && !ctrl.IsNull()) {
                ctrl.markInterruptedByCcOrDeath();
            }
            this.Destroy();
            return;
        }
        if (!marci.HasModifier("modifier_ot_overhaul_marci_hold_controller")) {
            this.Destroy();
            return;
        }
        const mp = marci.GetAbsOrigin();
        me.SetAbsOrigin(Vector(mp.x + this.ox, mp.y + this.oy, mp.z + this.liftH));
    }
    OnHorizontalMotionInterrupted(): void {
        this.Destroy();
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (this.motionApplied && p !== undefined && !p.IsNull()) {
            this.motionApplied = false;
            p.RemoveHorizontalMotionController(this);
            if (p.IsAlive() && !p.HasModifier("modifier_knockback")) {
                const ground = GetGroundPosition(p.GetAbsOrigin(), p);
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) hub.displaceUnitAirSafe(p, ground);
                else FindClearSpaceForUnit(p, ground, true);
            }
        }
    }
}

function swapMarciGrappleSubAbility(marci: CDOTA_BaseNPC, toThrow: boolean): void {
    if (!Tw.IS_SRV || marci.IsNull()) return;
    const gAb = marci.FindAbilityByName("ot_marci_grapple");
    let tAb = marci.FindAbilityByName("ot_marci_grapple_throw");
    if (toThrow && (tAb === undefined || tAb.IsNull())) {
        tAb = marci.AddAbility("ot_marci_grapple_throw");
    }
    if (gAb === undefined || gAb.IsNull() || tAb === undefined || tAb.IsNull()) return;
    if (tAb.GetLevel() < math.max(1, gAb.GetLevel())) {
        tAb.SetLevel(math.max(1, gAb.GetLevel()));
    }
    if (toThrow) {
        if (gAb.IsHidden() && !tAb.IsHidden()) return;
        marci.SwapAbilities("ot_marci_grapple", "ot_marci_grapple_throw", false, true);
        tAb.SetHidden(false);
        tAb.SetActivated(true);
        tAb.EndCooldown();
    } else {
        if (!gAb.IsHidden() && tAb.IsHidden()) return;
        marci.SwapAbilities("ot_marci_grapple_throw", "ot_marci_grapple", false, true);
        tAb.SetHidden(true);
        tAb.SetActivated(false);
    }
}

function dropHeldUnitsGently(held: readonly MarciHeldEntry[]): void {
    for (let i = 0; i < held.length; i++) {
        const u = held[i].unit;
        if (u !== undefined && !u.IsNull()) {
            u.RemoveModifierByName("modifier_ot_overhaul_marci_held_enemy");
            if (u.IsAlive()) {
                FindClearSpaceForUnit(u, GetGroundPosition(u.GetAbsOrigin(), u), true);
            }
        }
    }
}

function launchMarciThrowUnits(
    marci: CDOTA_BaseNPC,
    sourceAb: CDOTABaseAbility | undefined,
    held: readonly MarciHeldEntry[],
    dest: Vector,
): void {
    if (!Tw.IS_SRV || marci.IsNull() || held.length === 0) return;

    const gAb = marci.FindAbilityByName("ot_marci_grapple") ?? sourceAb;
    const destGround = GetGroundPosition(dest, marci);
    const airDur = math.max(0.25, Oh.posOr(Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "air_duration"), 0.5));
    const marciPos = marci.GetAbsOrigin();
    const liveHeld: CDOTA_BaseNPC[] = [];

    Oh.burstFx({
        path: "particles/econ/items/marci/boltheart_brawler/boltheart_brawler_table_spawn_arc.vpcf",
        pos: GetGroundPosition(marciPos, marci),
        cp1Pos: destGround,
        owner: marci,
    });

    for (let i = 0; i < held.length; i++) {
        const u = held[i].unit;
        if (u === undefined || u.IsNull()) continue;
        const startGround = GetGroundPosition(Vector(marciPos.x + held[i].ox, marciPos.y + held[i].oy, marciPos.z), u);
        if (!Oh.isUnitDefeatedOrDead(u)) {
            const ang = (2.0 * math.pi * i) / math.max(1, held.length);
            const scatter = held.length > 1 ? 45 : 0;
            const dropX = destGround.x + math.cos(ang) * scatter;
            const dropY = destGround.y + math.sin(ang) * scatter;
            const vx = dropX - startGround.x;
            const vy = dropY - startGround.y;
            const dist = math.sqrt(vx * vx + vy * vy);
            const cx = dist > 1 ? startGround.x - (vx / dist) * 50 : startGround.x - 50;
            const cy = dist > 1 ? startGround.y - (vy / dist) * 50 : startGround.y;

            u.RemoveModifierByName("modifier_ot_overhaul_marci_held_enemy");
            u.SetAbsOrigin(startGround);
            u.AddNewModifier(marci, gAb, "modifier_knockback", {
                center_x: cx,
                center_y: cy,
                center_z: destGround.z,
                duration: airDur,
                knockback_duration: airDur,
                knockback_distance: math.max(1, dist),
                knockback_height: 220,
                should_stun: 1,
            });
            liveHeld.push(u);
        } else {
            u.RemoveModifierByName("modifier_ot_overhaul_marci_held_enemy");
        }
    }
    if (liveHeld.length === 0) return;

    const landRad = Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "landing_radius");
    const baseImp = Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "impact_damage");
    const perUnit = Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "bonus_dmg_per_thrown_unit");
    const slowPct = Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "movement_slow_pct");
    const debuffDur = Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "debuff_duration");
    const totalDmg = baseImp + liveHeld.length * perUnit;

    Oh.scheduleOverhaulTimer(airDur, () => {
        if (marci.IsNull() || !Oh.isActiveCombatOrFreePractice(marci)) {
            for (let i = 0; i < liveHeld.length; i++) {
                const u = liveHeld[i];
                if (u !== undefined && !u.IsNull() && u.IsAlive()) {
                    FindClearSpaceForUnit(u, GetGroundPosition(u.GetAbsOrigin(), u), true);
                }
            }
            return undefined;
        }
        for (let i = 0; i < liveHeld.length; i++) {
            const u = liveHeld[i];
            if (u !== undefined && !u.IsNull() && u.IsAlive()) {
                Tw.getItemEventHub()?.displaceUnitAirSafe(u, GetGroundPosition(u.GetAbsOrigin(), u), destGround);
            }
        }
        const _lr = Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "landing_radius");
        if (_lr >= 0) {
            Oh.burstFx({
                path: "particles/econ/items/marci/boltheart_brawler/boltheart_brawler_dispose_land_aoe.vpcf",
                pos: destGround,
                radiusCp: 1,
                radius: landRad,
                owner: marci,
            });
        }
        const _imp = Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "impact_damage");
        if (_imp >= 0) {
            Oh.burstFx({
                path: "particles/econ/items/marci/marci_lotus_keeper/marci_lotus_back_ambient_flower_flash.vpcf",
                pos: destGround,
                owner: marci,
            });
        }
        Tw.getItemEventHub()?.emitCombatSound("Hero_Marci.Grapple.Impact", marci);

        const enemies = Oh.queryOverhaulEnemies(marci.GetTeamNumber(), destGround, landRad, true);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
            Oh.dealOverhaulSpellDamage(marci, e, gAb, totalDmg, DamageTypes.MAGICAL);
            if (!e.IsNull() && e.IsAlive()) {
                Oh.applyGenericMsSlow(e, marci, gAb, slowPct, debuffDur);
            }
        }
        return undefined;
    });
}

export function executeMarciThrowToPoint(marci: CDOTA_BaseNPC, sourceAb: CDOTABaseAbility | undefined, dest: Vector): void {
    if (!Tw.IS_SRV || marci.IsNull()) return;
    const mIdx = Oh.entIdxOf(marci);
    const held = BC.heldUnitsByMarci[mIdx];
    BC.heldUnitsByMarci[mIdx] = undefined;
    swapMarciGrappleSubAbility(marci, false);
    marci.RemoveModifierByName("modifier_ot_overhaul_marci_hold_controller");
    if (held === undefined || held.length === 0) return;
    if (!Oh.isActiveCombatOrFreePractice(marci) || !marci.IsAlive() || marci.IsStunned() || marci.IsHexed()) {
        dropHeldUnitsGently(held);
        return;
    }
    launchMarciThrowUnits(marci, sourceAb, held, dest);
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_marci_hold_controller extends BaseModifier {
    private cancelKey = "";
    private interruptedByCcOrDeath = false;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "marci_grapple";
    }
    public markInterruptedByCcOrDeath(): void {
        if (!Tw.IS_SRV) return;
        this.interruptedByCcOrDeath = true;
        if (!this.IsNull()) this.Destroy();
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.interruptedByCcOrDeath = false;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            this.cancelKey = `marci_hold_${Oh.entIdxOf(p)}`;
            Oh.registerMotionCancelHook(this.cancelKey, () => {
                this.interruptedByCcOrDeath = true;
                if (!this.IsNull()) this.Destroy();
            });
            Tw.getItemEventHub()?.subscribeTarget(p, "ON_DEATH", this, this.onHostDeath, true);
        }
        this.StartIntervalThink(0.15);
    }
    private onHostDeath(): void {
        if (!Tw.IS_SRV) return;
        this.interruptedByCcOrDeath = true;
        this.Destroy();
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || !p.IsAlive() || p.IsStunned() || p.IsHexed() || !Oh.isActiveCombatOrFreePractice(p)) {
            this.interruptedByCcOrDeath = true;
            this.Destroy();
            return;
        }
        const cIdx = Oh.entIdxOf(p);
        const held = BC.heldUnitsByMarci[cIdx];
        if (held === undefined || held.length === 0) {
            this.Destroy();
            return;
        }
        let write = 0;
        for (let i = 0; i < held.length; i++) {
            const entry = held[i];
            const u = entry.unit;
            if (u !== undefined && !u.IsNull() && !Oh.isUnitDefeatedOrDead(u) && u.HasModifier("modifier_ot_overhaul_marci_held_enemy")) {
                held[write] = entry;
                write += 1;
            }
        }
        held.length = write;
        if (write === 0) {
            this.Destroy();
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        if (this.cancelKey !== "") Oh.registerMotionCancelHook(this.cancelKey, undefined);
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return;
        Tw.getItemEventHub()?.unsubscribeMod(p, this);

        const cIdx = Oh.entIdxOf(p);
        const held = BC.heldUnitsByMarci[cIdx];
        BC.heldUnitsByMarci[cIdx] = undefined;
        swapMarciGrappleSubAbility(p, false);

        if (held === undefined || held.length === 0) return;

        // Stun, hex, death, or out-of-combat drops held enemies gently (0 free AoE throw damage).
        if (
            this.interruptedByCcOrDeath ||
            !p.IsAlive() ||
            p.IsStunned() ||
            p.IsHexed() ||
            !Oh.isActiveCombatOrFreePractice(p)
        ) {
            dropHeldUnitsGently(held);
            return;
        }

        const org = p.GetAbsOrigin();
        const throwBehind = Oh.posOr(Oh.getOverhaulVal(this.GetAbility(), "marci_porters_gauntlets", "throw_distance_behind"), 275);
        let fallbackDest = Vector(org.x - p.GetForwardVector().x * throwBehind, org.y - p.GetForwardVector().y * throwBehind, org.z);
        const near = Oh.queryOverhaulEnemies(p.GetTeamNumber(), org, 750, true);
        for (let i = 0; i < near.length; i++) {
            const e = near[i];
            if (e !== undefined && !e.IsNull() && e.IsAlive() && !e.HasModifier("modifier_ot_overhaul_marci_held_enemy")) {
                fallbackDest = e.GetAbsOrigin();
                break;
            }
        }
        launchMarciThrowUnits(p, this.GetAbility(), held, fallbackDest);
    }
}

@registerAbility()
export class ot_marci_grapple extends BaseAbility {
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        const primary = this.GetCursorTarget();
        if (caster === undefined || caster.IsNull() || primary === undefined || primary.IsNull()) return;
        if (primary.IsMagicImmune() || primary.TriggerSpellAbsorb(this)) return;

        const grabRad = Oh.getOverhaulVal(this, "marci_porters_gauntlets", "grab_radius");
        const holdDur = Oh.getOverhaulVal(this, "marci_porters_gauntlets", "max_hold_duration");
        const liftH = Oh.getOverhaulVal(this, "marci_porters_gauntlets", "air_height");
        const canBoss = Oh.getOverhaulVal(this, "marci_porters_gauntlets", "can_grab_bosses") >= 1;
        const canCaptains = Oh.getOverhaulVal(this, "marci_porters_gauntlets", "can_grab_captains") >= 1;
        const baseImp = Oh.getOverhaulVal(this, "marci_porters_gauntlets", "impact_damage");
        const slowPct = Oh.getOverhaulVal(this, "marci_porters_gauntlets", "movement_slow_pct");
        const debuffDur = Oh.getOverhaulVal(this, "marci_porters_gauntlets", "debuff_duration");

        const soaFlags = (globalThis as unknown as { __otUnitStateSoA?: { flags: Record<number, number> } }).__otUnitStateSoA?.flags;
        const candidates = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), primary.GetAbsOrigin(), grabRad, true);
        const grabbed: CDOTA_BaseNPC[] = [];
        let grabbedMainCommander = false;
        for (let i = 0; i < candidates.length && grabbed.length < 8; i++) {
            const e = candidates[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
            if (
                (!canBoss && Oh.isBossUnit(e)) ||
                (!canCaptains && Oh.isCaptainOrEliteUnit(e)) ||
                Oh.isDisplacementImmuneUnit(e)
            ) {
                Oh.dealOverhaulSpellDamage(caster, e, this, baseImp, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, this, slowPct, debuffDur);
                    Oh.burstFx({
                        path: "particles/econ/items/marci/marci_lotus_keeper/marci_lotus_back_ambient_flower_flash.vpcf",
                        pos: e.GetAbsOrigin(),
                        owner: caster,
                    });
                }
                continue;
            }
            const eIdx = Oh.entIdxOf(e);
            if (eIdx >= 0 && ((soaFlags?.[eIdx] ?? 0) & Tw.TwUnitFlag.IS_COMMANDER) !== 0) {
                grabbedMainCommander = true;
            }
            grabbed.push(e);
        }
        if (grabbed.length === 0) return;

        Tw.getItemEventHub()?.emitCombatSound("Hero_Marci.Grapple.Cast", caster);

        const heldEntries: MarciHeldEntry[] = [];
        for (let i = 0; i < grabbed.length; i++) {
            const ang = (2.0 * math.pi * i) / grabbed.length;
            const r = grabbed.length > 1 ? 38 : 0;
            heldEntries.push({
                unit: grabbed[i],
                ox: math.cos(ang) * r,
                oy: math.sin(ang) * r,
                h: liftH,
            });
        }

        if (Oh.isSyntheticOrProxyCast(caster) || grabbedMainCommander) {
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const org = anchor.GetAbsOrigin();
            const fwd = anchor.GetForwardVector();
            const behindDist = Oh.posOr(Oh.getOverhaulVal(this, "marci_porters_gauntlets", "throw_distance_behind"), 275);
            const behind = Vector(org.x - fwd.x * behindDist, org.y - fwd.y * behindDist, org.z);
            launchMarciThrowUnits(caster, this, heldEntries, behind);
            return;
        }

        const cIdx = Oh.entIdxOf(caster);
        BC.heldUnitsByMarci[cIdx] = heldEntries;
        const mp = caster.GetAbsOrigin();
        caster.AddNewModifier(caster, this, "modifier_ot_overhaul_marci_hold_controller", { duration: holdDur });
        for (let i = 0; i < heldEntries.length; i++) {
            const entry = heldEntries[i];
            entry.unit.AddNewModifier(caster, this, "modifier_ot_overhaul_marci_held_enemy", {
                duration: holdDur + 0.25,
                ox: entry.ox,
                oy: entry.oy,
                h: entry.h,
            });
            entry.unit.SetAbsOrigin(Vector(mp.x + entry.ox, mp.y + entry.oy, mp.z + entry.h));
        }
        swapMarciGrappleSubAbility(caster, true);
    }
}

@registerAbility()
export class ot_marci_grapple_throw extends BaseAbility {
    GetCastRange(_location: Vector, _target: CDOTA_BaseNPC | undefined): number {
        const gAb = this.GetCaster()?.FindAbilityByName("ot_marci_grapple") ?? this;
        return (
            Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "throw_distance_behind") +
            Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "bonus_throw_range")
        );
    }
    GetAOERadius(): number {
        const gAb = this.GetCaster()?.FindAbilityByName("ot_marci_grapple") ?? this;
        return Oh.getOverhaulVal(gAb, "marci_porters_gauntlets", "landing_radius");
    }
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull()) return;
        const org = caster.GetAbsOrigin();
        const cur = this.GetCursorPosition();
        const dx = cur.x - org.x;
        const dy = cur.y - org.y;
        const d = math.sqrt(dx * dx + dy * dy);
        const maxR = this.GetCastRange(cur, undefined) + caster.GetCastRangeBonus();
        const dest = d > maxR && d > 1 ? Vector(org.x + (dx / d) * maxR, org.y + (dy / d) * maxR, org.z) : cur;
        executeMarciThrowToPoint(caster, this, dest);
    }
}

// ============================================================================
// 20.2 MARCI — Spring Boots (`ot_marci_companion_run`, REDESIGN + Scepter/Shard)
// ============================================================================

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_marci_spring_haste extends BaseModifier {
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
        return "marci_companion_run";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (BC.marciHasteStates ??= {
            [ModifierState.NO_UNIT_COLLISION]: true,
            [ModifierState.UNSLOWABLE]: true,
        });
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_spring_boots_flurry extends BaseModifier {
    private hitBonusDmg = 30;
    private uppercutDmg = 80;
    private uppercutRad = 275;
    private uppercutAirDur = 0.4;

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
        return "marci_unleash";
    }
    private readFlurryVals(params?: { charges?: number }): void {
        const ab = this.GetAbility();
        this.hitBonusDmg = Oh.getOverhaulVal(ab, "marci_spring_boots", "bonus_damage_per_hit");
        this.uppercutDmg = Oh.getOverhaulVal(ab, "marci_spring_boots", "slam_damage");
        this.uppercutRad = Oh.getOverhaulVal(ab, "marci_spring_boots", "slam_radius");
        this.uppercutAirDur = Oh.getOverhaulVal(ab, "marci_spring_boots", "air_duration");
        const wantCharges = math.max(
            1,
            math.floor(params?.charges ?? Oh.getOverhaulVal(ab, "marci_spring_boots", "flurry_charges")),
        );
        this.SetStackCount(math.max(this.GetStackCount(), wantCharges));
    }
    OnCreated(params?: { charges?: number }): void {
        if (!Tw.IS_SRV) return;
        this.SetStackCount(0);
        this.readFlurryVals(params);
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        const _fDur = Oh.getOverhaulVal(this.GetAbility(), "marci_spring_boots", "buff_duration");
        if (p !== undefined && !p.IsNull() && _fDur >= 0) {
            const pos = p.GetAbsOrigin();
            const fx = Oh.createSpellParticle(
                "particles/econ/events/frostivus/frostivus_fireworks.vpcf",
                ParticleAttachment.CUSTOMORIGIN,
                pfxOwner(p),
            );
            ParticleManager.SetParticleControlEnt(fx, 0, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
            ParticleManager.SetParticleControl(fx, 2, pos);
            ParticleManager.SetParticleControl(fx, 3, pos);
            ParticleManager.SetParticleControl(fx, 4, pos);
            this.AddParticle(fx, false, false, -1, false, false);
            hub?.emitCombatSound("Hero_Marci.Unleash.Charged", p, 0.2, 1);
            hub?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
        }
    }
    OnRefresh(params?: { charges?: number }): void {
        if (!Tw.IS_SRV) return;
        this.readFlurryVals(params);
    }
    private onAttackLanded(params: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
        const p = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params.target;
        if (
            p === undefined ||
            p.IsNull() ||
            tgt.IsBuilding() ||
            tgt.IsOther() ||
            tgt.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        const tp = tgt.GetAbsOrigin();
        const _fc = Oh.getOverhaulVal(ab, "marci_spring_boots", "flurry_charges");
        if (this.hitBonusDmg > 0 && !tgt.IsMagicImmune()) {
            Oh.dealOverhaulSpellDamage(p, tgt, ab, this.hitBonusDmg, DamageTypes.MAGICAL);
        }
        if (this.IsNull() || p.IsNull() || !p.IsAlive()) return;
        const _fHit = Oh.getOverhaulVal(ab, "marci_spring_boots", "bonus_damage_per_hit");
        if (_fc >= 0 && _fHit >= 0 && !tgt.IsNull() && tgt.IsAlive()) {
            Oh.burstFx({
                path: "particles/econ/events/fall_2022/maelstrom/maelstrom_impact_flek_fall2022.vpcf",
                ent: tgt,
                owner: p,
            });
        }

        const next = this.GetStackCount() - 1;
        if (next <= 0) {
            // Final strike: Airborne Martial Uppercut (0.4s vertical toss + AoE combo burst).
            const hitPos = !tgt.IsNull() ? tgt.GetAbsOrigin() : tp;
            const _upD = Oh.getOverhaulVal(ab, "marci_spring_boots", "slam_damage");
            if (_upD >= 0) {
                Oh.burstFx({
                    path: "particles/econ/items/marci/marci_lotus_keeper/marci_lotus_back_ambient_flower_plume.vpcf",
                    pos: hitPos,
                    owner: p,
                });
            }
            Tw.getItemEventHub()?.emitCombatSound("Hero_Marci.Unleash.Pulse", !tgt.IsNull() ? tgt : p, 0.2, 2);

            const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), hitPos, this.uppercutRad, true);
            for (let i = 0; i < enemies.length; i++) {
                if (this.IsNull() || p.IsNull() || !p.IsAlive()) break;
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
                const liveAb = ab !== undefined && !ab.IsNull() ? ab : undefined;
                Oh.dealOverhaulSpellDamage(p, e, liveAb, this.uppercutDmg, DamageTypes.MAGICAL);
                if (!p.IsNull() && p.IsAlive() && !e.IsNull() && e.IsAlive()) {
                    const airDur = Tw.scaleEnemyDebuffDur(p, e, this.uppercutAirDur);
                    if (!Oh.isDisplacementImmuneUnit(e)) {
                        const ep = e.GetAbsOrigin();
                        e.AddNewModifier(p, liveAb, "modifier_knockback", {
                            center_x: ep.x,
                            center_y: ep.y,
                            center_z: ep.z,
                            duration: airDur,
                            knockback_duration: airDur,
                            knockback_distance: 40,
                            knockback_height: 220,
                            should_stun: 1,
                        });
                    } else {
                        e.AddNewModifier(p, liveAb, "modifier_stunned", { duration: airDur });
                    }
                }
            }
            if (!this.IsNull()) {
                this.Destroy();
            }
        } else if (!this.IsNull()) {
            this.SetStackCount(next);
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}

function executeMarciSpringSlam(
    caster: CDOTA_BaseNPC,
    ab: CDOTABaseAbility,
    pos: Vector,
    grantPostLandingBuffs: boolean,
): void {
    if (!Tw.IS_SRV || caster.IsNull()) return;
    const landRad = Oh.getOverhaulVal(ab, "marci_spring_boots", "landing_radius");
    const impDmg = Oh.getOverhaulVal(ab, "marci_spring_boots", "impact_damage");
    const stunDur = Oh.getOverhaulVal(ab, "marci_spring_boots", "stun_duration");

    Oh.burstFx({
        path: "particles/econ/items/marci/marci_lotus_keeper/marci_lotus_back_ambient_flower_plume.vpcf",
        pos,
        owner: caster,
    });
    Tw.getItemEventHub()?.emitCombatSound("Hero_Marci.Rebound.Impact", caster, 0.15, 2);

    const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, landRad, true);
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune()) continue;
        Oh.dealOverhaulSpellDamage(caster, e, ab, impDmg, DamageTypes.MAGICAL);
        if (!e.IsNull() && e.IsAlive() && stunDur > 0) {
            e.AddNewModifier(caster, ab, "modifier_stunned", {
                duration: Tw.scaleEnemyDebuffDur(caster, e, stunDur),
            });
        }
    }

    if (!grantPostLandingBuffs) return;
    const recipient = Oh.resolveTangibleAllyAnchor(caster);
    if (recipient.IsNull() || !recipient.IsAlive()) return;

    if (caster.HasScepter() || recipient.HasScepter()) {
        const scepHeal = Oh.getOverhaulVal(ab, "marci_spring_boots", "scepter_heal");
        const scepBar = Oh.getOverhaulVal(ab, "marci_spring_boots", "self_barrier");
        const scepBarDur = Oh.getOverhaulVal(ab, "marci_spring_boots", "barrier_duration");
        if (scepHeal > 0) {
            healFromSource(ab, recipient, scepHeal);
        }
        if (scepBar > 0) {
            Oh.applyOverhaulAllBarrier(recipient, caster, ab, scepBar, scepBarDur, scepBar * 2.0);
        }
    }
    if (caster.HasModifier("modifier_item_aghanims_shard") || recipient.HasModifier("modifier_item_aghanims_shard")) {
        const hasteDur = Oh.getOverhaulVal(ab, "marci_spring_boots", "speed_duration");
        if (hasteDur > 0) {
            recipient.AddNewModifier(caster, ab, "modifier_ot_overhaul_marci_spring_haste", { duration: hasteDur });
        }
    }

    const extSec = Oh.getOverhaulVal(ab, "marci_spring_boots", "active_unleash_ext_sec");
    const liveUnleash = recipient.FindModifierByName("modifier_marci_unleash");
    if (liveUnleash !== undefined && !liveUnleash.IsNull()) {
        liveUnleash.SetDuration(liveUnleash.GetRemainingTime() + extSec, true);
    }
    const charges = Oh.getOverhaulVal(ab, "marci_spring_boots", "flurry_charges");
    const fDur = Oh.getOverhaulVal(ab, "marci_spring_boots", "buff_duration");
    recipient.AddNewModifier(caster, ab, "modifier_ot_overhaul_spring_boots_flurry", {
        duration: fDur,
        charges,
    });
}

@registerModifier(MOD_FILE)
export class modifier_ot_overhaul_marci_spring_vault extends BaseModifierMotionBoth {
    private startX = 0;
    private startY = 0;
    private startZ = 128;
    private destX = 0;
    private destY = 0;
    private destZ = 128;
    private totalDur = 0.35;
    private elapsed = 0;
    private arcHeight = 260;
    private completed = false;
    private hMotionApplied = false;
    private vMotionApplied = false;
    private cancelKey = "";

    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    private applyFlightParams(p: CDOTA_BaseNPC, params?: { dx?: number; dy?: number; dur?: number; h?: number }): void {
        const org = p.GetAbsOrigin();
        this.startX = org.x;
        this.startY = org.y;
        this.startZ = org.z;
        this.destX = params?.dx ?? org.x;
        this.destY = params?.dy ?? org.y;
        this.destZ = GetGroundHeight(Vector(this.destX, this.destY, org.z + 128), p);
        this.totalDur = math.max(0.18, params?.dur ?? 0.35);
        this.elapsed = 0;
        this.arcHeight = math.max(120, params?.h ?? 260);
        this.completed = false;
    }
    OnCreated(params?: { dx?: number; dy?: number; dur?: number; h?: number }): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) {
            this.Destroy();
            return;
        }
        this.applyFlightParams(p, params);
        this.hMotionApplied = false;
        this.vMotionApplied = false;

        this.hMotionApplied = this.ApplyHorizontalMotionController();
        if (this.hMotionApplied) {
            this.vMotionApplied = this.ApplyVerticalMotionController();
        }
        if (!this.hMotionApplied || !this.vMotionApplied) {
            this.Destroy();
            return;
        }
        this.cancelKey = `marci_vault_${Oh.entIdxOf(p)}`;
        Oh.registerMotionCancelHook(this.cancelKey, () => {
            if (!this.IsNull()) this.Destroy();
        });
    }
    OnRefresh(params?: { dx?: number; dy?: number; dur?: number; h?: number }): void {
        if (!Tw.IS_SRV || params === undefined) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) {
            this.Destroy();
            return;
        }
        this.applyFlightParams(p, params);
    }
    UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
        if (
            !Tw.IS_SRV ||
            me.IsNull() ||
            !me.IsAlive() ||
            me.IsStunned() ||
            me.IsHexed() ||
            me.IsRooted() ||
            me.IsOutOfGame()
        ) {
            this.Destroy();
            return;
        }
        this.elapsed += dt;
        const t = math.min(1.0, this.elapsed / this.totalDur);
        const nx = this.startX + (this.destX - this.startX) * t;
        const ny = this.startY + (this.destY - this.startY) * t;
        const curZ = me.GetAbsOrigin().z;
        me.SetAbsOrigin(Vector(nx, ny, curZ));
        if (t >= 1.0) {
            this.completed = true;
            this.Destroy();
        }
    }
    UpdateVerticalMotion(me: CDOTA_BaseNPC, _dt: number): void {
        if (!Tw.IS_SRV || me.IsNull()) return;
        const t = math.min(1.0, this.elapsed / this.totalDur);
        const baseZ = this.startZ + (this.destZ - this.startZ) * t;
        const z = baseZ + 4.0 * this.arcHeight * t * (1.0 - t);
        const cur = me.GetAbsOrigin();
        me.SetAbsOrigin(Vector(cur.x, cur.y, z));
    }
    OnHorizontalMotionInterrupted(): void {
        this.Destroy();
    }
    OnVerticalMotionInterrupted(): void {
        this.Destroy();
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        if (this.cancelKey !== "") Oh.registerMotionCancelHook(this.cancelKey, undefined);
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (p !== undefined && !p.IsNull()) {
            const hadMotion = this.hMotionApplied || this.vMotionApplied;
            if (this.hMotionApplied) {
                this.hMotionApplied = false;
                p.RemoveHorizontalMotionController(this);
            }
            if (this.vMotionApplied) {
                this.vMotionApplied = false;
                p.RemoveVerticalMotionController(this);
            }
            const ground = GetGroundPosition(p.GetAbsOrigin(), p);
            if (hadMotion) {
                Tw.getItemEventHub()?.displaceUnitAirSafe(p, ground);
            }
            if (this.completed && ab !== undefined && !ab.IsNull() && p.IsAlive() && Oh.isActiveCombatOrFreePractice(p)) {
                executeMarciSpringSlam(p, ab, ground, true);
            }
        }
    }
}

@registerAbility()
export class ot_marci_companion_run extends BaseAbility {
    GetAOERadius(): number {
        return Oh.getOverhaulVal(this, "marci_spring_boots", "landing_radius");
    }
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull()) return;

        const startPos = caster.GetAbsOrigin();
        const maxDist = math.max(300, Oh.getOverhaulVal(this, "marci_spring_boots", "leap_range") + caster.GetCastRangeBonus());
        const vaultSpd = math.max(900, Oh.getOverhaulVal(this, "marci_spring_boots", "speed"));
        const vaultH = Oh.getOverhaulVal(this, "marci_spring_boots", "air_height");
        const hasShard = caster.HasModifier("modifier_item_aghanims_shard");
        const _hasScepter = caster.HasScepter();

        Oh.burstFx({
            path: "particles/econ/events/fall_2022/teleport/teleport_end_upstuff_fall2022.vpcf",
            pos: startPos,
            owner: caster,
        });
        Tw.getItemEventHub()?.emitCombatSound("Hero_Marci.Rebound.Cast", caster);

        const rawTarget = this.GetCursorTarget();
        let destPos = this.GetCursorPosition();

        if (rawTarget !== undefined && !rawTarget.IsNull() && rawTarget.GetTeamNumber() !== caster.GetTeamNumber()) {
            if (rawTarget.TriggerSpellAbsorb(this)) return;
            const tp = rawTarget.GetAbsOrigin();
            const kickDmg = Oh.getOverhaulVal(this, "marci_spring_boots", "bonus_jump_damage") * (hasShard ? 2.0 : 1.0);
            const kickStun = Oh.getOverhaulVal(this, "marci_spring_boots", "ministun_duration");
            if (!rawTarget.IsMagicImmune()) {
                Oh.dealOverhaulSpellDamage(caster, rawTarget, this, kickDmg, DamageTypes.MAGICAL);
                if (!rawTarget.IsNull() && rawTarget.IsAlive() && kickStun > 0) {
                    rawTarget.AddNewModifier(caster, this, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(caster, rawTarget, kickStun),
                    });
                }
            }
            // Vault through/past kicked target toward nearest secondary enemy cluster within maxDist.
            const near = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), tp, maxDist * 0.75, true);
            const cluster = Oh.pickClosestEnemy(near, tp.x, tp.y, rawTarget);
            if (cluster !== undefined) {
                destPos = cluster.GetAbsOrigin();
            } else {
                const kx = tp.x - startPos.x;
                const ky = tp.y - startPos.y;
                const kd = math.sqrt(kx * kx + ky * ky);
                const ux = kd > 1 ? kx / kd : caster.GetForwardVector().x;
                const uy = kd > 1 ? ky / kd : caster.GetForwardVector().y;
                destPos = Vector(tp.x + ux * 320, tp.y + uy * 320, tp.z);
            }
        }

        // Clamp landing destination to maxDist and nearest traversable ground point.
        const dx = destPos.x - startPos.x;
        const dy = destPos.y - startPos.y;
        const d = math.sqrt(dx * dx + dy * dy);
        const ux = d > 1 ? dx / d : caster.GetForwardVector().x;
        const uy = d > 1 ? dy / d : caster.GetForwardVector().y;
        const clampD = math.min(maxDist, math.max(120, d));
        let landPos = GetGroundPosition(Vector(startPos.x + ux * clampD, startPos.y + uy * clampD, startPos.z), caster);
        if (!GridNav.IsTraversable(landPos)) {
            let lo = 120;
            let hi = clampD;
            let bestPt = GetGroundPosition(startPos, caster);
            for (let step = 0; step < 6; step++) {
                const mid = (lo + hi) * 0.5;
                const pt = GetGroundPosition(Vector(startPos.x + ux * mid, startPos.y + uy * mid, startPos.z), caster);
                if (GridNav.IsTraversable(pt)) {
                    bestPt = pt;
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            landPos = bestPt;
        }

        if (hasShard) {
            // Aghanim's Shard: trigger landing impact at BOTH launch and landing points.
            executeMarciSpringSlam(caster, this, GetGroundPosition(startPos, caster), false);
        }

        const ldx = landPos.x - startPos.x;
        const ldy = landPos.y - startPos.y;
        const flightDist = math.sqrt(ldx * ldx + ldy * ldy);
        const flightDur = math.max(0.22, math.min(0.65, flightDist / vaultSpd));

        if (Oh.isSyntheticOrProxyCast(caster)) {
            Oh.scheduleOverhaulTimer(flightDur, () => {
                if (!caster.IsNull() && Oh.isActiveCombatOrFreePractice(caster)) {
                    executeMarciSpringSlam(caster, this, landPos, _hasScepter || true);
                }
                return undefined;
            });
            return;
        }

        caster.SetForwardVector(Vector(ux, uy, 0));
        caster.AddNewModifier(caster, this, "modifier_ot_overhaul_marci_spring_vault", {
            duration: flightDur + 0.15,
            dx: landPos.x,
            dy: landPos.y,
            dur: flightDur,
            h: vaultH,
        });
    }
}
