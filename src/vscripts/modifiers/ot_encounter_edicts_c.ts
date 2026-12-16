import { UnitAmountModifier } from "../shared/amount_modifier";
/**
 * `@both` Hardened Curated Spatial Arena Edict Modifiers — Part C (`GLACIAL_DRIFT`, `GRAVITY_SINGULARITY`).
 *
 * ZERO top-level imports of server-only modules; all server runtime bridges come from
 * `ot_encounter_edicts_a.ts` strictly under `IsServer()`. Zero `try/finally`, zero `CDOTA_BaseNPC`
 * monkey-patches, zero raw `UTIL_Remove`.
 */

import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import * as Soa from "../core/unit_state_soa";
import { EDICT_PARAMS_GEN } from "../data/edict_params_generated";
import { OtHiddenModifier, destroyAndClearParticle, lazyConst } from "./ot_client_modifiers";
import * as Eda from "./ot_encounter_edicts_a";
import { createChargedPerimeter, createCrystalWarning } from "../shared/ground_telegraph";

const MOD_FILE = "modifiers/ot_encounter_edicts_c.lua";

const EDC = {
    glacialParams: EDICT_PARAMS_GEN.GLACIAL_DRIFT,
    incomingDmgFuncs: lazyConst<ModifierFunction[]>(() => [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]),
    gravityShearFuncs: lazyConst<ModifierFunction[]>(() => [
        ModifierFunction.PHYSICAL_ARMOR_BONUS,
        ModifierFunction.MAGICAL_RESISTANCE_BONUS,
    ]),
    phaseStates: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.NO_UNIT_COLLISION]: true,
    })),
    petrifiedStates: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.STUNNED]: true,
        [ModifierState.FROZEN]: true,
    })),
    emptyStates: {} as Partial<Record<ModifierState, boolean>>,
    clampKnockbackDist(origin: Vector, dirX: number, dirY: number, maxDist: number, unit: CDOTA_BaseNPC): number {
        let safeDist = 0;
        const step = 35;
        for (let d = step; d <= maxDist; d += step) {
            const px = origin.x + dirX * d;
            const py = origin.y + dirY * d;
            if (!Eda.isInsideActiveArenaBounds(px, py, 100)) break;
            const pGz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(px, py, origin.z + 256), unit) : origin.z;
            if (math.abs(pGz - origin.z) >= 96) break;
            const pt = Vector(px, py, pGz);
            if (GridNav !== undefined && (!GridNav.IsTraversable(pt) || GridNav.IsBlocked(pt))) break;
            safeDist = d;
        }
        return safeDist;
    },
    isGlacialPointBlocked(x: number, y: number, refZ: number, unit: CDOTA_BaseNPC): boolean {
        if (!Eda.isInsideActiveArenaBounds(x, y, 96)) return true;
        const gz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(x, y, refZ + 256), unit) : refZ;
        if (math.abs(gz - refZ) >= 96) return true;
        if (GridNav !== undefined) {
            const pt = Vector(x, y, gz);
            if (!GridNav.IsTraversable(pt) || GridNav.IsBlocked(pt)) return true;
        }
        return false;
    },
    probeCos8: [1.0, 0.7071, 0.0, -0.7071, -1.0, -0.7071, 0.0, 0.7071] as readonly number[],
    probeSin8: [0.0, 0.7071, 1.0, 0.7071, 0.0, -0.7071, -1.0, -0.7071] as readonly number[],
    probeWallNormal(cur: Vector, fallbackVx: number, fallbackVy: number, unit: CDOTA_BaseNPC): [number, number] {
        let bx = 0;
        let by = 0;
        const probeR = 44;
        for (let k = 0; k < 8; k++) {
            const cx = EDC.probeCos8[k];
            const sy = EDC.probeSin8[k];
            if (EDC.isGlacialPointBlocked(cur.x + cx * probeR, cur.y + sy * probeR, cur.z, unit)) {
                bx += cx;
                by += sy;
            }
        }
        const bLen = math.sqrt(bx * bx + by * by);
        if (bLen > 1e-3) {
            return [-bx / bLen, -by / bLen];
        }
        const vLen = math.sqrt(fallbackVx * fallbackVx + fallbackVy * fallbackVy);
        if (vLen > 1e-3) {
            return [-fallbackVx / vLen, -fallbackVy / vLen];
        }
        return [1, 0];
    },
    clampIcePathSegment(
        origin: Vector,
        dirX: number,
        dirY: number,
        desiredLen: number,
        refUnit: CDOTA_BaseNPC,
    ): [Vector, Vector, number] {
        let sx = origin.x + dirX * 70;
        let sy = origin.y + dirY * 70;
        if (!Eda.isInsideActiveArenaBounds(sx, sy, 100)) {
            sx = origin.x;
            sy = origin.y;
        }
        const sGz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(sx, sy, origin.z + 256), refUnit) : origin.z;
        const startPos = Vector(sx, sy, sGz);
        let safeLen = 0;
        let ex = sx;
        let ey = sy;
        let ez = sGz;
        const step = 45;
        for (let d = step; d <= desiredLen; d += step) {
            const px = sx + dirX * d;
            const py = sy + dirY * d;
            if (!Eda.isInsideActiveArenaBounds(px, py, 100)) break;
            const pGz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(px, py, sGz + 256), refUnit) : sGz;
            if (math.abs(pGz - sGz) >= 128) break;
            safeLen = d;
            ex = px;
            ey = py;
            ez = pGz;
        }
        return [startPos, Vector(ex, ey, ez), safeLen];
    },
};

interface GlacialIceLane {
    startX: number;
    startY: number;
    startZ: number;
    endX: number;
    endY: number;
    endZ: number;
    dirX: number;
    dirY: number;
    length: number;
    halfWidth: number;
    activeAt: number;
    expiresAt: number;
    activated: boolean;
    tellPfx?: ParticleID;
    pathPfx?: ParticleID;
}

// =============================================================================
// B01: GLACIAL_DRIFT (极寒滑场 — AL3 Angular Ski Carving + Ground Ice Path + High-Speed Shatter)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_glacial_shattered extends BaseModifier {
    private shatterPfx?: ParticleID;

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
        return "ancient_apparition_ice_vortex";
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.shatterPfx = ParticleManager.CreateParticle(
            "particles/items3_fx/star_emblem_brokenshield.vpcf",
            ParticleAttachment.OVERHEAD_FOLLOW,
            this.GetParent(),
        );
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.shatterPfx = destroyAndClearParticle(this.shatterPfx);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_glacial_ice_path_frozen extends BaseModifier {
    private freezePfx?: ParticleID;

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
        return "jakiro_ice_path";
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_frost.vpcf";
    }
    StatusEffectPriority(): number {
        return 14;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return EDC.petrifiedStates();
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.freezePfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_crystalmaiden/maiden_frostbite_buff.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            this.GetParent(),
        );
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.freezePfx = destroyAndClearParticle(this.freezePfx);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_glacial_skate extends BaseModifier {
    public glideSpeed = 0;
    private vx = 0;
    private vy = 0;
    private lastPosX = 0;
    private lastPosY = 0;
    private hasLastPos = false;
    private wallBounceIcdUntil = -10;
    private skatePfx?: ParticleID;
    private chillSprayPfx?: ParticleID;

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
        return "ancient_apparition_ice_vortex";
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_frost.vpcf";
    }
    StatusEffectPriority(): number {
        return 8;
    }
    private syncSkiVfx(curSpd: number): void {
        const thresh = EDC.glacialParams.evasionSpeedThresh;
        if (this.skatePfx !== undefined) {
            ParticleManager.SetParticleControl(this.skatePfx, 5, Vector(curSpd / 380, 0, 0));
        }
        if (this.chillSprayPfx !== undefined) {
            const spray = curSpd >= thresh ? 1.8 : curSpd >= 120 ? 0.6 : 0;
            ParticleManager.SetParticleControl(this.chillSprayPfx, 5, Vector(spray, 0, 0));
        }
    }
    private triggerHeadOnWallSlam(parent: CDOTA_BaseNPC, cur: Vector, now: number): void {
        if (now < this.wallBounceIcdUntil) return;
        const gp = EDC.glacialParams;
        this.wallBounceIcdUntil = now + gp.wallBounceIcdSec;
        const caster = this.GetCaster();
        const att = caster !== undefined && !caster.IsNull() ? caster : parent;
        const dmg = gp.wallBounceBaseDmg + parent.GetMaxHealth() * (gp.wallBounceMaxHpPct * 0.01);
        Eda.applyEdictDamageWithFlags(
            att,
            parent,
            dmg,
            DamageTypes.PHYSICAL,
            (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
            undefined,
            "edict_glacial_drift",
        );
        if (!parent.IsNull() && parent.IsAlive() && !parent.IsMagicImmune()) {
            const stunSec = gp.wallBounceStunSec;
            if (stunSec > 0) {
                parent.AddNewModifier(att, undefined, "modifier_stunned", { duration: stunSec });
            }
        }
        if (Eda.canSpawnEdictFx()) {
            const fx = ParticleManager.CreateParticle(
                "particles/creatures/aghanim/aghanim_self_dmg.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(fx, 0, cur);
            ParticleManager.SetParticleControl(fx, 1, cur);
            ParticleManager.ReleaseParticleIndex(fx);
        }
        Eda.emitEdictSound("Hero_Tusk.IceShards.Cast", parent);
    }
    private solveAngularVelocity(
        hasInput: boolean,
        steerX: number,
        steerY: number,
        nativeDist: number,
        dt: number,
    ): number {
        const gp = EDC.glacialParams;
        const minSpd = gp.minGlideSpeed;
        const maxSpd = math.max(minSpd, gp.maxGlideSpeed);
        const turnRad = gp.carveTurnRateDeg * (math.pi / 180) * dt;
        const driveAccel = gp.driveAccel;
        const carveBoost = gp.carveBoostAccel;
        const coastInertia = math.max(0.90, math.min(0.995, gp.coastInertia));
        const brakeDecel = gp.brakeDecel;

        let curSpd = math.sqrt(this.vx * this.vx + this.vy * this.vy);
        if (!hasInput) {
            this.vx *= coastInertia;
            this.vy *= coastInertia;
            curSpd = math.sqrt(this.vx * this.vx + this.vy * this.vy);
            if (curSpd > maxSpd) {
                const sc = maxSpd / curSpd;
                this.vx *= sc;
                this.vy *= sc;
                curSpd = maxSpd;
            } else if (curSpd < 18) {
                this.vx = 0;
                this.vy = 0;
                curSpd = 0;
            }
            return curSpd;
        }

        if (curSpd < 20) {
            const launchSpd = math.min(maxSpd, math.max(minSpd, nativeDist / dt));
            this.vx = steerX * launchSpd;
            this.vy = steerY * launchSpd;
            return launchSpd;
        }

        const curAng = math.atan2(this.vy, this.vx);
        const desAng = math.atan2(steerY, steerX);
        let dAng = desAng - curAng;
        while (dAng > math.pi) dAng -= 2 * math.pi;
        while (dAng < -math.pi) dAng += 2 * math.pi;
        const absDeg = math.abs(dAng) * (180 / math.pi);

        let newAng = curAng;
        let newSpd = curSpd;
        if (absDeg > 125) {
            newSpd = curSpd - brakeDecel * dt;
            if (newSpd <= 60) {
                newAng = desAng;
                newSpd = math.min(minSpd, 180);
            } else {
                const clampedTurn = math.max(-turnRad * 0.35, math.min(turnRad * 0.35, dAng));
                newAng = curAng + clampedTurn;
            }
        } else {
            const clampedTurn = math.max(-turnRad, math.min(turnRad, dAng));
            newAng = curAng + clampedTurn;
            if (absDeg >= 35 && absDeg <= 85) {
                newSpd = math.min(maxSpd, math.max(minSpd, curSpd + (driveAccel + carveBoost) * dt));
            } else if (absDeg < 35) {
                newSpd = math.min(maxSpd, math.max(minSpd, curSpd + driveAccel * dt));
            } else {
                newSpd = math.max(minSpd, curSpd - driveAccel * 0.25 * dt);
            }
        }
        this.vx = math.cos(newAng) * newSpd;
        this.vy = math.sin(newAng) * newSpd;
        return newSpd;
    }
    OnCreated(): void {
        if (!IsServer()) return;
        const p = this.GetParent();
        const pos = p.GetAbsOrigin();
        this.vx = 0;
        this.vy = 0;
        this.lastPosX = pos.x;
        this.lastPosY = pos.y;
        this.hasLastPos = true;
        this.wallBounceIcdUntil = -10;
        this.glideSpeed = 0;
        this.skatePfx = ParticleManager.CreateParticle(
            "particles/generic_gameplay/winter_effects_hero.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            p,
        );
        ParticleManager.SetParticleControl(this.skatePfx, 5, Vector(0, 0, 0));
        this.chillSprayPfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_tusk/bitter_chill_debuff.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            p,
        );
        ParticleManager.SetParticleControl(this.chillSprayPfx, 5, Vector(0, 0, 0));
        this.StartIntervalThink(0.03);
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive() || !Eda.isEdictCombatActive()) {
            this.vx = 0;
            this.vy = 0;
            this.glideSpeed = 0;
            this.syncSkiVfx(0);
            this.StartIntervalThink(-1);
            return;
        }
        const cur = parent.GetAbsOrigin();
        if (
            parent.IsStunned() ||
            parent.IsRooted() ||
            parent.IsHexed() ||
            parent.IsInvulnerable() ||
            parent.IsOutOfGame() ||
            parent.IsCurrentlyHorizontalMotionControlled()
        ) {
            this.vx = 0;
            this.vy = 0;
            this.lastPosX = cur.x;
            this.lastPosY = cur.y;
            this.hasLastPos = true;
            this.glideSpeed = 0;
            this.syncSkiVfx(0);
            return;
        }

        const dt = 0.03;
        const now = GameRules.GetGameTime();
        const prevX = this.hasLastPos ? this.lastPosX : cur.x;
        const prevY = this.hasLastPos ? this.lastPosY : cur.y;
        const nativeDx = cur.x - prevX;
        const nativeDy = cur.y - prevY;
        this.hasLastPos = true;
        const nativeDistSq = nativeDx * nativeDx + nativeDy * nativeDy;
        if (nativeDistSq > 14400) {
            // Blink/teleport detected: reset glide inertia cleanly.
            this.vx = 0;
            this.vy = 0;
            this.lastPosX = cur.x;
            this.lastPosY = cur.y;
            this.glideSpeed = 0;
            this.syncSkiVfx(0);
            return;
        }

        const nativeDist = math.sqrt(nativeDistSq);
        const pIdx = Soa.uEntIdx(parent);
        let hasFreshGoal = false;
        let goalDirX = 0;
        let goalDirY = 0;
        let goalDist = 0;
        if (pIdx > 0 && (Soa.UnitStateSoA.heroOrderGoalUntil[pIdx] ?? 0) >= now) {
            const gdx = (Soa.UnitStateSoA.heroOrderGoalX[pIdx] ?? cur.x) - cur.x;
            const gdy = (Soa.UnitStateSoA.heroOrderGoalY[pIdx] ?? cur.y) - cur.y;
            goalDist = math.sqrt(gdx * gdx + gdy * gdy);
            if (goalDist > 48) {
                hasFreshGoal = true;
                goalDirX = gdx / goalDist;
                goalDirY = gdy / goalDist;
            }
        }

        const prevSpd = math.sqrt(this.vx * this.vx + this.vy * this.vy);
        let hasInput = false;
        let steerX = 0;
        let steerY = 0;
        if (nativeDist > 0.8) {
            hasInput = true;
            if (hasFreshGoal) {
                steerX = goalDirX;
                steerY = goalDirY;
            } else {
                steerX = nativeDx / nativeDist;
                steerY = nativeDy / nativeDist;
            }
        } else if (prevSpd >= 40 && hasFreshGoal && goalDist > 64 && !parent.IsAttacking()) {
            hasInput = true;
            steerX = goalDirX;
            steerY = goalDirY;
        }

        const curSpd = this.solveAngularVelocity(hasInput, steerX, steerY, nativeDist, dt);
        this.glideSpeed = curSpd;
        this.syncSkiVfx(curSpd);

        if (curSpd <= 1e-3) {
            this.lastPosX = cur.x;
            this.lastPosY = cur.y;
            return;
        }

        const nextX = prevX + this.vx * dt;
        const nextY = prevY + this.vy * dt;
        const nextGz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(nextX, nextY, cur.z + 256), parent) : cur.z;
        const nextPos = Vector(nextX, nextY, nextGz);
        const hitWall = EDC.isGlacialPointBlocked(nextX, nextY, cur.z, parent);

        if (hitWall) {
            const [nx, ny] = EDC.probeWallNormal(cur, this.vx, this.vy, parent);
            const vDotN = (this.vx * nx + this.vy * ny) / math.max(1e-3, curSpd);
            const sinImpact = math.min(1, math.max(0, -vDotN));
            const impactDeg = math.asin(sinImpact) * (180 / math.pi);

            if (impactDeg < 35) {
                // Grazing wall bank-slide: preserve 0.90x speed along wall tangent with 0 stun.
                const vn = this.vx * nx + this.vy * ny;
                let tvx = this.vx - vn * nx;
                let tvy = this.vy - vn * ny;
                const tLen = math.sqrt(tvx * tvx + tvy * tvy);
                const bankSpd = curSpd * 0.90;
                if (tLen > 1e-3) {
                    tvx = (tvx / tLen) * bankSpd;
                    tvy = (tvy / tLen) * bankSpd;
                } else {
                    tvx = -ny * bankSpd;
                    tvy = nx * bankSpd;
                }
                this.vx = tvx;
                this.vy = tvy;
                this.glideSpeed = bankSpd;
                this.syncSkiVfx(bankSpd);
                const slideX = cur.x + this.vx * dt;
                const slideY = cur.y + this.vy * dt;
                if (!EDC.isGlacialPointBlocked(slideX, slideY, cur.z, parent)) {
                    const sGz =
                        GetGroundHeight !== undefined
                            ? GetGroundHeight(Vector(slideX, slideY, cur.z + 256), parent)
                            : cur.z;
                    parent.SetAbsOrigin(Vector(slideX, slideY, sGz));
                    this.lastPosX = slideX;
                    this.lastPosY = slideY;
                } else {
                    this.lastPosX = cur.x;
                    this.lastPosY = cur.y;
                }
                return;
            }

            // Head-on wall slam (>= 35 deg): reflect across wall normal & stun.
            const vn = this.vx * nx + this.vy * ny;
            this.vx = (this.vx - 2 * vn * nx) * 0.65;
            this.vy = (this.vy - 2 * vn * ny) * 0.65;
            this.lastPosX = cur.x;
            this.lastPosY = cur.y;
            if (curSpd >= 200) {
                this.triggerHeadOnWallSlam(parent, cur, now);
            }
            return;
        }

        parent.SetAbsOrigin(nextPos);
        this.lastPosX = nextX;
        this.lastPosY = nextY;
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.skatePfx = destroyAndClearParticle(this.skatePfx);
        this.chillSprayPfx = destroyAndClearParticle(this.chillSprayPfx);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_glacial_drift extends BaseModifier {
    private trackedEntIdx = -1;
    private isFieldOwner = false;
    private auraRadius = 0;
    private nextIcePathAt = 0;
    private shatterIcdUntil = -10;
    private heroFreezeIcdUntil: Record<number, number | undefined> = {};
    private iceLanes: GlacialIceLane[] = [];
    private iceSnowPfx?: ParticleID;
    private iceRimPfx?: ParticleID;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "ancient_apparition_ice_vortex";
    }
    IsAura(): boolean {
        return this.GetStackCount() > 0;
    }
    GetModifierAura(): string {
        return modifier_ot_glacial_skate.name;
    }
    GetAuraRadius(): number {
        return EDICT_PARAMS_GEN.GLACIAL_DRIFT.arenaRadius;
    }
    GetAuraDuration(): number {
        return 0.25;
    }
    GetAuraSearchTeam(): UnitTargetTeam {
        return UnitTargetTeam.ENEMY;
    }
    GetAuraSearchType(): UnitTargetType {
        return UnitTargetType.HERO;
    }
    GetAuraSearchFlags(): UnitTargetFlags {
        return UnitTargetFlags.NONE;
    }
    GetAuraEntityReject(target: CDOTA_BaseNPC): boolean {
        return Eda.isEdictHeroAuraRejected(target);
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDC.incomingDmgFuncs();
    }
    GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
        if (!IsServer() || event === undefined) return 0;
        const parent = this.GetParent();
        if (parent.IsNull()) return 0;
        const idx = this.trackedEntIdx >= 0 ? this.trackedEntIdx : Soa.uEntIdx(parent);
        const frostActive =
            this.isFieldOwner &&
            !parent.PassivesDisabled() &&
            !parent.HasModifier(modifier_ot_glacial_shattered.name);
        Soa.setUnitDrBuffBitByIdx(idx, Soa.UNIT_DR_BIT_GLACIAL_FROST, frostActive);
        if (!frostActive) return 0;
        const flags = Eda.getBridgedIncomingDmgFlags(event.damage_flags);
        if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) return 0;
        const dr = Eda.ep("GLACIAL_DRIFT", "carrierFrostDrPct");
        return Soa.computeDagAdditiveDrPct(
            parent,
            Soa.UNIT_DR_BIT_GLACIAL_FROST,
            dr,
            25,
            event.damage_type === DamageTypes.MAGICAL,
            undefined,
            event.damage_type,
            event.inflictor,
        );
    }
    private clearAllIceLanes(): void {
        for (let i = 0; i < this.iceLanes.length; i++) {
            const ln = this.iceLanes[i];
            ln.tellPfx = destroyAndClearParticle(ln.tellPfx);
            ln.pathPfx = destroyAndClearParticle(ln.pathPfx);
        }
        this.iceLanes.length = 0;
    }
    private clearFieldVfx(): void {
        this.iceSnowPfx = destroyAndClearParticle(this.iceSnowPfx);
        this.iceRimPfx = destroyAndClearParticle(this.iceRimPfx);
        this.clearAllIceLanes();
    }
    private attachFieldVfx(parent: CDOTA_BaseNPC): void {
        this.clearFieldVfx();
        this.iceSnowPfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_crystalmaiden/maiden_freezing_field_snow.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
        ParticleManager.SetParticleControl(this.iceSnowPfx, 1, Vector(this.auraRadius, this.auraRadius, 0));

        this.iceRimPfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_tusk/tusk_tag_team.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
        ParticleManager.SetParticleControl(this.iceRimPfx, 1, Vector(this.auraRadius, 0, -this.auraRadius));
    }
    private telegraphIcePath(parent: CDOTA_BaseNPC, now: number): void {
        const pPos = parent.GetAbsOrigin();
        const cmd = Eda.resolveMainCommander();
        let dirX = 1;
        let dirY = 0;
        if (cmd !== undefined && !cmd.IsNull() && cmd.IsAlive()) {
            const cp = cmd.GetAbsOrigin();
            const dx = cp.x - pPos.x;
            const dy = cp.y - pPos.y;
            const dLen = math.sqrt(dx * dx + dy * dy);
            if (dLen > 16) {
                dirX = dx / dLen;
                dirY = dy / dLen;
            }
        } else {
            const fwd = parent.GetForwardVector();
            const fLen = math.sqrt(fwd.x * fwd.x + fwd.y * fwd.y);
            if (fLen > 1e-3) {
                dirX = fwd.x / fLen;
                dirY = fwd.y / fLen;
            }
        }
        const laneLen = Eda.ep("GLACIAL_DRIFT", "icePathLength");
        const laneHalfW = Eda.ep("GLACIAL_DRIFT", "icePathWidth") * 0.5 + 20;
        const windupSec = Eda.ep("GLACIAL_DRIFT", "icePathWindupSec");
        const activeDur = Eda.ep("GLACIAL_DRIFT", "icePathDurationSec");
        const [startPos, endPos, safeLen] = EDC.clampIcePathSegment(pPos, dirX, dirY, laneLen, parent);
        if (safeLen < 160) return;

        const tellPfx = Eda.createLinearCorridorPfx(startPos, endPos, laneHalfW, Vector(110, 225, 255));
        const midX = (startPos.x + endPos.x) * 0.5;
        const midY = (startPos.y + endPos.y) * 0.5;
        Eda.registerEdictTelegraphHazard(
            parent,
            parent.GetTeamNumber(),
            2,
            midX,
            midY,
            laneHalfW,
            safeLen,
            now + windupSec,
            Eda.ep("GLACIAL_DRIFT", "icePathDamage"),
            true,
            false,
        );
        Eda.emitEdictSound("Hero_Jakiro.IcePath.Cast", parent);
        this.iceLanes.push({
            startX: startPos.x,
            startY: startPos.y,
            startZ: startPos.z,
            endX: endPos.x,
            endY: endPos.y,
            endZ: endPos.z,
            dirX,
            dirY,
            length: safeLen,
            halfWidth: laneHalfW,
            activeAt: now + windupSec,
            expiresAt: now + windupSec + activeDur,
            activated: false,
            tellPfx,
            pathPfx: undefined,
        });
    }
    private tickIceLanesAndShatter(parent: CDOTA_BaseNPC, now: number): void {
        const safeSpd = Eda.ep("GLACIAL_DRIFT", "evasionSpeedThresh");
        const freezeDur = Eda.ep("GLACIAL_DRIFT", "icePathFreezeSec");
        const freezeDmg = Eda.ep("GLACIAL_DRIFT", "icePathDamage");
        const freezeIcd = Eda.ep("GLACIAL_DRIFT", "icePathFreezeIcdSec");
        const pPos = parent.GetAbsOrigin();
        const heroes = FindUnitsInRadius(
            parent.GetTeamNumber(),
            pPos,
            undefined,
            this.auraRadius + 200,
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO,
            UnitTargetFlags.NONE,
            FindOrder.ANY,
            false,
        );

        // High-speed frost-armor shatter check (>= 580 u/s within 240u of carrier).
        if (now >= this.shatterIcdUntil && !parent.HasModifier(modifier_ot_glacial_shattered.name)) {
            const shatterR = Eda.ep("GLACIAL_DRIFT", "shatterRange");
            const shatterRSq = shatterR * shatterR;
            for (let i = 0; i < heroes.length; i++) {
                const h = heroes[i];
                if (!Eda.isEdictActiveHero(h)) continue;
                const skate = h.FindModifierByName(modifier_ot_glacial_skate.name);
                if (skate === undefined || skate.IsNull() || (skate as modifier_ot_glacial_skate).glideSpeed < safeSpd) continue;
                const hp = h.GetAbsOrigin();
                const dx = hp.x - pPos.x;
                const dy = hp.y - pPos.y;
                if (dx * dx + dy * dy <= shatterRSq) {
                    const shatterDur = Eda.ep("GLACIAL_DRIFT", "shatterDurSec");
                    this.shatterIcdUntil = now + Eda.ep("GLACIAL_DRIFT", "shatterIcdSec");
                    modifier_ot_glacial_shattered.apply(parent, h, undefined, { duration: shatterDur });
                    Soa.setUnitDrBuffBitByIdx(this.trackedEntIdx, Soa.UNIT_DR_BIT_GLACIAL_FROST, false);
                    if (Eda.canSpawnEdictFx()) {
                        const sfx = ParticleManager.CreateParticle(
                            "particles/creatures/aghanim/aghanim_self_dmg.vpcf",
                            ParticleAttachment.WORLDORIGIN,
                            undefined,
                        );
                        ParticleManager.SetParticleControl(sfx, 0, pPos);
                        ParticleManager.SetParticleControl(sfx, 1, pPos);
                        ParticleManager.ReleaseParticleIndex(sfx);
                    }
                    Eda.emitEdictSound("Hero_Tusk.IceShards.Cast", parent);
                    break;
                }
            }
        }

        // Advance active/telegraphing Ground Ice Path lanes.
        let write = 0;
        for (let i = 0; i < this.iceLanes.length; i++) {
            const ln = this.iceLanes[i];
            if (now >= ln.expiresAt) {
                ln.tellPfx = destroyAndClearParticle(ln.tellPfx);
                ln.pathPfx = destroyAndClearParticle(ln.pathPfx);
                continue;
            }
            if (!ln.activated && now >= ln.activeAt) {
                ln.activated = true;
                ln.tellPfx = destroyAndClearParticle(ln.tellPfx);
                const sVec = Vector(ln.startX, ln.startY, ln.startZ);
                const eVec = Vector(ln.endX, ln.endY, ln.endZ);
                const pfx = ParticleManager.CreateParticle(
                    "particles/econ/items/jakiro/jakiro_ti7_immortal_head/jakiro_ti7_immortal_head_ice_path_b.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    undefined,
                );
                ParticleManager.SetParticleControl(pfx, 0, sVec);
                ParticleManager.SetParticleControl(pfx, 1, eVec);
                ParticleManager.SetParticleControl(pfx, 2, Vector(ln.expiresAt - now, 0, 0));
                ParticleManager.SetParticleControl(pfx, 9, sVec);
                ln.pathPfx = pfx;
                Eda.emitEdictSound("Hero_Jakiro.IcePath", parent);
            }
            if (ln.activated) {
                const hitRadSq = ln.halfWidth * ln.halfWidth;
                for (let j = 0; j < heroes.length; j++) {
                    const h = heroes[j];
                    if (!Eda.isEdictActiveHero(h) || h.IsMagicImmune() || h.IsInvulnerable()) continue;
                    const hIdx = Soa.uEntIdx(h);
                    if (hIdx < 0 || now < (this.heroFreezeIcdUntil[hIdx] ?? -10)) continue;
                    if (h.HasModifier(modifier_ot_glacial_ice_path_frozen.name)) continue;
                    const hp = h.GetAbsOrigin();
                    const relX = hp.x - ln.startX;
                    const relY = hp.y - ln.startY;
                    const proj = math.max(0, math.min(ln.length, relX * ln.dirX + relY * ln.dirY));
                    const nearX = ln.startX + ln.dirX * proj;
                    const nearY = ln.startY + ln.dirY * proj;
                    const ddx = hp.x - nearX;
                    const ddy = hp.y - nearY;
                    if (ddx * ddx + ddy * ddy > hitRadSq) continue;

                    const skate = h.FindModifierByName(modifier_ot_glacial_skate.name);
                    const skiSpd = skate !== undefined && !skate.IsNull() ? (skate as modifier_ot_glacial_skate).glideSpeed : 0;
                    if (skiSpd >= safeSpd) continue;

                    this.heroFreezeIcdUntil[hIdx] = now + freezeIcd;
                    modifier_ot_glacial_ice_path_frozen.apply(h, parent, undefined, { duration: freezeDur });
                    Eda.applyEdictDamageWithFlags(
                        parent,
                        h,
                        freezeDmg,
                        DamageTypes.MAGICAL,
                        (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                        undefined,
                        "edict_glacial_drift",
                    );
                }
            }
            this.iceLanes[write] = ln;
            write += 1;
        }
        this.iceLanes.length = write;
    }
    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        this.trackedEntIdx = Soa.uEntIdx(parent);
        this.auraRadius = Eda.ep("GLACIAL_DRIFT", "arenaRadius");
        this.isFieldOwner = false;
        this.nextIcePathAt = GameRules.GetGameTime() + 3.5;
        this.shatterIcdUntil = -10;
        this.heroFreezeIcdUntil = {};
        this.iceLanes = [];
        this.SetStackCount(0);
        Soa.setUnitDrBuffBitByIdx(this.trackedEntIdx, Soa.UNIT_DR_BIT_GLACIAL_FROST, false);
        this.StartIntervalThink(0.10);
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) {
            this.clearFieldVfx();
            Soa.setUnitDrBuffBitByIdx(this.trackedEntIdx, Soa.UNIT_DR_BIT_GLACIAL_FROST, false);
            Eda.releaseArenaFieldSlot("GLACIAL_DRIFT", this.trackedEntIdx);
            this.isFieldOwner = false;
            this.SetStackCount(0);
            this.StartIntervalThink(-1);
            return;
        }

        if (!Eda.isEdictCombatActive() || Eda.isSuppressedByDormantOrPatrol(parent)) {
            Soa.setUnitDrBuffBitByIdx(this.trackedEntIdx, Soa.UNIT_DR_BIT_GLACIAL_FROST, false);
            if (this.isFieldOwner) {
                this.clearFieldVfx();
                Eda.releaseArenaFieldSlot("GLACIAL_DRIFT", this.trackedEntIdx);
                this.isFieldOwner = false;
                this.SetStackCount(0);
            }
            return;
        }
        const maxFields = Eda.ep("GLACIAL_DRIFT", "maxConcurrentFields");
        const owns = Eda.tryClaimArenaFieldSlot(
            "GLACIAL_DRIFT",
            this.trackedEntIdx,
            maxFields,
            modifier_ot_glacial_drift.name,
        );
        if (owns && !this.isFieldOwner) {
            this.isFieldOwner = true;
            this.SetStackCount(1);
            this.attachFieldVfx(parent);
        } else if (!owns && this.isFieldOwner) {
            this.isFieldOwner = false;
            this.SetStackCount(0);
            this.clearFieldVfx();
        }
        const frostActive =
            this.isFieldOwner &&
            !parent.PassivesDisabled() &&
            !parent.HasModifier(modifier_ot_glacial_shattered.name);
        Soa.setUnitDrBuffBitByIdx(this.trackedEntIdx, Soa.UNIT_DR_BIT_GLACIAL_FROST, frostActive);
        if (!this.isFieldOwner) return;

        const now = GameRules.GetGameTime();
        if (!Eda.isPrepEliteActiveAggroBlocked(parent) && now >= this.nextIcePathAt) {
            this.nextIcePathAt = now + Eda.ep("GLACIAL_DRIFT", "icePathIntervalSec");
            this.telegraphIcePath(parent, now);
        }
        this.tickIceLanesAndShatter(parent, now);
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.clearFieldVfx();
        const idx = this.trackedEntIdx >= 0 ? this.trackedEntIdx : Soa.uEntIdx(this.GetParent());
        Soa.setUnitDrBuffBitByIdx(idx, Soa.UNIT_DR_BIT_GLACIAL_FROST, false);
        Eda.releaseArenaFieldSlot("GLACIAL_DRIFT", idx);
        this.trackedEntIdx = -1;
        this.isFieldOwner = false;
    }
}

// =============================================================================
// B05: GRAVITY_SINGULARITY (引力奇点 — Pull/Repulse core + orbital drift + core shear)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_gravity_drift extends BaseModifier {
    private surgePfx?: ParticleID;

    IsHidden(): boolean {
        return this.GetStackCount() <= 0;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "enigma_black_hole";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return this.GetStackCount() > 0 ? EDC.phaseStates() : EDC.emptyStates;
    }
    OnStackCountChanged(oldStack: number): void {
        if (!IsServer()) return;
        const cur = this.GetStackCount();
        if (cur > 0 && oldStack <= 0) {
            this.surgePfx = destroyAndClearParticle(this.surgePfx);
            this.surgePfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_dark_seer/dark_seer_surge.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                this.GetParent(),
            );
        } else if (cur <= 0 && oldStack > 0) {
            this.surgePfx = destroyAndClearParticle(this.surgePfx);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.surgePfx = destroyAndClearParticle(this.surgePfx);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_gravity_sheared extends UnitAmountModifier {
    private shearPfx?: ParticleID;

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
        return "enigma_black_hole";
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDC.gravityShearFuncs();
    }
    GetModifierPhysicalArmorBonus(): number {
        return this.amount > 0 ? -this.amount : 0;
    }
    GetModifierMagicalResistanceBonus(): number {
        return -Eda.ep("GRAVITY_SINGULARITY", "shearMrPenalty");
    }
    override OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        const curArmor = math.max(5, parent.GetPhysicalArmorValue(false));
        const stripPct = Eda.ep("GRAVITY_SINGULARITY", "shearArmorPct");
        const strip = stripPct > 0 ? math.max(1, curArmor * (stripPct * 0.01)) : 0;
        super.OnCreated();
        this.setAmount(strip);
        this.shearPfx = ParticleManager.CreateParticle(
            "particles/items3_fx/star_emblem_brokenshield.vpcf",
            ParticleAttachment.OVERHEAD_FOLLOW,
            parent,
        );
    }
    OnDestroy(): void {
        super.OnDestroy();
        if (!IsServer()) return;
        this.shearPfx = destroyAndClearParticle(this.shearPfx);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_gravity_thinker extends OtHiddenModifier {
    private arenaRadius = 0;
    private inRepulsePhase = false;
    private phaseEndAt = 0;
    private nextDpsTickAt = 0;
    private horizonDamage?: LuaMap<CDOTA_BaseNPC, number>;
    private nextHazardAt = 0;
    private nextShearCheckAt = 0;
    private shearedThisCycle: Record<number, true | undefined> = {};
    private heroPrevX: Record<number, number | undefined> = {};
    private heroPrevY: Record<number, number | undefined> = {};
    private orbitalUntil: Record<number, number | undefined> = {};
    private pullHeroCache: CDOTA_BaseNPC[] = [];
    private pullScanCountdown = 0;
    private corePfx?: ParticleID;
    private outerRingPfx?: ParticleID;
    private horizonRingPfx?: ParticleID;
    private warnPfx?: ParticleID;
    private warnedPreRepulse = false;
    private cleaningUp = false;
    private pullScratchVec?: Vector;

    IsAura(): boolean {
        return !this.cleaningUp;
    }
    GetModifierAura(): string {
        return modifier_ot_gravity_drift.name;
    }
    GetAuraRadius(): number {
        return EDICT_PARAMS_GEN.GRAVITY_SINGULARITY.arenaRadius;
    }
    GetAuraDuration(): number {
        return 0.25;
    }
    GetAuraSearchTeam(): UnitTargetTeam {
        return UnitTargetTeam.ENEMY;
    }
    GetAuraSearchType(): UnitTargetType {
        return UnitTargetType.HERO;
    }
    GetAuraSearchFlags(): UnitTargetFlags {
        return UnitTargetFlags.NONE;
    }
    GetAuraEntityReject(target: CDOTA_BaseNPC): boolean {
        return Eda.isEdictHeroAuraRejected(target);
    }
    private clearHorizonDamage(): void {
        if (this.horizonDamage !== undefined) {
            for (const [k] of this.horizonDamage) {
                this.horizonDamage.delete(k);
            }
        }
    }
    private clearShearedCycle(): void {
        for (const [k] of pairs(this.shearedThisCycle)) {
            this.shearedThisCycle[k as number] = undefined;
        }
    }
    private clearField(): void {
        this.clearHorizonDamage();
        this.pullHeroCache.length = 0;
        this.pullScanCountdown = 0;
        this.corePfx = destroyAndClearParticle(this.corePfx);
        this.outerRingPfx = destroyAndClearParticle(this.outerRingPfx);
        this.horizonRingPfx = destroyAndClearParticle(this.horizonRingPfx);
        this.warnPfx = destroyAndClearParticle(this.warnPfx);
    }
    private ensureCorePfx(pos: Vector, repulseTint: boolean): void {
        const corePos = Vector(pos.x, pos.y, pos.z + 48);
        if (this.corePfx === undefined) {
            this.corePfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_enigma/enigma_blackhole.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(this.corePfx, 0, corePos);
            ParticleManager.SetParticleControl(this.corePfx, 1, corePos);
        }
        if (repulseTint) {
            ParticleManager.SetParticleControl(this.corePfx, 60, Vector(255, 75, 95));
            ParticleManager.SetParticleControl(this.corePfx, 61, Vector(1, 0, 0));
        } else {
            ParticleManager.SetParticleControl(this.corePfx, 60, Vector(155, 70, 255));
            ParticleManager.SetParticleControl(this.corePfx, 61, Vector(0, 0, 0));
        }
    }
    public SafeTeardown(): void {
        if (this.cleaningUp) return;
        this.cleaningUp = true;
        this.StartIntervalThink(-1);
        this.clearField();
        const thinker = this.GetParent();
        if (!this.IsNull()) {
            this.Destroy();
        }
        if (thinker !== undefined && !thinker.IsNull()) {
            Soa.safeRemoveManagedNpc(thinker);
        }
    }
    private enterPullPhase(now: number, pos: Vector): void {
        this.inRepulsePhase = false;
        this.warnedPreRepulse = false;
        this.phaseEndAt = now + Eda.ep("GRAVITY_SINGULARITY", "pullDurationSec");
        this.clearShearedCycle();
        this.pullHeroCache.length = 0;
        this.pullScanCountdown = 0;
        this.warnPfx = destroyAndClearParticle(this.warnPfx);
        this.horizonRingPfx = destroyAndClearParticle(this.horizonRingPfx);
        this.ensureCorePfx(pos, false);
        this.StartIntervalThink(0.03);
    }
    private enterRepulsePhase(now: number, pos: Vector, thinker: CDOTA_BaseNPC): void {
        this.inRepulsePhase = true;
        this.clearHorizonDamage();
        this.pullHeroCache.length = 0;
        this.pullScanCountdown = 0;
        this.warnedPreRepulse = false;
        const repulseSec = Eda.ep("GRAVITY_SINGULARITY", "repulseWindowSec");
        this.phaseEndAt = now + repulseSec;
        this.clearShearedCycle();
        const shearR = Eda.ep("GRAVITY_SINGULARITY", "coreShearRadius");
        this.warnPfx = destroyAndClearParticle(this.warnPfx);
        this.ensureCorePfx(pos, true);
        this.horizonRingPfx = destroyAndClearParticle(this.horizonRingPfx);
        this.horizonRingPfx = createChargedPerimeter(pos, shearR, repulseSec);
        this.StartIntervalThink(0.10);
        if (Eda.canSpawnEdictFx()) {
            const pfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_magnataur/magnataur_reverse_polarity.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(pfx, 0, pos);
            ParticleManager.SetParticleControl(pfx, 1, Vector(shearR, shearR, shearR));
            ParticleManager.SetParticleControl(pfx, 2, Vector(0.35, 0, 0));
            ParticleManager.SetParticleControl(pfx, 3, pos);
            ParticleManager.ReleaseParticleIndex(pfx);
        }
        Eda.emitEdictSound("Hero_Enigma.Black_Hole.Stop", thinker);

        const kbDist = Eda.ep("GRAVITY_SINGULARITY", "repulseKnockbackDist");
        const caster = this.GetCaster();
        const att = caster !== undefined && !caster.IsNull() ? caster : thinker;
        const foes = FindUnitsInRadius(
            DotaTeam.BADGUYS,
            pos,
            undefined,
            this.arenaRadius,
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO,
            UnitTargetFlags.NONE,
            FindOrder.ANY,
            false,
        );
        for (let i = 0; i < foes.length; i++) {
            const h = foes[i];
            if (!Eda.isEdictActiveHero(h) || h.IsInvulnerable()) continue;
            const hPos = h.GetAbsOrigin();
            let dx = hPos.x - pos.x;
            let dy = hPos.y - pos.y;
            const len = math.sqrt(dx * dx + dy * dy);
            if (len > 1e-3) {
                dx /= len;
                dy /= len;
            } else {
                dx = 1;
                dy = 0;
            }
            const safeDist = EDC.clampKnockbackDist(hPos, dx, dy, kbDist, h);
            if (safeDist > 20) {
                h.AddNewModifier(att, undefined, "modifier_knockback", {
                    center_x: pos.x,
                    center_y: pos.y,
                    center_z: pos.z,
                    duration: 0.45,
                    knockback_duration: 0.45,
                    knockback_distance: safeDist,
                    knockback_height: 30,
                    should_stun: 0,
                });
            }
        }
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.cleaningUp = false;
        this.arenaRadius = Eda.ep("GRAVITY_SINGULARITY", "arenaRadius");
        this.horizonDamage = new LuaMap<CDOTA_BaseNPC, number>();
        this.heroPrevX = {};
        this.heroPrevY = {};
        this.orbitalUntil = {};
        this.shearedThisCycle = {};
        this.pullHeroCache = [];
        this.pullScanCountdown = 0;
        const thinker = this.GetParent();
        if (!Eda.isEdictCombatActive() || thinker.IsNull()) {
            this.StartIntervalThink(0.03);
            return;
        }
        const now = GameRules.GetGameTime();
        const pos = thinker.GetAbsOrigin();
        this.outerRingPfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_enigma/enigma_midnight_pulse.vpcf",
            ParticleAttachment.WORLDORIGIN,
            undefined,
        );
        ParticleManager.SetParticleControl(this.outerRingPfx, 0, pos);
        ParticleManager.SetParticleControl(this.outerRingPfx, 1, Vector(this.arenaRadius, 0, 0));
        this.nextDpsTickAt = now + 0.25;
        this.nextHazardAt = now;
        this.nextShearCheckAt = now;
        this.enterPullPhase(now, pos);
        Eda.trackThinkerNpc(thinker);
    }
    OnIntervalThink(): void {
        if (!IsServer() || this.cleaningUp) return;
        const thinker = this.GetParent();
        const caster = this.GetCaster();
        if (!Eda.isEdictCombatActive() || thinker.IsNull() || caster === undefined || caster.IsNull() || !caster.IsAlive()) {
            this.SafeTeardown();
            return;
        }
        const now = GameRules.GetGameTime();
        const pos = thinker.GetAbsOrigin();
        if (!this.inRepulsePhase && !this.warnedPreRepulse && this.phaseEndAt - now <= 1.2) {
            this.warnedPreRepulse = true;
            const shearR = Eda.ep("GRAVITY_SINGULARITY", "coreShearRadius");
            this.warnPfx = destroyAndClearParticle(this.warnPfx);
            const remaining = math.max(0.03, this.phaseEndAt - now);
            this.warnPfx = createCrystalWarning(pos, shearR, remaining, Vector(255, 75, 130));
        }
        if (now >= this.phaseEndAt) {
            if (this.inRepulsePhase) {
                this.enterPullPhase(now, pos);
            } else {
                this.enterRepulsePhase(now, pos, thinker);
            }
        }

        if (this.inRepulsePhase) {
            if (now >= this.nextShearCheckAt) {
                this.nextShearCheckAt = now + 0.20;
                const shearR = Eda.ep("GRAVITY_SINGULARITY", "coreShearRadius");
                const shearDur = Eda.ep("GRAVITY_SINGULARITY", "shearDurSec");
                const badGuys = FindUnitsInRadius(
                    DotaTeam.BADGUYS,
                    pos,
                    undefined,
                    shearR,
                    UnitTargetTeam.FRIENDLY,
                    UnitTargetType.HERO + UnitTargetType.BASIC,
                    UnitTargetFlags.NONE,
                    FindOrder.ANY,
                    false,
                );
                for (let i = 0; i < badGuys.length; i++) {
                    const b = badGuys[i];
                    if (b === undefined || b.IsNull() || !b.IsAlive()) continue;
                    if (!b.HasModifier(modifier_ot_gravity_well.name)) continue;
                    const bIdx = Soa.uEntIdx(b);
                    if (bIdx < 0 || this.shearedThisCycle[bIdx] === true) continue;
                    this.shearedThisCycle[bIdx] = true;
                    modifier_ot_gravity_sheared.apply(b, b, undefined, { duration: shearDur });
                    if (Eda.canSpawnEdictFx()) {
                        const sfx = ParticleManager.CreateParticle(
                            "particles/units/heroes/hero_medusa/medusa_mana_shield_shatter.vpcf",
                            ParticleAttachment.ABSORIGIN_FOLLOW,
                            b,
                        );
                        ParticleManager.ReleaseParticleIndex(sfx);
                    }
                    Eda.emitEdictSound("Item.LotusOrb.Destroy", b);
                }
            }
            return;
        }

        const gravity = EDICT_PARAMS_GEN.GRAVITY_SINGULARITY;
        const horizonR = gravity.horizonRadius;
        if (now >= this.nextHazardAt) {
            this.nextHazardAt = now + 0.5;
            Eda.registerEdictTelegraphHazard(
                thinker,
                DotaTeam.BADGUYS,
                1,
                pos.x,
                pos.y,
                horizonR + 25,
                horizonR + 25,
                now + 0.6,
                gravity.horizonBaseDps * 1.5,
                false,
                true,
            );
        }

        const pullSpd = gravity.pullSpeed;
        const doDpsTick = now >= this.nextDpsTickAt;
        if (doDpsTick) {
            this.nextDpsTickAt = now + 0.25;
        }

        if (this.pullScanCountdown <= 0) {
            this.pullScanCountdown = 2;
            const found = FindUnitsInRadius(
                DotaTeam.BADGUYS,
                pos,
                undefined,
                this.arenaRadius,
                UnitTargetTeam.ENEMY,
                UnitTargetType.HERO,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            let w = 0;
            for (let i = 0; i < found.length; i++) {
                const fh = found[i];
                if (Eda.isEdictActiveHero(fh)) {
                    this.pullHeroCache[w] = fh;
                    w += 1;
                }
            }
            this.pullHeroCache.length = w;
        } else {
            this.pullScanCountdown -= 1;
        }

        const arenaRadSq = this.arenaRadius * this.arenaRadius;
        const amounts = (this.horizonDamage ??= new LuaMap<CDOTA_BaseNPC, number>());
        const heroes = this.pullHeroCache;
        for (let i = 0; i < heroes.length; i++) {
            const h = heroes[i];
            if (!Eda.isEdictActiveHero(h)) continue;
            const hIdx = Soa.uEntIdx(h);
            if (hIdx < 0) continue;
            const hPos = h.GetAbsOrigin();
            const toX = pos.x - hPos.x;
            const toY = pos.y - hPos.y;
            const dSq = toX * toX + toY * toY;
            if (dSq > arenaRadSq) continue;
            const dist = math.sqrt(dSq);
            const rx = dist > 1e-3 ? toX / dist : 0;
            const ry = dist > 1e-3 ? toY / dist : 0;

            const prevX = this.heroPrevX[hIdx];
            const prevY = this.heroPrevY[hIdx];
            if (prevX !== undefined && prevY !== undefined) {
                const mx = hPos.x - prevX;
                const my = hPos.y - prevY;
                const mLen = math.sqrt(mx * mx + my * my);
                if (mLen >= 1.2 && mLen <= 120) {
                    const radialDot = math.abs((mx * rx + my * ry) / mLen);
                    if (radialDot <= 0.55) {
                        this.orbitalUntil[hIdx] = now + 0.30;
                    }
                }
            }
            const driftMod = h.FindModifierByName(modifier_ot_gravity_drift.name);
            if (driftMod !== undefined && !driftMod.IsNull()) {
                const wantStack = now <= (this.orbitalUntil[hIdx] ?? -10) ? 1 : 0;
                if (driftMod.GetStackCount() !== wantStack) {
                    driftMod.SetStackCount(wantStack);
                }
            }

            let curX = hPos.x;
            let curY = hPos.y;
            if (!h.IsCurrentlyHorizontalMotionControlled() && !h.IsInvulnerable() && !h.IsOutOfGame() && dist > 48) {
                const step = pullSpd * 0.03;
                const nx = curX + rx * step;
                const ny = curY + ry * step;
                if (Eda.isInsideActiveArenaBounds(nx, ny, 80)) {
                    const scratch = this.pullScratchVec ?? (this.pullScratchVec = Vector(0, 0, 0));
                    scratch.x = nx;
                    scratch.y = ny;
                    scratch.z = hPos.z + 256;
                    const nGz = GetGroundHeight !== undefined ? GetGroundHeight(scratch, h) : hPos.z;
                    scratch.z = nGz;
                    if (
                        math.abs(nGz - hPos.z) < 96 &&
                        (GridNav === undefined || (GridNav.IsTraversable(scratch) && !GridNav.IsBlocked(scratch)))
                    ) {
                        h.SetAbsOrigin(scratch);
                        curX = nx;
                        curY = ny;
                    }
                }
            }
            this.heroPrevX[hIdx] = curX;
            this.heroPrevY[hIdx] = curY;

            if (doDpsTick && dist <= horizonR) {
                const tickDmg = Eda.pulseDamage(amounts, h, gravity.horizonBaseDps, gravity.horizonMaxHpPctDps, 0.25);
                Eda.applyEdictDamageWithFlags(
                    caster,
                    h,
                    tickDmg,
                    DamageTypes.PURE,
                    (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                    undefined,
                    "edict_gravity_singularity",
                );
                if (this.cleaningUp || this.IsNull()) return;
            }
        }
    }
    OnDestroy(): void {
        if (!IsServer() || this.cleaningUp) return;
        this.cleaningUp = true;
        this.StartIntervalThink(-1);
        this.clearField();
        const thinker = this.GetParent();
        if (thinker !== undefined && !thinker.IsNull()) {
            Soa.safeRemoveManagedNpc(thinker);
        }
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_gravity_well extends BaseModifier {
    private trackedEntIdx = -1;
    private isFieldOwner = false;
    private liveThinker?: CDOTA_BaseNPC;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "enigma_black_hole";
    }
    private teardownThinker(): void {
        if (this.liveThinker !== undefined && !this.liveThinker.IsNull()) {
            const tm = this.liveThinker.FindModifierByName(modifier_ot_gravity_thinker.name) as
                | modifier_ot_gravity_thinker
                | undefined;
            if (tm !== undefined && !tm.IsNull()) {
                tm.SafeTeardown();
            } else {
                Soa.safeRemoveManagedNpc(this.liveThinker);
            }
        }
        this.liveThinker = undefined;
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.trackedEntIdx = Soa.uEntIdx(this.GetParent());
        this.isFieldOwner = false;
        this.liveThinker = undefined;
        this.StartIntervalThink(0.35);
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) {
            this.teardownThinker();
            Eda.releaseArenaFieldSlot("GRAVITY_SINGULARITY", this.trackedEntIdx);
            this.isFieldOwner = false;
            this.StartIntervalThink(-1);
            return;
        }
        if (
            !Eda.isEdictCombatActive() ||
            Eda.isSuppressedByDormantOrPatrol(parent) ||
            Eda.isPrepEliteActiveAggroBlocked(parent)
        ) {
            if (this.isFieldOwner || this.liveThinker !== undefined) {
                this.teardownThinker();
                Eda.releaseArenaFieldSlot("GRAVITY_SINGULARITY", this.trackedEntIdx);
                this.isFieldOwner = false;
            }
            return;
        }
        const maxFields = Eda.ep("GRAVITY_SINGULARITY", "maxConcurrentFields");
        const owns = Eda.tryClaimArenaFieldSlot(
            "GRAVITY_SINGULARITY",
            this.trackedEntIdx,
            maxFields,
            modifier_ot_gravity_well.name,
        );
        if (!owns) {
            if (this.isFieldOwner || this.liveThinker !== undefined) {
                this.teardownThinker();
            }
            this.isFieldOwner = false;
            return;
        }
        this.isFieldOwner = true;

        if (this.liveThinker !== undefined && (this.liveThinker.IsNull() || !this.liveThinker.HasModifier(modifier_ot_gravity_thinker.name))) {
            this.liveThinker = undefined;
        }
        if (this.liveThinker === undefined) {
            const pPos = parent.GetAbsOrigin();
            const cmd = Eda.resolveMainCommander();
            let corePos = pPos;
            if (cmd !== undefined && !cmd.IsNull() && cmd.IsAlive()) {
                const cp = cmd.GetAbsOrigin();
                const mx = (pPos.x + cp.x) * 0.5;
                const my = (pPos.y + cp.y) * 0.5;
                if (Eda.isInsideActiveArenaBounds(mx, my, 200)) {
                    const gz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(mx, my, pPos.z + 256), parent) : pPos.z;
                    corePos = Vector(mx, my, gz);
                }
            }
            this.liveThinker = CreateModifierThinker(
                parent,
                undefined,
                modifier_ot_gravity_thinker.name,
                {},
                corePos,
                parent.GetTeamNumber(),
                false,
            );
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.teardownThinker();
        const idx = this.trackedEntIdx >= 0 ? this.trackedEntIdx : Soa.uEntIdx(this.GetParent());
        Eda.releaseArenaFieldSlot("GRAVITY_SINGULARITY", idx);
        this.trackedEntIdx = -1;
        this.isFieldOwner = false;
    }
}
