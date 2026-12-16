import { validateProjectedAttack, validateProjectedHealth } from "../shared/native_stat";
import { UnitAmountModifier } from "../shared/amount_modifier";
/**
 * `@both` Hardened Curated Elite & Boss Edict Modifiers — Part B (`METEOR_BULLCHARGE`, `ASTRAL_PRISM`,
 * `BLOOD_LEDGER`, `CRYO_BRAND`, `STATIC_CAPACITOR` + Unified Dispatch & Reset).
 *
 * ZERO top-level imports of server-only modules; all server runtime bridges come from
 * `ot_encounter_edicts_a.ts` strictly under `IsServer()`. Zero `try/finally`, zero `CDOTA_BaseNPC`
 * monkey-patches, zero raw `UTIL_Remove`.
 */

import { BaseModifier, BaseModifierMotionHorizontal, registerModifier } from "../lib/dota_ts_adapter";
import * as Soa from "../core/unit_state_soa";
import { UnitFlag, UnitFlag2, UnitStateSoA } from "../core/unit_state_soa";
import { EDICT_PARAMS_GEN } from "../data/edict_params_generated";
import { destroyAndClearParticle, lazyConst } from "./ot_client_modifiers";
import * as Eda from "./ot_encounter_edicts_a";
import * as Edc from "./ot_encounter_edicts_c";
import { createMeteorWarning } from "../shared/ground_telegraph";

const MOD_FILE = "modifiers/ot_encounter_edicts_b.lua";

function bullchargeHitRadius(width: number): number {
    return width * 0.5 + 24;
}

export interface EdictPackContext {
    readonly packId?: number;
    readonly isEcEliteCreep?: boolean;
}

interface ServerEncountersRulesMod {
    readonly EDICT_ROLL_RULES_GEN?: {
        readonly exclusionPairs?: readonly (readonly [string, string])[];
    };
}

const EDB = {
    encRulesLoaded: false,
    dynamicExclusionMap: undefined as Record<string, string[] | undefined> | undefined,
    incomingDmgFuncs: lazyConst<ModifierFunction[]>(() => [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]),
    incomingConstFuncs: lazyConst<ModifierFunction[]>(() => [ModifierFunction.INCOMING_DAMAGE_CONSTANT]),
    cryoChillFuncs: lazyConst<ModifierFunction[]>(() => [
        ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
        ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
    ]),
    telegraphStates: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.ROOTED]: true,
        [ModifierState.COMMAND_RESTRICTED]: true,
    })),
    chargeMotionStates: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.COMMAND_RESTRICTED]: true,
    })),
    frozenStates: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.STUNNED]: true,
        [ModifierState.FROZEN]: true,
    })),
    stunnedStates: lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
        [ModifierState.STUNNED]: true,
    })),
    emptyStates: {} as Partial<Record<ModifierState, boolean>>,
    groundThinkerEdicts: {
        VOID_RUPTURE: true,
        GRAVITY_SINGULARITY: true,
    } as Readonly<Record<string, true | undefined>>,
    fallbackExclusionPairs: [
        ["GLACIAL_DRIFT", "GRAVITY_SINGULARITY"],
        ["PHASE_AEGIS", "METEOR_BULLCHARGE"],
    ] as readonly (readonly [string, string])[],
    edictModById: {
        PRISMATIC_CARAPACE: "modifier_ot_prismatic_carapace",
        IRON_BULWARK: "modifier_ot_iron_bulwark",
        VOID_RUPTURE: "modifier_ot_void_rupture",
        VOLATILE_SWARM: "modifier_ot_void_rupture",
        ARCANE_DAMPEN: "modifier_ot_arcane_dampen",
        KEEP_OUT: "modifier_ot_keep_out",
        VAMPIRIC: "modifier_ot_vampiric",
        ENRAGE: "modifier_ot_enrage",
        PHASE_AEGIS: "modifier_ot_phase_aegis",
        METEOR_BULLCHARGE: "modifier_ot_meteor_bullcharge",
        CRYO_BRAND: "modifier_ot_cryo_brand",
        STATIC_CAPACITOR: "modifier_ot_static_capacitor",
        GLACIAL_DRIFT: "modifier_ot_glacial_drift",
        ASTRAL_PRISM: "modifier_ot_astral_prism",
        ASTRAL_MIRROR: "modifier_ot_astral_prism",
        BLOOD_LEDGER: "modifier_ot_blood_ledger",
        GRAVITY_SINGULARITY: "modifier_ot_gravity_well",
    } as Readonly<Record<string, string | undefined>>,
    buildExclusionMap(pairsList: readonly (readonly [string, string])[]): Record<string, string[] | undefined> {
        const map: Record<string, string[] | undefined> = {};
        for (let i = 0; i < pairsList.length; i++) {
            const pair = pairsList[i];
            if (pair === undefined) continue;
            const a = Eda.normalizeEdictId(pair[0]);
            const b = Eda.normalizeEdictId(pair[1]);
            if (a === "" || b === "" || a === b) continue;
            let listA = map[a];
            if (listA === undefined) {
                listA = [];
                map[a] = listA;
            }
            listA.push(b);
            let listB = map[b];
            if (listB === undefined) {
                listB = [];
                map[b] = listB;
            }
            listB.push(a);
        }
        return map;
    },
};

function ensureEncountersRulesLoaded(): void {
    if (!IsServer() || EDB.encRulesLoaded) return;
    EDB.encRulesLoaded = true;
    const mod = Eda.srvRequire<ServerEncountersRulesMod>("data.encounters_generated");
    const exPairs = mod?.EDICT_ROLL_RULES_GEN?.exclusionPairs;
    if (exPairs !== undefined && exPairs.length > 0) {
        EDB.dynamicExclusionMap = EDB.buildExclusionMap(exPairs);
    } else {
        EDB.dynamicExclusionMap = EDB.buildExclusionMap(EDB.fallbackExclusionPairs);
    }
}

// =============================================================================
// E11: METEOR_BULLCHARGE (陨星蛮冲 — open-ground Matador Whiff OR Wall/Prop Crash!)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_bullcharge_exposed extends BaseModifier {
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
        return "magnataur_skewer";
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDB.incomingDmgFuncs();
    }
    GetModifierIncomingDamage_Percentage(): number {
        return Eda.ep("METEOR_BULLCHARGE", "crashVulnPct");
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_bullcharge_motion extends BaseModifierMotionHorizontal {
    private dirX = 1;
    private dirY = 0;
    private maxRange = 725;
    private width = 175;
    private speed = 1100;
    private kbDur = 0.45;
    private packId = 0;
    private startZ = 128;
    private traveled = 0;
    private hitAnyHero = false;
    private hitMap: Record<number, true | undefined> = {};

    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "magnataur_skewer";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return EDB.chargeMotionStates();
    }
    private triggerSelfCrash(me: CDOTA_BaseNPC, cur: Vector): void {
        if (me.IsNull() || !me.IsAlive()) {
            if (!this.IsNull()) {
                this.Destroy();
            }
            return;
        }
        if (Eda.canSpawnEdictFx()) {
            const fx1 = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_mars/mars_spear_impact.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                me,
            );
            ParticleManager.ReleaseParticleIndex(fx1);
            const fx2 = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_dawnbreaker/dawnbreaker_solar_guardian_landing.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(fx2, 0, cur);
            ParticleManager.SetParticleControl(fx2, 1, cur);
            ParticleManager.SetParticleControl(fx2, 2, Vector(280, 1, 1));
            Eda.destroyEdictFxTimed(fx2, 2.15);
        }
        const crashStun = Eda.ep("METEOR_BULLCHARGE", "crashStunSec");
        const crashVulnDur = Eda.ep("METEOR_BULLCHARGE", "crashVulnDurSec");
        Eda.emitEdictSound("Hero_Dawnbreaker.Solar_Guardian.Impact", me);
        me.AddNewModifier(me, undefined, "modifier_stunned", { duration: crashStun });
        modifier_ot_bullcharge_exposed.apply(me, me, undefined, { duration: crashVulnDur });
        if (!this.IsNull()) {
            this.Destroy();
        }
    }
    private hitsAnyShatterProp(nextX: number, nextY: number, hull: number): boolean {
        const props = Eda.getEdictRuntimeState().shatterProps;
        const radSq = (hull + 48) * (hull + 48);
        for (let i = 0; i < props.length; i++) {
            const p = props[i];
            if (p === undefined || p.IsNull() || !p.IsAlive()) continue;
            const pp = p.GetAbsOrigin();
            const dx = nextX - pp.x;
            const dy = nextY - pp.y;
            if (dx * dx + dy * dy <= radSq) return true;
        }
        return false;
    }
    OnCreated(params?: {
        dir_x?: number;
        dir_y?: number;
        range?: number;
        width?: number;
        speed?: number;
        kb_dur?: number;
        pack_id?: number;
    }): void {
        if (!IsServer()) return;
        const p = this.GetParent();
        if (p.IsNull() || !p.IsAlive()) {
            this.Destroy();
            return;
        }
        this.dirX = params?.dir_x ?? 1;
        this.dirY = params?.dir_y ?? 0;
        const dLen = math.sqrt(this.dirX * this.dirX + this.dirY * this.dirY);
        if (dLen > 1e-3) {
            this.dirX /= dLen;
            this.dirY /= dLen;
        } else {
            this.dirX = 1;
            this.dirY = 0;
        }
        this.maxRange = params?.range ?? Eda.ep("METEOR_BULLCHARGE", "maxRange");
        this.width = params?.width ?? Eda.ep("METEOR_BULLCHARGE", "width");
        this.speed = params?.speed ?? Eda.ep("METEOR_BULLCHARGE", "chargeSpeed");
        this.kbDur = params?.kb_dur ?? Eda.ep("METEOR_BULLCHARGE", "hitKbDurSec");
        this.packId = params?.pack_id ?? 0;
        this.startZ = p.GetAbsOrigin().z;
        this.traveled = 0;
        this.hitAnyHero = false;
        this.hitMap = {};
        p.SetForwardVector(Vector(this.dirX, this.dirY, 0));
        if (!this.ApplyHorizontalMotionController()) {
            this.Destroy();
            return;
        }
    }
    UpdateHorizontalMotion(me: CDOTA_BaseNPC, dt: number): void {
        if (!IsServer()) return;
        if (me.IsNull() || !me.IsAlive() || me.IsStunned() || me.IsHexed() || !Eda.isEdictCombatActive()) {
            if (!this.IsNull()) {
                this.Destroy();
            }
            return;
        }
        const step = this.speed * dt;
        const cur = me.GetAbsOrigin();
        const nextX = cur.x + this.dirX * step;
        const nextY = cur.y + this.dirY * step;
        const nextGz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(nextX, nextY, cur.z + 256), me) : cur.z;
        const nextPos = Vector(nextX, nextY, nextGz);

        const hull = me.GetHullRadius();
        const hitObstacle =
            !Eda.isInsideActiveArenaBounds(nextX, nextY, 80) ||
            (GridNav !== undefined && (!GridNav.IsTraversable(nextPos) || GridNav.IsBlocked(nextPos))) ||
            math.abs(nextGz - this.startZ) >= 96 ||
            this.hitsAnyShatterProp(nextX, nextY, hull);
        if (hitObstacle) {
            this.triggerSelfCrash(me, cur);
            return;
        }

        me.SetAbsOrigin(nextPos);
        this.traveled += step;

        const baseDmg = Eda.ep("METEOR_BULLCHARGE", "baseDamage");
        const hpPct = Eda.ep("METEOR_BULLCHARGE", "victimMaxHpPct") * 0.01;
        const enemies = FindUnitsInRadius(
            me.GetTeamNumber(),
            nextPos,
            undefined,
            bullchargeHitRadius(this.width),
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.ANY,
            false,
        );
        for (let i = 0; i < enemies.length; i++) {
            const v = enemies[i];
            if (!Eda.isCombatActiveEdictUnit(v)) continue;
            const vIdx = Soa.uEntIdx(v);
            if (vIdx < 0 || this.hitMap[vIdx] === true) continue;
            this.hitMap[vIdx] = true;
            if (Eda.isEdictActiveHero(v)) {
                this.hitAnyHero = true;
            }
            const dmg = math.min(Eda.ep("METEOR_BULLCHARGE", "damageCap"), baseDmg + v.GetMaxHealth() * hpPct);
            Eda.applyEdictDamageWithFlags(
                me,
                v,
                dmg,
                DamageTypes.PHYSICAL,
                (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                undefined,
                "edict_meteor_bullcharge",
            );
            if (this.IsNull() || me.IsNull() || !me.IsAlive()) {
                return;
            }
            if (Eda.canSpawnEdictFx() && !v.IsNull()) {
                const ifx = ParticleManager.CreateParticle(
                    "particles/units/heroes/hero_mars/mars_spear_impact.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    v,
                );
                ParticleManager.ReleaseParticleIndex(ifx);
            }
            if (!v.IsNull() && v.IsAlive() && !v.IsMagicImmune()) {
                const vPos = v.GetAbsOrigin();
                let kbDirX = vPos.x - cur.x;
                let kbDirY = vPos.y - cur.y;
                const kbLen = math.sqrt(kbDirX * kbDirX + kbDirY * kbDirY);
                if (kbLen > 1e-3) {
                    kbDirX /= kbLen;
                    kbDirY /= kbLen;
                } else {
                    kbDirX = this.dirX;
                    kbDirY = this.dirY;
                }
                let safeKbDist = 0;
                const targetZ = vPos.z;
                for (let stepDist = 35; stepDist <= 210; stepDist += 35) {
                    const px = vPos.x + kbDirX * stepDist;
                    const py = vPos.y + kbDirY * stepDist;
                    if (!Eda.isInsideActiveArenaBounds(px, py, 100)) break;
                    const pGz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(px, py, targetZ + 256), v) : targetZ;
                    if (math.abs(pGz - targetZ) >= 96) break;
                    const pt = Vector(px, py, pGz);
                    if (GridNav !== undefined && (!GridNav.IsTraversable(pt) || GridNav.IsBlocked(pt))) break;
                    safeKbDist = stepDist;
                }
                const kbCenterX = kbLen > 1e-3 ? cur.x : vPos.x - kbDirX * 16;
                const kbCenterY = kbLen > 1e-3 ? cur.y : vPos.y - kbDirY * 16;
                v.AddNewModifier(me, undefined, "modifier_knockback", {
                    center_x: kbCenterX,
                    center_y: kbCenterY,
                    center_z: cur.z,
                    duration: this.kbDur,
                    knockback_duration: this.kbDur,
                    knockback_distance: safeKbDist,
                    knockback_height: safeKbDist > 0 ? 45 : 0,
                    should_stun: 1,
                });
            }
        }

        if (this.IsNull() || me.IsNull() || !me.IsAlive()) {
            return;
        }
        if (this.traveled >= this.maxRange) {
            // Open-ground Matador Whiff: sidestepping so 0 heroes are struck triggers skid crash!
            if (!this.hitAnyHero) {
                this.triggerSelfCrash(me, nextPos);
                return;
            }
            if (!this.IsNull()) {
                this.Destroy();
            }
        }
    }
    OnHorizontalMotionInterrupted(): void {
        if (IsServer()) {
            this.Destroy();
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        const me = this.GetParent();
        const myIdx = Soa.uEntIdx(me);
        const rt = Eda.getEdictRuntimeState();
        if (rt.packActiveBullchargerByPack[this.packId] === myIdx) {
            rt.packActiveBullchargerByPack[this.packId] = undefined;
        }
        if (me !== undefined && !me.IsNull()) {
            me.RemoveHorizontalMotionController(this);
            if (me.IsAlive()) {
                FindClearSpaceForUnit(me, me.GetAbsOrigin(), true);
            }
        }
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_meteor_bullcharge extends BaseModifier {
    private packId = 0;
    private nextChargeAt = 0;
    private telegraphUntil = -10;
    private lockDirX = 1;
    private lockDirY = 0;
    private lockedRange = 650;
    private corridorPfx?: ParticleID;
    private endpointPfx?: ParticleID;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "magnataur_skewer";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return this.GetStackCount() > 0 ? EDB.telegraphStates() : EDB.emptyStates;
    }
    private clearTelegraphPfx(): void {
        this.corridorPfx = destroyAndClearParticle(this.corridorPfx);
        this.endpointPfx = destroyAndClearParticle(this.endpointPfx);
    }
    private releasePackLock(): void {
        const myIdx = Soa.uEntIdx(this.GetParent());
        const rt = Eda.getEdictRuntimeState();
        if (rt.packActiveBullchargerByPack[this.packId] === myIdx) {
            rt.packActiveBullchargerByPack[this.packId] = undefined;
        }
    }
    private isPackLockBusy(myIdx: number): boolean {
        const rt = Eda.getEdictRuntimeState();
        const holder = rt.packActiveBullchargerByPack[this.packId];
        if (holder === undefined || holder === myIdx) return false;
        const ent = EntIndexToHScript(holder as EntityIndex) as CDOTA_BaseNPC | undefined;
        if (ent === undefined || ent.IsNull() || !ent.IsAlive()) {
            rt.packActiveBullchargerByPack[this.packId] = undefined;
            return false;
        }
        if (ent.HasModifier(modifier_ot_bullcharge_motion.name)) return true;
        const holderMod = ent.FindModifierByName(modifier_ot_meteor_bullcharge.name) as
            | modifier_ot_meteor_bullcharge
            | undefined;
        if (holderMod !== undefined && !holderMod.IsNull() && holderMod.GetStackCount() > 0) {
            return true;
        }
        rt.packActiveBullchargerByPack[this.packId] = undefined;
        return false;
    }
    private cancelTelegraph(): void {
        this.SetStackCount(0);
        this.clearTelegraphPfx();
        this.releasePackLock();
        const myIdx = Soa.uEntIdx(this.GetParent());
        if (myIdx >= 0) {
            UnitStateSoA.castPhaseUntil[myIdx] = 0;
        }
    }
    OnCreated(params?: { pack_id?: number }): void {
        if (!IsServer()) return;
        this.packId = params?.pack_id ?? 0;
        this.nextChargeAt = GameRules.GetGameTime() + 4.0;
        this.telegraphUntil = -10;
        this.lockedRange = Eda.ep("METEOR_BULLCHARGE", "maxRange");
        this.SetStackCount(0);
        this.StartIntervalThink(0.10);
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) {
            this.cancelTelegraph();
            this.StartIntervalThink(-1);
            return;
        }
        const now = GameRules.GetGameTime();
        if (!Eda.isEdictCombatActive() || Eda.isSuppressedByDormantOrPatrol(parent)) {
            if (this.GetStackCount() > 0) this.cancelTelegraph();
            return;
        }

        const maxRange = Eda.ep("METEOR_BULLCHARGE", "maxRange");
        const overshoot = Eda.ep("METEOR_BULLCHARGE", "overshootDist");
        const width = Eda.ep("METEOR_BULLCHARGE", "width");
        const speed = Eda.ep("METEOR_BULLCHARGE", "chargeSpeed");
        const windupSec = Eda.ep("METEOR_BULLCHARGE", "windupSec");
        const cdSec = Eda.ep("METEOR_BULLCHARGE", "cooldownSec");
        const kbDur = Eda.ep("METEOR_BULLCHARGE", "hitKbDurSec");

        if (this.GetStackCount() > 0) {
            if (parent.IsStunned() || parent.IsHexed()) {
                this.cancelTelegraph();
                this.nextChargeAt = now + 4.5;
                return;
            }
            if (now < this.telegraphUntil) {
                parent.SetForwardVector(Vector(this.lockDirX, this.lockDirY, 0));
                return;
            }
            this.SetStackCount(0);
            this.clearTelegraphPfx();
            const finishIdx = Soa.uEntIdx(parent);
            if (finishIdx >= 0) {
                UnitStateSoA.castPhaseUntil[finishIdx] = 0;
            }
            this.nextChargeAt = now + cdSec;
            Eda.getEdictRuntimeState().packNextBullchargeAt[this.packId] =
                now + Eda.ep("METEOR_BULLCHARGE", "packRelayIcdSec");
            modifier_ot_bullcharge_motion.apply(parent, parent, undefined, {
                dir_x: this.lockDirX,
                dir_y: this.lockDirY,
                range: this.lockedRange,
                width,
                speed,
                kb_dur: kbDur,
                pack_id: this.packId,
                duration: this.lockedRange / speed + 0.35,
            });
            return;
        }

        if (now < this.nextChargeAt) return;
        if (
            parent.HasModifier(modifier_ot_bullcharge_motion.name) ||
            parent.IsStunned() ||
            parent.IsHexed() ||
            Eda.isRootedOrTethered(parent) ||
            parent.IsCurrentlyHorizontalMotionControlled()
        ) {
            return;
        }
        const myIdx = Soa.uEntIdx(parent);
        if (myIdx < 0 || this.isPackLockBusy(myIdx)) return;
        if (!Soa.isTrueLeaderOrBoss(parent)) {
            const packReadyAt = Eda.getEdictRuntimeState().packNextBullchargeAt[this.packId] ?? 0;
            if (now < packReadyAt) return;
        }
        if (Eda.isPrepEliteActiveAggroBlocked(parent)) return;

        const pos = parent.GetAbsOrigin();
        const foes = FindUnitsInRadius(
            parent.GetTeamNumber(),
            pos,
            undefined,
            maxRange + 150,
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.CLOSEST,
            false,
        );
        let tgt: CDOTA_BaseNPC | undefined;
        for (let i = 0; i < foes.length; i++) {
            const f = foes[i];
            if (!Eda.isCombatActiveEdictUnit(f)) continue;
            if (Eda.isEdictActiveHero(f)) {
                tgt = f;
                break;
            }
            if (tgt === undefined) tgt = f;
        }
        if (tgt === undefined) return;

        const tp = tgt.GetAbsOrigin();
        const dx = tp.x - pos.x;
        const dy = tp.y - pos.y;
        const dLen = math.sqrt(dx * dx + dy * dy);
        if (dLen < 120) return;

        this.lockDirX = dx / dLen;
        this.lockDirY = dy / dLen;
        this.lockedRange = math.min(maxRange, math.max(300, dLen + overshoot));
        this.telegraphUntil = now + windupSec;
        this.SetStackCount(1);
        Eda.getEdictRuntimeState().packActiveBullchargerByPack[this.packId] = myIdx;
        UnitStateSoA.castPhaseUntil[myIdx] = now + windupSec + 0.05;
        parent.Stop();
        parent.SetForwardVector(Vector(this.lockDirX, this.lockDirY, 0));

        const midPos = Vector(
            pos.x + this.lockDirX * (this.lockedRange * 0.5),
            pos.y + this.lockDirY * (this.lockedRange * 0.5),
            pos.z,
        );
        const endX = pos.x + this.lockDirX * this.lockedRange;
        const endY = pos.y + this.lockDirY * this.lockedRange;
        const endGz = GetGroundHeight !== undefined ? GetGroundHeight(Vector(endX, endY, pos.z + 256), parent) : pos.z;
        const endPos = Vector(endX, endY, endGz);
        const halfW = bullchargeHitRadius(width);
        this.clearTelegraphPfx();
        this.corridorPfx = Eda.createLinearCorridorPfx(pos, endPos, halfW, Vector(255, 96, 45));
        this.endpointPfx = createMeteorWarning(endPos, halfW, windupSec, Vector(255, 96, 45));

        Eda.registerEdictTelegraphHazard(
            parent,
            parent.GetTeamNumber(),
            2,
            midPos.x,
            midPos.y,
            halfW,
            this.lockedRange,
            this.telegraphUntil,
            EDICT_PARAMS_GEN.METEOR_BULLCHARGE.estimatedBonus,
            true,
            false,
        );
        Eda.emitEdictSound("DOTA_Item.MedallionOfCourage.Activate", parent);
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.clearTelegraphPfx();
        this.releasePackLock();
        const myIdx = Soa.uEntIdx(this.GetParent());
        if (myIdx >= 0) {
            UnitStateSoA.castPhaseUntil[myIdx] = 0;
        }
    }
}

// =============================================================================
// B02: ASTRAL_PRISM (星界棱镜 — Dynamic Prism Clones, Searing Beams & Shatter Stun)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_mirror_exposed extends BaseModifier {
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
        return "arc_warden_tempest_double";
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDB.incomingDmgFuncs();
    }
    GetModifierIncomingDamage_Percentage(): number {
        return Eda.ep("ASTRAL_PRISM", "exposedVulnPct");
    }
}

/** Legacy-compatible mirror shield preserved for R34 Sovereign Phase-2 `phase2Clone` tether. */
@registerModifier(MOD_FILE)
export class modifier_ot_mirror_shield extends BaseModifier {
    private shieldPfx?: ParticleID;

    IsHidden(): boolean {
        return this.GetStackCount() <= 0;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "medusa_mana_shield";
    }
    public AddMirrorLink(): void {
        if (!IsServer()) return;
        const prev = this.GetStackCount();
        this.SetStackCount(prev + 1);
        if (prev === 0 && this.shieldPfx === undefined) {
            this.shieldPfx = ParticleManager.CreateParticle(
                "particles/econ/items/medusa/medusa_daughters/medusa_daughters_mana_shield.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                this.GetParent(),
            );
            ParticleManager.SetParticleControl(this.shieldPfx, 1, Vector(135, 0, 0));
        }
    }
    public RemoveMirrorLink(): void {
        if (!IsServer()) return;
        const prev = this.GetStackCount();
        if (prev <= 0) return;
        const next = prev - 1;
        this.SetStackCount(next);
        if (next === 0) {
            this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
            const parent = this.GetParent();
            if (!parent.IsNull() && parent.IsAlive() && Eda.isEdictCombatActive()) {
                if (Eda.canSpawnEdictFx()) {
                    const sfx = ParticleManager.CreateParticle(
                        "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield_explosion.vpcf",
                        ParticleAttachment.ABSORIGIN_FOLLOW,
                        parent,
                    );
                    ParticleManager.ReleaseParticleIndex(sfx);
                }
                Eda.emitEdictSound("Item.LotusOrb.Destroy", parent);
                modifier_ot_mirror_exposed.apply(parent, parent, undefined, {
                    duration: Eda.ep("ASTRAL_PRISM", "exposedDurSec"),
                });
            }
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_astral_prism extends BaseModifier {
    private trackedDrEntIdx = -1;
    private isFieldOwner = false;
    private unlockedWaves = 0;
    private usedWaves = 0;
    private nextRepeatAt = 0;
    private waveSpawnedAt = -99;
    private waveTotalSpawned = 0;
    private waveKilledCount = 0;
    private liveClones: CDOTA_BaseNPC[] = [];
    private beamDamage?: LuaMap<CDOTA_BaseNPC, number>;
    private beamHitAt?: LuaMap<CDOTA_BaseNPC, number>;
    private shieldPfx?: ParticleID;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "arc_warden_tempest_double";
    }
    private syncShieldVisual(parent: CDOTA_BaseNPC): void {
        Eda.pruneNpcList(this.liveClones, true);
        const cnt = this.liveClones.length;
        if (cnt === 0) {
            this.beamDamage = undefined;
            this.beamHitAt = undefined;
        }
        this.SetStackCount(cnt);
        if (cnt > 0 && this.shieldPfx === undefined) {
            this.shieldPfx = ParticleManager.CreateParticle(
                "particles/econ/items/medusa/medusa_daughters/medusa_daughters_mana_shield.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                parent,
            );
            ParticleManager.SetParticleControl(this.shieldPfx, 1, Vector(135, 0, 0));
        } else if (cnt === 0) {
            this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
        }
    }
    public OnPrismCloneKilled(clone: CDOTA_BaseNPC): void {
        if (!IsServer()) return;
        let w = 0;
        for (let i = 0; i < this.liveClones.length; i++) {
            const c = this.liveClones[i];
            if (c !== undefined && c !== clone && !c.IsNull() && c.IsAlive()) {
                this.liveClones[w] = c;
                w += 1;
            }
        }
        this.liveClones.length = w;
        this.waveKilledCount += 1;
        const parent = this.GetParent();
        this.syncShieldVisual(parent);
        if (
            this.liveClones.length === 0 &&
            this.waveTotalSpawned > 0 &&
            this.waveKilledCount >= this.waveTotalSpawned &&
            !parent.IsNull() &&
            parent.IsAlive() &&
            Eda.isEdictCombatActive()
        ) {
            const now = GameRules.GetGameTime();
            const winSec = Eda.ep("ASTRAL_PRISM", "shatterWindowSec");
            if (now - this.waveSpawnedAt <= winSec) {
                const stunSec = Eda.ep("ASTRAL_PRISM", "shatterStunSec");
                const expDur = Eda.ep("ASTRAL_PRISM", "exposedDurSec");
                if (stunSec > 0) {
                    parent.AddNewModifier(parent, undefined, "modifier_stunned", { duration: stunSec });
                }
                modifier_ot_mirror_exposed.apply(parent, parent, undefined, { duration: expDur });
                if (Eda.canSpawnEdictFx()) {
                    const sfx = ParticleManager.CreateParticle(
                        "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield_explosion.vpcf",
                        ParticleAttachment.ABSORIGIN_FOLLOW,
                        parent,
                    );
                    ParticleManager.ReleaseParticleIndex(sfx);
                }
                Eda.emitEdictSound("Item.LotusOrb.Destroy", parent);
            }
            this.waveTotalSpawned = 0;
        }
    }
    private spawnCloneWave(parent: CDOTA_BaseNPC, now: number): void {
        const rt = Eda.getEdictRuntimeState();
        Eda.pruneNpcList(rt.prismClones, true);
        const maxGlobal = Eda.ep("ASTRAL_PRISM", "maxConcurrentClones");
        const desired = Eda.ep("ASTRAL_PRISM", "cloneCount");
        const toSpawn = math.min(desired, maxGlobal - rt.prismClones.length);
        if (toSpawn <= 0) return;

        const hpPct = Eda.ep("ASTRAL_PRISM", "cloneHpPct") * 0.01;
        const atkPct = Eda.ep("ASTRAL_PRISM", "cloneAtkPct") * 0.01;
        const pPos = parent.GetAbsOrigin();
        const unitName = parent.GetUnitName();
        const hero = parent.IsRealHero();
        const clHp = hero ? 0 : math.max(Eda.ep("ASTRAL_PRISM", "cloneMinHp"), parent.GetMaxHealth() * hpPct);
        const atk = hero ? 0 : math.max(Eda.ep("ASTRAL_PRISM", "cloneMinAttack"), parent.GetAverageTrueAttackDamage(undefined) * atkPct);
        const armor = hero ? 0 : parent.GetPhysicalArmorBaseValue();
        const gm = Eda.getGameModeHost();
        const fwd = parent.GetForwardVector();
        const perpX = -fwd.y;
        const perpY = fwd.x;
        let spawned = 0;

        for (let k = 0; k < toSpawn; k++) {
            const side = k % 2 === 0 ? 1 : -1;
            const spawnPos = Eda.findWalkableArenaPos(pPos, perpX * side, perpY * side, 280, parent, 140);
            let clone: CDOTA_BaseNPC | undefined;
            if (hero) {
                if (gm !== undefined) gm.spawningManagedExtraDepth = (gm.spawningManagedExtraDepth ?? 0) + 1;
                const illuList = CreateIllusions(
                    parent,
                    parent as CDOTA_BaseNPC_Hero,
                    {
                        outgoing_damage: atkPct * 100 - 100,
                        incoming_damage: math.max(0, (1.0 / math.max(0.05, hpPct) - 1.0) * 100),
                        duration: 90,
                    } as CreateIllusionsModifierKeys,
                    1,
                    72,
                    false,
                    true,
                );
                if (gm !== undefined) gm.spawningManagedExtraDepth = math.max(0, (gm.spawningManagedExtraDepth ?? 1) - 1);
                if (illuList !== undefined && illuList.length > 0) {
                    clone = illuList[0];
                }
                if (clone === undefined || clone.IsNull()) continue;

                const clIdx = Soa.uEntIdx(clone);
                clone.SetAbsOrigin(spawnPos);
                FindClearSpaceForUnit(clone, spawnPos, true);
                clone.SetHealth(clone.GetMaxHealth());
                clone.SetMinimumGoldBounty(0);
                clone.SetMaximumGoldBounty(0);
                clone.SetDeathXP(0);
                clone.SetIdleAcquire(true);
                clone.SetAcquisitionRange(1200);
                Soa.setEntFlag2(clone, UnitFlag2.STRONG_ILLUSION, true);
                if (clIdx >= 0) {
                    Soa.clearUnitFlag(clIdx, UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_CAPTAIN);
                    Soa.setUnitFlag(clIdx, UnitFlag.IS_HERO_CREEP);
                }
                Eda.dressAndRegisterPrismClone(clone, parent);
            } else {
                if (gm !== undefined) gm.spawningManagedExtraDepth = (gm.spawningManagedExtraDepth ?? 0) + 1;
                clone = CreateUnitByName(unitName, spawnPos, false, undefined, undefined, parent.GetTeamNumber());
                if (gm !== undefined) gm.spawningManagedExtraDepth = math.max(0, (gm.spawningManagedExtraDepth ?? 1) - 1);
                if (clone === undefined || clone.IsNull()) continue;

                clone.SetMinimumGoldBounty(0);
                clone.SetMaximumGoldBounty(0);
                clone.SetDeathXP(0);
                clone.SetIdleAcquire(true);
                clone.SetAcquisitionRange(1200);
                Soa.setEntFlag2(clone, UnitFlag2.STRONG_ILLUSION, true);
                validateProjectedHealth(clHp, "prism clone health");
                validateProjectedAttack(atk, "prism clone damage");
                clone.SetBaseMaxHealth(clHp);
                clone.SetMaxHealth(clHp);
                clone.SetHealth(clHp);
                clone.SetBaseDamageMin(atk);
                clone.SetBaseDamageMax(atk);
                clone.SetPhysicalArmorBaseValue(armor);
                FindClearSpaceForUnit(clone, spawnPos, true);
                Eda.dressAndRegisterPrismClone(clone, parent);
            }

            gm?.damageHub.RegisterUnit({ unit: clone, team: parent.GetTeamNumber(), statKey: "", grantAttackMana: false });
            modifier_ot_mirror_tether.apply(clone, parent, undefined, { from_prism: 1 });
            if (Eda.canSpawnEdictFx()) {
                const sfx = ParticleManager.CreateParticle(
                    "particles/econ/items/spectre/spectre_arcana/spectre_arcana_illusion_created_v2.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    clone,
                );
                ParticleManager.ReleaseParticleIndex(sfx);
            }
            this.liveClones.push(clone);
            rt.prismClones.push(clone);
            spawned += 1;
        }
        if (spawned > 0) {
            if (this.usedWaves < this.unlockedWaves) this.usedWaves++;
            this.waveSpawnedAt = now;
            this.waveTotalSpawned = spawned;
            this.waveKilledCount = 0;
            this.nextRepeatAt = now + EDICT_PARAMS_GEN.ASTRAL_PRISM.repeatIntervalSec;
            this.syncShieldVisual(parent);
        }
    }
    private despawnAllClones(): void {
        for (let i = 0; i < this.liveClones.length; i++) {
            const c = this.liveClones[i];
            if (c !== undefined && !c.IsNull()) {
                c.RemoveModifierByName(modifier_ot_mirror_tether.name);
                if (!c.IsNull()) {
                    c.AddNoDraw();
                    Soa.safeRemoveManagedNpc(c);
                }
            }
        }
        this.liveClones.length = 0;
        this.beamDamage = undefined;
        this.beamHitAt = undefined;
    }
    rebindHubSubscriptions(): void {
        if (!IsServer() || this.unlockedWaves >= 2) return;
        Eda.getServerEventHub()?.subscribeTarget(this.GetParent(), "ON_TAKEDAMAGE", this, this.onDamage, true);
    }
    private onDamage(event: ModifierInstanceEvent): void {
        if (!IsServer() || event.unit !== this.GetParent()) return;
        // A single hit can unlock both waves. Field ownership and surviving
        // clones still delay delivery, and healing cannot cancel a queued wave.
        const hpPct = event.unit.GetHealth() * 100 / math.max(1, event.unit.GetMaxHealth());
        const prism = EDICT_PARAMS_GEN.ASTRAL_PRISM;
        if (hpPct <= prism.triggerHpPct2) {
            this.unlockedWaves = 2;
            Eda.getServerEventHub()?.unsubscribeMod(event.unit, this);
        } else if (hpPct <= prism.triggerHpPct1) {
            this.unlockedWaves = 1;
        }
    }
    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        this.trackedDrEntIdx = Soa.uEntIdx(parent);
        this.isFieldOwner = false;
        this.unlockedWaves = 0;
        this.usedWaves = 0;
        this.rebindHubSubscriptions();
        this.nextRepeatAt = 0;
        this.waveSpawnedAt = -99;
        this.waveTotalSpawned = 0;
        this.waveKilledCount = 0;
        this.liveClones = [];
        this.SetStackCount(0);
        this.StartIntervalThink(0.20);
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) {
            this.despawnAllClones();
            this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
            Eda.releaseArenaFieldSlot("ASTRAL_PRISM", this.trackedDrEntIdx);
            this.isFieldOwner = false;
            this.StartIntervalThink(-1);
            return;
        }
        if (
            !Eda.isEdictCombatActive() ||
            Eda.isSuppressedByDormantOrPatrol(parent) ||
            Eda.isPrepEliteActiveAggroBlocked(parent)
        ) {
            if (this.isFieldOwner) {
                Eda.releaseArenaFieldSlot("ASTRAL_PRISM", this.trackedDrEntIdx);
                this.isFieldOwner = false;
            }
            return;
        }
        const owns = Eda.tryClaimArenaFieldSlot(
            "ASTRAL_PRISM",
            this.trackedDrEntIdx,
            1,
            modifier_ot_astral_prism.name,
        );
        if (!owns) {
            if (this.isFieldOwner) {
                this.isFieldOwner = false;
                this.despawnAllClones();
                this.syncShieldVisual(parent);
            }
            return;
        }
        this.isFieldOwner = true;
        this.syncShieldVisual(parent);
        const now = GameRules.GetGameTime();

        if (this.liveClones.length > 0) {
            const pPos = parent.GetAbsOrigin();
            const beam = EDICT_PARAMS_GEN.ASTRAL_PRISM;
            const amounts = (this.beamDamage ??= new LuaMap<CDOTA_BaseNPC, number>());
            const hitAt = (this.beamHitAt ??= new LuaMap<CDOTA_BaseNPC, number>());
            for (let i = 0; i < this.liveClones.length; i++) {
                const c = this.liveClones[i];
                if (c === undefined || c.IsNull() || !c.IsAlive()) continue;
                const hit = FindUnitsInLine(
                    parent.GetTeamNumber(),
                    pPos,
                    c.GetAbsOrigin(),
                    undefined,
                    beam.beamWidth * 0.5,
                    UnitTargetTeam.ENEMY,
                    UnitTargetType.HERO + UnitTargetType.BASIC,
                    UnitTargetFlags.NONE,
                );
                for (let j = 0; j < hit.length; j++) {
                    const v = hit[j];
                    if (!Eda.isCombatActiveEdictUnit(v)) continue;
                    if (hitAt.get(v) === now) continue;
                    hitAt.set(v, now);
                    const tickDmg = Eda.pulseDamage(amounts, v, beam.beamBaseDps, beam.beamMaxHpPctDps, 0.20);
                    Eda.applyEdictDamageWithFlags(
                        parent,
                        v,
                        tickDmg,
                        DamageTypes.MAGICAL,
                        (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                        undefined,
                        "edict_astral_prism",
                    );
                }
            }
            return;
        }

        if (this.unlockedWaves > this.usedWaves || (this.usedWaves > 0 && now >= this.nextRepeatAt)) {
            this.spawnCloneWave(parent, now);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        Eda.getServerEventHub()?.unsubscribeMod(this.GetParent(), this);
        this.StartIntervalThink(-1);
        this.despawnAllClones();
        const idx = this.trackedDrEntIdx >= 0 ? this.trackedDrEntIdx : Soa.uEntIdx(this.GetParent());
        Eda.releaseArenaFieldSlot("ASTRAL_PRISM", idx);
        this.trackedDrEntIdx = -1;
        this.isFieldOwner = false;
        this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mirror_tether extends BaseModifier {
    private tetherPfx?: ParticleID;
    private linkedCaptain?: CDOTA_BaseNPC;
    private linkedToPrism = false;
    private despawningClone = false;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetTexture(): string {
        return "wisp_tether";
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_terrorblade_reflection.vpcf";
    }
    StatusEffectPriority(): number {
        return 10;
    }
    OnCreated(params?: { from_prism?: number }): void {
        if (!IsServer()) return;
        this.despawningClone = false;
        this.linkedToPrism = false;
        const parent = this.GetParent();
        const caster = this.GetCaster();
        if (caster !== undefined && !caster.IsNull() && caster !== parent && caster.IsAlive()) {
            this.linkedCaptain = caster;
            this.tetherPfx = ParticleManager.CreateParticle(
                "particles/econ/items/wisp/wisp_tether_ti7.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                parent,
            );
            Eda.setPfxControlEntHitloc(this.tetherPfx, 0, parent);
            Eda.setPfxControlEntHitloc(this.tetherPfx, 1, caster);

            if (params?.from_prism === 1) {
                this.linkedToPrism = true;
            } else {
                let shield = caster.FindModifierByName(modifier_ot_mirror_shield.name) as
                    | modifier_ot_mirror_shield
                    | undefined;
                if (shield === undefined) {
                    shield = modifier_ot_mirror_shield.apply(caster, parent, undefined, {}) as
                        | modifier_ot_mirror_shield
                        | undefined;
                }
                if (shield !== undefined) {
                    shield.AddMirrorLink();
                }
            }
            const hub = Eda.getServerEventHub();
            if (hub !== undefined) {
                hub.subscribeTarget(parent, "ON_DEATH", this, this.onCloneDeath);
                hub.subscribeTarget(caster, "ON_DEATH", this, this.onCaptainDeath);
            }
        }
    }
    private ReleaseTether(cloneWasKilled: boolean): void {
        this.tetherPfx = destroyAndClearParticle(this.tetherPfx);
        const cap = this.linkedCaptain;
        this.linkedCaptain = undefined;
        if (cap !== undefined && !cap.IsNull()) {
            if (this.linkedToPrism) {
                if (cloneWasKilled) {
                    const prism = cap.FindModifierByName(modifier_ot_astral_prism.name) as
                        | modifier_ot_astral_prism
                        | undefined;
                    if (prism !== undefined && !prism.IsNull()) {
                        prism.OnPrismCloneKilled(this.GetParent());
                    }
                }
            } else {
                const shield = cap.FindModifierByName(modifier_ot_mirror_shield.name) as
                    | modifier_ot_mirror_shield
                    | undefined;
                if (shield !== undefined && !shield.IsNull()) {
                    shield.RemoveMirrorLink();
                }
            }
            const hub = Eda.getServerEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(cap, this);
            }
        }
    }
    private onCloneDeath(params: ModifierInstanceEvent): void {
        if (IsServer() && params.unit === this.GetParent()) {
            this.ReleaseTether(true);
        }
    }
    private onCaptainDeath(params: ModifierInstanceEvent): void {
        if (!IsServer() || this.despawningClone) return;
        const cap = this.linkedCaptain;
        if (cap === undefined || params.unit !== cap) return;
        const parent = this.GetParent();
        this.ReleaseTether(false);
        if (parent === undefined || parent.IsNull() || !parent.IsAlive()) return;
        this.despawningClone = true;
        if (Eda.canSpawnEdictFx()) {
            const sfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield_explosion.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(sfx, 0, parent.GetAbsOrigin());
            ParticleManager.ReleaseParticleIndex(sfx);
        }
        parent.AddNoDraw();
        if (!this.IsNull()) {
            this.Destroy();
        }
        if (!parent.IsNull()) {
            Soa.safeRemoveManagedNpc(parent);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.ReleaseTether(false);
        const hub = Eda.getServerEventHub();
        if (hub !== undefined) {
            hub.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// =============================================================================
// B04: BLOOD_LEDGER (血债法庭 — 50% Escrow + 8% Burst OR 4-pip EP002 Chalice -> Barrier!)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_blood_debt_barrier extends Eda.EncounterBarrier {
    private shieldPfx?: ParticleID;

    IsHidden(): boolean {
        return this.amount <= 0;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "oracle_false_promise";
    }
    override OnCreated(): void {
        if (!IsServer()) return;
        super.OnCreated();
        this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
        this.shieldPfx = ParticleManager.CreateParticle(
            "particles/items2_fx/pavise_friend.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            this.GetParent(),
        );
    }
    OnDestroy(): void {
        super.OnDestroy();
        if (!IsServer()) return;
        this.shieldPfx = destroyAndClearParticle(this.shieldPfx);
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDB.incomingConstFuncs();
    }
    GetModifierIncomingDamageConstant(event?: ModifierAttackEvent): number {
        if (!IsServer()) {
            const cur = math.max(0, this.amount);
            if ((event as { report_max?: boolean | number } | undefined)?.report_max) {
                return math.max(cur, this.maximumAmount);
            }
            return cur;
        }
        if (event === undefined) return 0;
        if ((Eda.getBridgedIncomingDmgFlags(event.damage_flags) & DamageFlag.HPLOSS) !== 0) return 0;
        const stack = this.amount;
        const dmg = event.damage ?? 0;
        if (stack <= 0 || dmg <= 0) return 0;
        const absorbed = math.min(stack, dmg);
        const next = stack - absorbed;
        if (next <= 0) {
            this.setAmount(0);
            this.Destroy();
        } else {
            this.setAmount(next);
        }
        return -absorbed;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_blood_debt_debuff extends UnitAmountModifier {
    private debtByCarrier: Record<number, number | undefined> = {};
    private ticksLeft = 10;
    private tickSec = 0.5;
    private durationSec = 5.0;
    private debtPfx?: ParticleID;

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
        return "oracle_false_promise";
    }
    private recomputeTotalDebt(): number {
        let total = 0;
        for (const [, val] of pairs(this.debtByCarrier)) {
            if (val !== undefined && val > 0) total += val;
        }
        return total;
    }
    override OnCreated(): void {
        if (!IsServer()) return;
        super.OnCreated();
        this.tickSec = math.max(0.1, Eda.ep("BLOOD_LEDGER", "tickSec"));
        this.durationSec = math.max(this.tickSec, Eda.ep("BLOOD_LEDGER", "durationSec"));
        this.debtByCarrier = {};
        this.ticksLeft = math.max(1, math.floor(this.durationSec / this.tickSec + 0.5));
        const parent = this.GetParent();
        const vIdx = Soa.uEntIdx(parent);
        if (vIdx >= 0) {
            Eda.getEdictRuntimeState().bloodDebtVictims[vIdx] = parent;
        }
        this.debtPfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_oracle/oracle_false_promise.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
        this.StartIntervalThink(this.tickSec);
    }
    public AddDebt(carrier: CDOTA_BaseNPC, amount: number): void {
        if (!IsServer() || amount <= 0) return;
        const cIdx = Soa.uEntIdx(carrier);
        if (cIdx < 0) return;
        this.tickSec = math.max(0.1, Eda.ep("BLOOD_LEDGER", "tickSec"));
        this.durationSec = math.max(this.tickSec, Eda.ep("BLOOD_LEDGER", "durationSec"));
        this.debtByCarrier[cIdx] = (this.debtByCarrier[cIdx] ?? 0) + amount;
        this.ticksLeft = math.max(1, math.floor(this.durationSec / this.tickSec + 0.5));
        const total = this.recomputeTotalDebt();
        this.setAmount(total);
        this.SetDuration(this.durationSec + this.tickSec, true);
    }
    public HasCarrierSlice(cIdx: number): boolean {
        return (this.debtByCarrier[cIdx] ?? 0) > 0;
    }
    public HasAnyDebt(): boolean {
        return this.recomputeTotalDebt() > 0;
    }
    public ConsumeCarrierSlice(cIdx: number): number {
        if (!IsServer()) return 0;
        const purged = this.debtByCarrier[cIdx] ?? 0;
        if (purged <= 0) return 0;
        this.debtByCarrier[cIdx] = undefined;
        const total = this.recomputeTotalDebt();
        if (total <= 0) {
            this.setAmount(0);
            this.Destroy();
        } else {
            this.setAmount(total);
        }
        return purged;
    }
    public ConsumeAllDebt(): number {
        if (!IsServer()) return 0;
        const purged = this.recomputeTotalDebt();
        this.debtByCarrier = {};
        this.setAmount(0);
        if (!this.IsNull()) {
            this.Destroy();
        }
        return purged > 0 ? purged : 0;
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        const vIdx = Soa.uEntIdx(parent);
        if (
            !Eda.isEdictCombatActive() ||
            parent.IsNull() ||
            !parent.IsAlive() ||
            vIdx < 0 ||
            Soa.hasUnitFlag(vIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED) ||
            (UnitStateSoA.peaceStandbyCount[vIdx] ?? 0) > 0
        ) {
            this.Destroy();
            return;
        }
        const rt = Eda.getEdictRuntimeState();
        const frac = this.ticksLeft <= 1 ? 1.0 : 1.0 / this.ticksLeft;
        let didTick = false;
        let remainingTotal = 0;
        const tickCarriers: CDOTA_BaseNPC[] = [];
        const tickChunks: number[] = [];

        for (const [k, rawSlice] of pairs(this.debtByCarrier)) {
            const cIdx = k as number;
            const slice = rawSlice ?? 0;
            if (slice <= 0) {
                this.debtByCarrier[cIdx] = undefined;
                continue;
            }
            const carrier = rt.bloodLedgerCarriers[cIdx];
            if (carrier === undefined || carrier.IsNull() || !carrier.IsAlive()) {
                this.debtByCarrier[cIdx] = undefined;
                continue;
            }
            const chunk = slice * frac;
            const nextSlice = math.max(0, slice - chunk);
            this.debtByCarrier[cIdx] = nextSlice > 0 ? nextSlice : undefined;
            if (nextSlice > 0) remainingTotal += nextSlice;
            tickCarriers.push(carrier);
            tickChunks.push(chunk);
            didTick = true;
        }

        if (!didTick) {
            this.setAmount(0);
            this.Destroy();
            return;
        }

        this.ticksLeft = math.max(0, this.ticksLeft - 1);
        this.setAmount(remainingTotal);

        let dealtAny = false;
        for (let i = 0; i < tickCarriers.length; i++) {
            if (parent.IsNull() || !parent.IsAlive() || this.IsNull()) break;
            const c = tickCarriers[i];
            if (c.IsNull()) continue;
            const dealt = Eda.applyEdictDamageWithFlags(
                c,
                parent,
                tickChunks[i],
                DamageTypes.PURE,
                (DamageFlag.HPLOSS |
                    DamageFlag.NO_SPELL_AMPLIFICATION |
                    DamageFlag.NO_SPELL_LIFESTEAL |
                    DamageFlag.NO_DIRECTOR_EVENT) as DamageFlag,
                undefined,
                "edict_blood_ledger",
            );
            if (dealt > 0) dealtAny = true;
        }

        if (this.IsNull()) return;
        if (dealtAny && !parent.IsNull() && parent.IsAlive() && Eda.canSpawnEdictFx()) {
            const dfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_oracle/oracle_false_promise_dmg.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                parent,
            );
            ParticleManager.ReleaseParticleIndex(dfx);
        }
        const postTotal = this.recomputeTotalDebt();
        if (postTotal <= 0 || this.ticksLeft <= 0) {
            this.setAmount(0);
            this.Destroy();
        } else {
            this.setAmount(postTotal);
        }
    }
    OnDestroy(): void {
        super.OnDestroy();
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.debtByCarrier = {};
        this.debtPfx = destroyAndClearParticle(this.debtPfx);
        const vIdx = Soa.uEntIdx(this.GetParent());
        if (vIdx >= 0) {
            const rt = Eda.getEdictRuntimeState();
            if (rt.bloodDebtVictims[vIdx] === this.GetParent()) {
                rt.bloodDebtVictims[vIdx] = undefined;
            }
        }
    }
}

function enqueueBloodLedgerDebtImpl(attacker: CDOTA_BaseNPC, victim: CDOTA_BaseNPC, deferredDmg: number): void {
    if (!IsServer() || deferredDmg <= 0 || !Eda.isEdictCombatActive()) return;
    if (attacker.IsNull() || !attacker.IsAlive() || victim.IsNull() || !victim.IsAlive()) return;
    const vIdx = Soa.uEntIdx(victim);
    if (vIdx < 0 || Soa.hasUnitFlag(vIdx, UnitFlag.DEFEATED | UnitFlag.BANISHED)) return;
    let mod = victim.FindModifierByName(modifier_ot_blood_debt_debuff.name) as
        | modifier_ot_blood_debt_debuff
        | undefined;
    if (mod === undefined || mod.IsNull()) {
        const initDur = Eda.ep("BLOOD_LEDGER", "durationSec") + Eda.ep("BLOOD_LEDGER", "tickSec");
        mod = modifier_ot_blood_debt_debuff.apply(victim, attacker, undefined, { duration: initDur }) as
            | modifier_ot_blood_debt_debuff
            | undefined;
    }
    if (mod !== undefined && !mod.IsNull()) {
        mod.AddDebt(attacker, deferredDmg);
    }
    const carrierMod = attacker.FindModifierByName("modifier_ot_blood_ledger") as
        | modifier_ot_blood_ledger
        | undefined;
    if (carrierMod !== undefined && !carrierMod.IsNull()) {
        carrierMod.onCarrierCombatActivity();
    }
}

function purgeBloodLedgerDebtImpl(victim?: CDOTA_BaseNPC, onlyCarrierIdx?: number): void {
    if (!IsServer()) return;
    const rt = Eda.getEdictRuntimeState();
    if (victim !== undefined) {
        if (!victim.IsNull()) {
            const mod = victim.FindModifierByName(modifier_ot_blood_debt_debuff.name) as
                | modifier_ot_blood_debt_debuff
                | undefined;
            if (mod !== undefined && !mod.IsNull()) {
                if (onlyCarrierIdx !== undefined) {
                    mod.ConsumeCarrierSlice(onlyCarrierIdx);
                } else {
                    mod.Destroy();
                }
            }
        }
        const vIdx = Soa.uEntIdx(victim);
        if (vIdx >= 0 && onlyCarrierIdx === undefined) {
            rt.bloodDebtVictims[vIdx] = undefined;
        }
        return;
    }
    for (const [vIdxKey, vEnt] of pairs(rt.bloodDebtVictims)) {
        const vIdx = vIdxKey as number;
        if (vEnt !== undefined && !vEnt.IsNull()) {
            const mod = vEnt.FindModifierByName(modifier_ot_blood_debt_debuff.name) as
                | modifier_ot_blood_debt_debuff
                | undefined;
            if (mod !== undefined && !mod.IsNull()) {
                if (onlyCarrierIdx !== undefined) {
                    mod.ConsumeCarrierSlice(onlyCarrierIdx);
                } else {
                    mod.Destroy();
                }
            }
        }
        if (onlyCarrierIdx === undefined) {
            rt.bloodDebtVictims[vIdx] = undefined;
        }
    }
}

function hasAnyPendingBloodDebt(): boolean {
    const rt = Eda.getEdictRuntimeState();
    for (const [, vEnt] of pairs(rt.bloodDebtVictims)) {
        if (vEnt === undefined || vEnt.IsNull() || !vEnt.IsAlive()) continue;
        const mod = vEnt.FindModifierByName(modifier_ot_blood_debt_debuff.name) as
            | modifier_ot_blood_debt_debuff
            | undefined;
        if (mod !== undefined && !mod.IsNull() && mod.HasAnyDebt()) {
            return true;
        }
    }
    return false;
}

function grantDebtBarrier(target: CDOTA_BaseNPC, duration: number, amount: number): void {
    const previous = target.HasModifier(modifier_ot_blood_debt_barrier.name);
    const mod = modifier_ot_blood_debt_barrier.apply(target, target, undefined, { duration }) as modifier_ot_blood_debt_barrier | undefined;
    if (mod && !mod.IsNull()) mod.grantCapacity(previous ? amount : math.max(amount, Eda.ep("BLOOD_LEDGER", "barrierFloor")));
}

function convertAllBloodDebtToBarrier(creditHero?: CDOTA_BaseNPC): void {
    const rt = Eda.getEdictRuntimeState();
    const minPct = Eda.ep("BLOOD_LEDGER", "barrierMinMaxHpPct") * 0.01;
    const barDur = Eda.ep("BLOOD_LEDGER", "barrierDurSec");
    let grantedAny = false;

    const victims: CDOTA_BaseNPC[] = [];
    for (const [, vEnt] of pairs(rt.bloodDebtVictims)) {
        if (vEnt !== undefined && !vEnt.IsNull() && vEnt.IsAlive()) {
            victims.push(vEnt);
        }
    }
    for (let i = 0; i < victims.length; i++) {
        const vEnt = victims[i];
        if (vEnt.IsNull() || !vEnt.IsAlive()) continue;
        const mod = vEnt.FindModifierByName(modifier_ot_blood_debt_debuff.name) as
            | modifier_ot_blood_debt_debuff
            | undefined;
        if (mod !== undefined && !mod.IsNull()) {
            const purged = mod.ConsumeAllDebt();
            if (purged > 0) {
                const shieldAmt = math.max(purged, vEnt.GetMaxHealth() * minPct);
                grantDebtBarrier(vEnt, barDur, shieldAmt);
                grantedAny = true;
            }
        }
    }
    const hero =
        creditHero !== undefined && !creditHero.IsNull() && creditHero.IsAlive()
            ? creditHero
            : Eda.resolveMainCommander();
    if (!grantedAny && hero !== undefined && !hero.IsNull() && hero.IsAlive()) {
        const shieldAmt = hero.GetMaxHealth() * minPct;
        grantDebtBarrier(hero, barDur, shieldAmt);
    }
    if (hero !== undefined && !hero.IsNull() && hero.IsAlive()) {
        Eda.emitEdictSound("Rune.Arcane", hero);
    }
}

if (typeof IsServer === "function" && IsServer()) {
    const g = globalThis as unknown as {
        __otEnqueueBloodLedgerDebt?: (attacker: CDOTA_BaseNPC, victim: CDOTA_BaseNPC, deferredDmg: number) => void;
        __otPurgeBloodLedgerDebt?: (victim?: CDOTA_BaseNPC) => void;
        __otBloodLedgerCarriers?: Record<number, CDOTA_BaseNPC | undefined>;
    };
    g.__otEnqueueBloodLedgerDebt = enqueueBloodLedgerDebtImpl;
    g.__otPurgeBloodLedgerDebt = (victim?: CDOTA_BaseNPC) => purgeBloodLedgerDebtImpl(victim, undefined);
    g.__otBloodLedgerCarriers = Eda.getEdictRuntimeState().bloodLedgerCarriers;
}

@registerModifier(MOD_FILE)
export class modifier_ot_blood_ledger extends BaseModifier {
    private myEntIdx = -1;
    private isFieldOwner = false;
    private burstTimes: number[] = [];
    private burstAmts: number[] = [];
    private burstHead = 0;
    private burstTail = 0;
    private burstSum = 0;
    private liveChalice?: CDOTA_BaseNPC;
    private carrierPfx?: ParticleID;

    private wakeOtherCarriers(excludeIdx: number): void {
        const carriers = Eda.getEdictRuntimeState().bloodLedgerCarriers;
        for (const [k, ent] of pairs(carriers)) {
            const idx = k as number;
            if (idx === excludeIdx || ent === undefined || ent.IsNull() || !ent.IsAlive()) continue;
            const mod = ent.FindModifierByName("modifier_ot_blood_ledger") as modifier_ot_blood_ledger | undefined;
            if (mod !== undefined && !mod.IsNull()) {
                mod.StartIntervalThink(0);
            }
        }
    }

    private stepDownOtherOwners(ownerIdx: number): void {
        const carriers = Eda.getEdictRuntimeState().bloodLedgerCarriers;
        for (const [k, ent] of pairs(carriers)) {
            const idx = k as number;
            if (idx === ownerIdx || ent === undefined || ent.IsNull()) continue;
            const mod = ent.FindModifierByName("modifier_ot_blood_ledger") as modifier_ot_blood_ledger | undefined;
            if (mod !== undefined && !mod.IsNull()) {
                mod.stepDownFieldOwner();
            }
        }
    }

    private resetBurstWindow(): void {
        this.burstHead = 0;
        this.burstTail = 0;
        this.burstSum = 0;
        this.burstTimes.length = 0;
        this.burstAmts.length = 0;
    }

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "oracle_false_promise";
    }
    private teardownLiveChalice(): void {
        if (this.liveChalice !== undefined && !this.liveChalice.IsNull()) {
            const propMod = this.liveChalice.FindModifierByName(Eda.modifier_ot_edict_shatter_prop.name) as
                | Eda.modifier_ot_edict_shatter_prop
                | undefined;
            if (propMod !== undefined && !propMod.IsNull()) {
                propMod.SafeTeardownProp(false);
            } else {
                this.liveChalice.AddNoDraw();
                Soa.safeRemoveManagedNpc(this.liveChalice);
            }
        }
        this.liveChalice = undefined;
    }
    public stepDownFieldOwner(): void {
        if (!IsServer() || !this.isFieldOwner) return;
        this.isFieldOwner = false;
        this.resetBurstWindow();
        this.teardownLiveChalice();
        this.StartIntervalThink(-1);
    }
    public onCarrierCombatActivity(): void {
        if (!IsServer() || this.isFieldOwner) return;
        this.evaluateFieldState();
    }
    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        this.myEntIdx = Soa.uEntIdx(parent);
        this.isFieldOwner = false;
        this.burstTimes = [];
        this.burstAmts = [];
        this.burstHead = 0;
        this.burstTail = 0;
        this.burstSum = 0;
        this.liveChalice = undefined;
        if (this.myEntIdx >= 0) {
            Eda.getEdictRuntimeState().bloodLedgerCarriers[this.myEntIdx] = parent;
        }
        this.carrierPfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_bloodseeker/bloodseeker_bloodrage.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
        const hub = Eda.getServerEventHub();
        if (hub !== undefined) {
            hub.subscribeTarget(parent, "ON_TAKEDAMAGE", this, this.onCarrierTakeDamage, true);
            hub.subscribeTarget(parent, "ON_DEATH", this, this.onCarrierDeath);
        }
        this.evaluateFieldState();
    }
    private onCarrierTakeDamage(params: ModifierInstanceEvent): void {
        if (!IsServer() || !Eda.isEdictCombatActive()) return;
        if (!this.isFieldOwner) {
            this.evaluateFieldState();
            if (!this.isFieldOwner) return;
        } else if (this.liveChalice !== undefined && (this.liveChalice.IsNull() || !this.liveChalice.IsAlive())) {
            this.liveChalice = undefined;
            this.evaluateFieldState();
        }
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) return;
        const dmg = params.damage ?? 0;
        if (dmg <= 0) return;
        const rawAtt = params.attacker;
        if (rawAtt === undefined || rawAtt.IsNull() || rawAtt.GetTeamNumber() === parent.GetTeamNumber()) return;

        const now = GameRules.GetGameTime();
        const winSec = Eda.ep("BLOOD_LEDGER", "burstWindowSec");
        const cutoff = now - winSec;
        while (this.burstHead < this.burstTail && (this.burstTimes[this.burstHead] ?? 0) < cutoff) {
            this.burstSum -= this.burstAmts[this.burstHead] ?? 0;
            this.burstTimes[this.burstHead] = 0;
            this.burstAmts[this.burstHead] = 0;
            this.burstHead += 1;
        }
        if (this.burstHead >= this.burstTail) {
            this.burstHead = 0;
            this.burstTail = 0;
            this.burstSum = 0;
        } else if (this.burstHead >= 64 && this.burstHead >= this.burstTail - this.burstHead) {
            const liveCount = this.burstTail - this.burstHead;
            let recomputed = 0;
            for (let i = 0; i < liveCount; i++) {
                const src = this.burstHead + i;
                const d = this.burstAmts[src] ?? 0;
                this.burstTimes[i] = this.burstTimes[src] ?? 0;
                this.burstAmts[i] = d;
                recomputed += d;
            }
            this.burstTimes.length = liveCount;
            this.burstAmts.length = liveCount;
            this.burstHead = 0;
            this.burstTail = liveCount;
            this.burstSum = recomputed;
        }
        if (this.burstTail > this.burstHead && this.burstTimes[this.burstTail - 1] === now) {
            this.burstAmts[this.burstTail - 1] = (this.burstAmts[this.burstTail - 1] ?? 0) + dmg;
        } else {
            this.burstTimes[this.burstTail] = now;
            this.burstAmts[this.burstTail] = dmg;
            this.burstTail += 1;
        }
        this.burstSum += dmg;

        const thresh = math.max(1, parent.GetMaxHealth()) * (Eda.ep("BLOOD_LEDGER", "burstPurgeMaxHpPct") * 0.01);
        if (this.burstSum >= thresh && hasAnyPendingBloodDebt()) {
            this.resetBurstWindow();
            convertAllBloodDebtToBarrier(Eda.resolveProxyToCommander(rawAtt));
        }
    }
    private spawnBloodChalice(parent: CDOTA_BaseNPC): void {
        const pPos = parent.GetAbsOrigin();
        const cmd = Eda.resolveMainCommander();
        let dirX = -0.7071;
        let dirY = -0.7071;
        if (cmd !== undefined && !cmd.IsNull() && cmd.IsAlive()) {
            const cp = cmd.GetAbsOrigin();
            const dx = cp.x - pPos.x;
            const dy = cp.y - pPos.y;
            const d = math.sqrt(dx * dx + dy * dy);
            if (d > 24) {
                dirX = (dx * 0.7 - dy * 0.7) / d;
                dirY = (dy * 0.7 + dx * 0.7) / d;
            }
        }
        const pos = Eda.findWalkableArenaPos(pPos, dirX, dirY, 360, parent, 150);
        const respawnSec = Eda.ep("BLOOD_LEDGER", "chaliceRespawnSec");
        const chalice = Eda.spawnEdictShatterProp({
            propUnitName: "ot_prop_blood_chalice",
            kindKey: "EP002",
            pos,
            carrier: parent,
            pips: Eda.ep("BLOOD_LEDGER", "chalicePips"),
            maxConcurrent: Eda.ep("BLOOD_LEDGER", "maxConcurrentProps"),
            despawnWithCarrier: true,
            ringRadius: 110,
            ringR: 235,
            ringG: 45,
            ringB: 75,
            tintR: 240,
            tintG: 65,
            tintB: 85,
            ambientPfx: "particles/units/heroes/hero_bloodseeker/bloodseeker_bloodrage.vpcf",
            onBreak: (_prop, killer) => {
                this.liveChalice = undefined;
                Eda.getEdictRuntimeState().nextBloodChaliceAt = GameRules.GetGameTime() + respawnSec;
                convertAllBloodDebtToBarrier(killer);
                if (!this.IsNull() && this.isFieldOwner) {
                    this.StartIntervalThink(math.max(0.05, respawnSec));
                }
            },
        });
        if (chalice !== undefined) {
            this.liveChalice = chalice;
        }
    }
    private evaluateFieldState(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive()) {
            const wasOwner = this.isFieldOwner;
            this.teardownLiveChalice();
            Eda.releaseArenaFieldSlot("BLOOD_LEDGER", this.myEntIdx);
            this.isFieldOwner = false;
            this.StartIntervalThink(-1);
            if (wasOwner) this.wakeOtherCarriers(this.myEntIdx);
            return;
        }
        if (
            !Eda.isEdictCombatActive() ||
            Eda.isSuppressedByDormantOrPatrol(parent) ||
            Eda.isPrepEliteActiveAggroBlocked(parent)
        ) {
            if (this.isFieldOwner) {
                this.teardownLiveChalice();
                Eda.releaseArenaFieldSlot("BLOOD_LEDGER", this.myEntIdx);
                this.isFieldOwner = false;
                this.resetBurstWindow();
                this.wakeOtherCarriers(this.myEntIdx);
            }
            this.StartIntervalThink(0.5);
            return;
        }
        const owns = Eda.tryClaimArenaFieldSlot("BLOOD_LEDGER", this.myEntIdx, 1, modifier_ot_blood_ledger.name);
        if (!owns) {
            if (this.isFieldOwner) {
                this.isFieldOwner = false;
                this.resetBurstWindow();
                this.teardownLiveChalice();
            }
            this.StartIntervalThink(-1);
            return;
        }
        if (!this.isFieldOwner) {
            this.isFieldOwner = true;
            this.stepDownOtherOwners(this.myEntIdx);
        }

        if (this.liveChalice !== undefined && (this.liveChalice.IsNull() || !this.liveChalice.IsAlive())) {
            this.liveChalice = undefined;
        }
        const rt = Eda.getEdictRuntimeState();
        const now = GameRules.GetGameTime();
        if (rt.nextBloodChaliceAt <= 0) {
            rt.nextBloodChaliceAt = now + 4.0;
            this.StartIntervalThink(4.0);
            return;
        }
        if (this.liveChalice === undefined) {
            if (now < rt.nextBloodChaliceAt) {
                this.StartIntervalThink(math.max(0.05, rt.nextBloodChaliceAt - now));
                return;
            }
            this.spawnBloodChalice(parent);
            rt.nextBloodChaliceAt = now + 2.0;
            this.StartIntervalThink(this.liveChalice !== undefined ? -1 : 2.0);
            return;
        }
        this.StartIntervalThink(-1);
    }
    OnIntervalThink(): void {
        this.evaluateFieldState();
    }
    private onCarrierDeath(params: ModifierInstanceEvent): void {
        if (!IsServer() || params.unit !== this.GetParent()) return;
        this.releaseCarrier();
    }
    private releaseCarrier(): void {
        this.StartIntervalThink(-1);
        const wasOwner = this.isFieldOwner;
        this.carrierPfx = destroyAndClearParticle(this.carrierPfx);
        this.teardownLiveChalice();
        const idx = this.myEntIdx >= 0 ? this.myEntIdx : Soa.uEntIdx(this.GetParent());
        Eda.releaseArenaFieldSlot("BLOOD_LEDGER", idx);
        this.isFieldOwner = false;
        if (idx >= 0) {
            const rt = Eda.getEdictRuntimeState();
            if (rt.bloodLedgerCarriers[idx] === this.GetParent()) {
                rt.bloodLedgerCarriers[idx] = undefined;
            }
            purgeBloodLedgerDebtImpl(undefined, idx);
        }
        if (wasOwner) {
            this.wakeOtherCarriers(idx);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.releaseCarrier();
        this.myEntIdx = -1;
        const hub = Eda.getServerEventHub();
        if (hub !== undefined) {
            hub.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// =============================================================================
// E17: CRYO_BRAND (寒霜烙印 — Chill/Freeze + %MaxHP + Thaw Immunity & AS Surge!)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_cryo_chill extends BaseModifier {
    private chillPfx?: ParticleID;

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
        return "crystal_maiden_frostbite_persona";
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.chillPfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_lich/lich_slowed_cold.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            this.GetParent(),
        );
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.chillPfx = destroyAndClearParticle(this.chillPfx);
    }
    DeclareFunctions(): ModifierFunction[] {
        return EDB.cryoChillFuncs();
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        return -Eda.ep("CRYO_BRAND", "msSlowPerStackPct") * this.GetStackCount();
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        return -Eda.ep("CRYO_BRAND", "asSlowPerStack") * this.GetStackCount();
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_cryo_thaw_surge extends BaseModifier {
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
        return "phoenix_fire_spirits";
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_cryo_frozen extends BaseModifier {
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
        return "crystal_maiden_frostbite_persona";
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_snow_heavy.vpcf";
    }
    StatusEffectPriority(): number {
        return 15;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return EDB.frozenStates();
    }
    OnCreated(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent.IsNull()) return;
        const pos = parent.GetAbsOrigin();
        const pfx = ParticleManager.CreateParticle(
            "particles/econ/items/crystal_maiden/ti7_immortal_shoulder/cm_ti7_immortal_frostbite.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            parent,
        );
        ParticleManager.SetParticleControlEnt(pfx, 0, parent, ParticleAttachment.ABSORIGIN_FOLLOW, "attach_hitloc", pos, true);
        ParticleManager.SetParticleControlEnt(pfx, 1, parent, ParticleAttachment.ABSORIGIN_FOLLOW, "attach_hitloc", pos, true);
        ParticleManager.SetParticleControl(pfx, 2, Vector(1, 0, 0));
        ParticleManager.SetParticleControl(pfx, 3, pos);
        this.freezePfx = pfx;
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.freezePfx = destroyAndClearParticle(this.freezePfx);
        const parent = this.GetParent();
        if (parent !== undefined && !parent.IsNull() && parent.IsAlive() && Eda.isEdictCombatActive()) {
            const thawSec = Eda.ep("CRYO_BRAND", "thawImmuneSec");
            if (thawSec > 0) {
                modifier_ot_cryo_thaw_surge.apply(parent, parent, undefined, { duration: thawSec });
            }
        }
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_cryo_brand extends BaseModifier {
    private freezeIcdByVictim: Record<number, number | undefined> = {};

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "crystal_maiden_frostbite_persona";
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.freezeIcdByVictim = {};
        const hub = Eda.getServerEventHub();
        if (hub !== undefined) {
            hub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onAttackLanded);
        }
    }
    private onAttackLanded(params: ModifierAttackEvent): void {
        if (!IsServer() || !Eda.isEdictCombatActive()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive() || parent.PassivesDisabled()) return;
        const target = params.target;
        if (
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            target.GetTeamNumber() === parent.GetTeamNumber() ||
            target.IsBuilding() ||
            target.IsOther() ||
            target.IsMagicImmune()
        ) {
            return;
        }
        if (target.HasModifier(modifier_ot_cryo_frozen.name) || target.HasModifier(modifier_ot_cryo_thaw_surge.name)) {
            return;
        }
        const chillDur = Eda.ep("CRYO_BRAND", "chillDurationSec");
        const stacksToFreeze = Eda.ep("CRYO_BRAND", "stacksToFreeze");
        const freezeDur = Eda.ep("CRYO_BRAND", "freezeDurationSec");
        const freezeBaseDmg = Eda.ep("CRYO_BRAND", "freezeBaseDmg");
        const freezeHpPct = Eda.ep("CRYO_BRAND", "freezeMaxHpPct") * 0.01;
        const freezeIcd = Eda.ep("CRYO_BRAND", "freezeIcdSec");

        let chill = target.FindModifierByName(modifier_ot_cryo_chill.name);
        if (chill === undefined || chill.IsNull()) {
            chill = modifier_ot_cryo_chill.apply(target, parent, undefined, { duration: chillDur });
            if (chill !== undefined && !chill.IsNull()) {
                chill.SetStackCount(1);
            }
            return;
        }
        const nextStacks = chill.GetStackCount() + 1;
        if (nextStacks >= stacksToFreeze) {
            const vIdx = Soa.uEntIdx(target);
            const now = GameRules.GetGameTime();
            if (vIdx >= 0 && now >= (this.freezeIcdByVictim[vIdx] ?? -10)) {
                this.freezeIcdByVictim[vIdx] = now + freezeIcd;
                chill.Destroy();
                modifier_ot_cryo_frozen.apply(target, parent, undefined, { duration: freezeDur });
                if (Eda.canSpawnEdictFx()) {
                    const tPos = target.GetAbsOrigin();
                    const ffx = ParticleManager.CreateParticle(
                        "particles/units/heroes/hero_crystalmaiden_persona/cm_persona_freezing_field_explosion.vpcf",
                        ParticleAttachment.WORLDORIGIN,
                        undefined,
                    );
                    ParticleManager.SetParticleControl(ffx, 0, tPos);
                    ParticleManager.SetParticleControl(ffx, 1, tPos);
                    ParticleManager.ReleaseParticleIndex(ffx);
                }
                Eda.emitEdictSound("hero_Crystal.frostbite", target);
                const freezeDmg = freezeBaseDmg + target.GetMaxHealth() * freezeHpPct;
                Eda.applyEdictDamageWithFlags(
                    parent,
                    target,
                    freezeDmg,
                    DamageTypes.MAGICAL,
                    (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                    undefined,
                    "edict_cryo_brand",
                );
            } else {
                chill.SetStackCount(math.max(1, stacksToFreeze - 1));
                chill.SetDuration(chillDur, true);
            }
        } else {
            chill.SetStackCount(nextStacks);
            chill.SetDuration(chillDur, true);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        const hub = Eda.getServerEventHub();
        if (hub !== undefined) {
            hub.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// =============================================================================
// E18: STATIC_CAPACITOR (蓄电电容 — %MaxHP blast + Silence/Stun friendly-fire backfire)
// =============================================================================
@registerModifier(MOD_FILE)
export class modifier_ot_static_backfire_stun extends BaseModifier {
    private stunPfx?: ParticleID;

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetTexture(): string {
        return "storm_spirit_overload";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return EDB.stunnedStates();
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.stunPfx = ParticleManager.CreateParticle(
            "particles/generic_gameplay/generic_stunned.vpcf",
            ParticleAttachment.OVERHEAD_FOLLOW,
            this.GetParent(),
        );
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.stunPfx = destroyAndClearParticle(this.stunPfx);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_static_capacitor extends BaseModifier {
    private chargeIcdUntil = -10;
    private windingUp = false;
    private dischargeAt = 0;
    private windupPfx?: ParticleID;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "storm_spirit_overload";
    }
    private clearWindupPfx(): void {
        this.windupPfx = destroyAndClearParticle(this.windupPfx);
    }
    private resolveInterruptingGoodguy(parent: CDOTA_BaseNPC): CDOTA_BaseNPC {
        const mods = parent.FindAllModifiers();
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m === undefined || m.IsNull() || !m.IsDebuff()) continue;
            const c = m.GetCaster();
            if (c !== undefined && !c.IsNull() && c.GetTeamNumber() === DotaTeam.GOODGUYS) {
                return Eda.resolveProxyToCommander(c);
            }
        }
        return Eda.resolveMainCommander() ?? parent;
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.chargeIcdUntil = -10;
        this.windingUp = false;
        this.dischargeAt = 0;
        this.SetStackCount(0);
        const hub = Eda.getServerEventHub();
        if (hub !== undefined) {
            hub.subscribeCastEcho(this.GetParent(), this, this.onEnemySpellCast, true);
        }
    }
    private onEnemySpellCast(rawCaster: CDOTA_BaseNPC, ability: CDOTABaseAbility, _target: CDOTA_BaseNPC | undefined): void {
        if (!IsServer() || this.windingUp || !Eda.isEdictCombatActive()) return;
        const parent = this.GetParent();
        if (parent.IsNull() || !parent.IsAlive() || parent.PassivesDisabled()) return;
        if (Eda.isSuppressedByDormantOrPatrol(parent)) return;
        if (ability === undefined || ability.IsNull() || ability.IsItem() || ability.IsToggle() || ability.IsPassive()) {
            return;
        }
        const baseCd = ability.GetCooldown(math.max(0, ability.GetLevel() - 1));
        if (baseCd <= 0) return;
        if (rawCaster.IsNull()) return;

        const caster = Eda.resolveProxyToCommander(rawCaster);
        if (caster.IsNull() || caster.GetTeamNumber() === parent.GetTeamNumber() || !Eda.isEdictActiveHero(caster)) return;

        const detectR = Eda.ep("STATIC_CAPACITOR", "detectRadius");
        const pPos = parent.GetAbsOrigin();
        const cPos = caster.GetAbsOrigin();
        const dx = cPos.x - pPos.x;
        const dy = cPos.y - pPos.y;
        if (dx * dx + dy * dy > detectR * detectR) return;

        const now = GameRules.GetGameTime();
        if (now < this.chargeIcdUntil) return;
        this.chargeIcdUntil = now + Eda.ep("STATIC_CAPACITOR", "chargeIcdSec");

        const maxCharges = Eda.ep("STATIC_CAPACITOR", "maxCharges");
        const windupSec = Eda.ep("STATIC_CAPACITOR", "windupSec");
        const blastR = Eda.ep("STATIC_CAPACITOR", "blastRadius");
        const next = this.GetStackCount() + 1;
        if (next >= maxCharges) {
            this.SetStackCount(maxCharges);
            this.windingUp = true;
            this.dischargeAt = now + windupSec;
            this.clearWindupPfx();
            this.windupPfx = ParticleManager.CreateParticle(
                "particles/econ/items/disruptor/disruptor_2022_immortal/disruptor_2022_immortal_static_storm.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(this.windupPfx, 0, pPos);
            ParticleManager.SetParticleControl(this.windupPfx, 1, Vector(blastR, 1, 1));
            ParticleManager.SetParticleControl(this.windupPfx, 2, Vector(windupSec, 0, 0));
            Eda.registerEdictTelegraphHazard(
                parent,
                parent.GetTeamNumber(),
                1,
                pPos.x,
                pPos.y,
                blastR,
                blastR,
                this.dischargeAt,
                Eda.ep("STATIC_CAPACITOR", "blastBaseDmg") + Eda.ep("STATIC_CAPACITOR", "estimatedBonus"),
                true,
                false,
            );
            Eda.emitEdictSound("Hero_StormSpirit.Overload", parent);
            this.StartIntervalThink(0.05);
        } else {
            this.SetStackCount(next);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (!this.windingUp || parent.IsNull() || !parent.IsAlive() || !Eda.isEdictCombatActive()) {
            this.windingUp = false;
            this.clearWindupPfx();
            this.StartIntervalThink(-1);
            return;
        }
        const pos = parent.GetAbsOrigin();
        if (this.windupPfx !== undefined) {
            ParticleManager.SetParticleControl(this.windupPfx, 0, pos);
        }

        const blastR = Eda.ep("STATIC_CAPACITOR", "blastRadius");
        if (parent.IsSilenced() || parent.IsStunned()) {
            this.windingUp = false;
            this.SetStackCount(0);
            this.clearWindupPfx();
            this.StartIntervalThink(-1);
            const goodguyAttr = this.resolveInterruptingGoodguy(parent);
            const bfBase = Eda.ep("STATIC_CAPACITOR", "backfireBaseDmg");
            const bfPct = Eda.ep("STATIC_CAPACITOR", "backfireMaxHpPct") * 0.01;
            const bfStun = Eda.ep("STATIC_CAPACITOR", "backfireStunSec");
            if (Eda.canSpawnEdictFx()) {
                const bfx = ParticleManager.CreateParticle(
                    "particles/econ/items/storm_spirit/strom_spirit_ti8/storm_spirit_ti8_overload_active.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    undefined,
                );
                ParticleManager.SetParticleControl(bfx, 0, pos);
                ParticleManager.ReleaseParticleIndex(bfx);
            }
            Eda.emitEdictSound("Hero_Lina.LagunaBlade.Impact", parent);
            const badAllies = FindUnitsInRadius(
                parent.GetTeamNumber(),
                pos,
                undefined,
                blastR,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            let hitSelf = false;
            for (let i = 0; i < badAllies.length; i++) {
                const u = badAllies[i];
                if (!Eda.isCombatActiveEdictUnit(u) || u.IsBuilding() || u.HasModifier(Eda.modifier_ot_edict_shatter_prop.name)) {
                    continue;
                }
                if (u === parent) hitSelf = true;
                modifier_ot_static_backfire_stun.apply(u, goodguyAttr, undefined, { duration: bfStun });
                Eda.applyEdictDamageWithFlags(
                    goodguyAttr,
                    u,
                    bfBase + u.GetMaxHealth() * bfPct,
                    DamageTypes.MAGICAL,
                    (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                    undefined,
                    "edict_static_capacitor",
                );
            }
            if (!hitSelf && !parent.IsNull() && parent.IsAlive()) {
                modifier_ot_static_backfire_stun.apply(parent, goodguyAttr, undefined, { duration: bfStun });
                Eda.applyEdictDamageWithFlags(
                    goodguyAttr,
                    parent,
                    bfBase + parent.GetMaxHealth() * bfPct,
                    DamageTypes.MAGICAL,
                    (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                    undefined,
                    "edict_static_capacitor",
                );
            }
            return;
        }

        if (GameRules.GetGameTime() < this.dischargeAt) return;
        this.windingUp = false;
        this.SetStackCount(0);
        this.clearWindupPfx();
        this.StartIntervalThink(-1);
        const blastBase = Eda.ep("STATIC_CAPACITOR", "blastBaseDmg");
        const blastPct = Eda.ep("STATIC_CAPACITOR", "blastMaxHpPct") * 0.01;
        const blastStun = Eda.ep("STATIC_CAPACITOR", "blastStunSec");
        if (Eda.canSpawnEdictFx()) {
            const dfx = ParticleManager.CreateParticle(
                "particles/econ/items/storm_spirit/strom_spirit_ti8/storm_sprit_ti8_overload_discharge.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(dfx, 0, pos);
            ParticleManager.ReleaseParticleIndex(dfx);
        }
        Eda.emitEdictSound("Hero_StormSpirit.Overload", parent);
        const foes = FindUnitsInRadius(
            parent.GetTeamNumber(),
            pos,
            undefined,
            blastR,
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.ANY,
            false,
        );
        for (let i = 0; i < foes.length; i++) {
            const f = foes[i];
            if (!Eda.isCombatActiveEdictUnit(f)) continue;
            Eda.applyEdictDamageWithFlags(
                parent,
                f,
                blastBase + f.GetMaxHealth() * blastPct,
                DamageTypes.MAGICAL,
                (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
                undefined,
                "edict_static_capacitor",
            );
            if (!f.IsNull() && f.IsAlive() && !f.IsMagicImmune()) {
                f.AddNewModifier(parent, undefined, "modifier_stunned", { duration: blastStun });
            }
        }
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.windingUp = false;
        this.clearWindupPfx();
        const hub = Eda.getServerEventHub();
        if (hub !== undefined) {
            hub.unsubscribeMod(this.GetParent(), this);
        }
    }
}

// =============================================================================
// Unified Generic Scope-Free Dispatch, Pack Guards & Round Reset Contract
// =============================================================================
function recordPackEdictAssignment(packId: number, edictId: string): void {
    const rt = Eda.getEdictRuntimeState();
    let perPack = rt.packUnitEdictCounts[packId];
    if (perPack === undefined) {
        perPack = {};
        rt.packUnitEdictCounts[packId] = perPack;
    }
    perPack[edictId] = (perPack[edictId] ?? 0) + 1;
    if (edictId === "METEOR_BULLCHARGE") {
        rt.packBullchargerCount[packId] = (rt.packBullchargerCount[packId] ?? 0) + 1;
    }
    if (EDB.groundThinkerEdicts[edictId] === true) {
        rt.packGroundThinkerCount[packId] = (rt.packGroundThinkerCount[packId] ?? 0) + 1;
    }
}

function applyEdictPartAOrC(unit: CDOTA_BaseNPC, id: string): boolean {
    if (id === "PRISMATIC_CARAPACE") {
        Eda.modifier_ot_prismatic_carapace.apply(unit, unit, undefined, {
            base_reflect_pct: Eda.ep("PRISMATIC_CARAPACE", "reflectPct"),
            mit_pct: 0,
        });
        return true;
    }
    if (id === "IRON_BULWARK") {
        if (unit.GetPhysicalArmorBaseValue() < 0) return false;
        Eda.modifier_ot_iron_bulwark.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "VOID_RUPTURE") {
        Eda.modifier_ot_void_rupture.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "ARCANE_DAMPEN") {
        Eda.modifier_ot_arcane_dampen.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "KEEP_OUT") {
        Eda.modifier_ot_keep_out.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "VAMPIRIC") {
        Eda.modifier_ot_vampiric.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "ENRAGE") {
        Eda.modifier_ot_enrage.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "PHASE_AEGIS") {
        Eda.modifier_ot_phase_aegis.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "GLACIAL_DRIFT") {
        Edc.modifier_ot_glacial_drift.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "GRAVITY_SINGULARITY") {
        Edc.modifier_ot_gravity_well.apply(unit, unit, undefined, {});
        return true;
    }
    return false;
}

function applyEdictPartB(unit: CDOTA_BaseNPC, id: string, packId: number): boolean {
    if (id === "METEOR_BULLCHARGE") {
        if (!unit.HasMovementCapability()) return false;
        modifier_ot_meteor_bullcharge.apply(unit, unit, undefined, { pack_id: packId });
        return true;
    }
    if (id === "ASTRAL_PRISM") {
        modifier_ot_astral_prism.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "BLOOD_LEDGER") {
        modifier_ot_blood_ledger.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "CRYO_BRAND") {
        modifier_ot_cryo_brand.apply(unit, unit, undefined, {});
        return true;
    }
    if (id === "STATIC_CAPACITOR") {
        modifier_ot_static_capacitor.apply(unit, unit, undefined, {});
        return true;
    }
    return false;
}

/** Door and elite eligibility are resolved before application. */
export function applyEdictModifier(unit: CDOTA_BaseNPC, edictId: string, packCtx?: EdictPackContext): boolean {
    if (!IsServer() || unit.IsNull() || !unit.IsAlive()) return false;
    const id = Eda.normalizeEdictId(edictId);
    if (id === "" || id === "NONE") return false;
    const packId = packCtx?.packId ?? 0;
    const applied = applyEdictPartAOrC(unit, id) || applyEdictPartB(unit, id, packId);
    if (applied && packId > 0) {
        recordPackEdictAssignment(packId, id);
    }
    return applied;
}

export function applyEncounterEdictModifier(
    unit: CDOTA_BaseNPC,
    edictId: string,
    _isProtectedLeader?: boolean,
    packCtx?: EdictPackContext,
): boolean {
    return applyEdictModifier(unit, edictId, packCtx);
}

export function applyUnitEliteEdictModifier(
    unit: CDOTA_BaseNPC,
    edictId: string,
    packCtx?: EdictPackContext,
): boolean {
    return applyEdictModifier(unit, edictId, packCtx);
}

export function canPackAcceptUnitEdict(
    unit: CDOTA_BaseNPC,
    edictId: string,
    packId: number,
    minIronBulwarkArmor = 2,
    maxActiveBullchargers = 1,
    maxPackGroundThinkers = 7,
    activeDoorEdicts?: readonly string[],
): boolean {
    if (!IsServer() || unit.IsNull() || !unit.IsAlive()) return false;
    ensureEncountersRulesLoaded();
    const id = Eda.normalizeEdictId(edictId);
    if (id === "" || id === "NONE") return false;

    const modName = EDB.edictModById[id];
    if (modName === undefined || unit.HasModifier(modName)) return false;
    if (activeDoorEdicts !== undefined) {
        for (const active of activeDoorEdicts) if (Eda.normalizeEdictId(active) === id) return false;
    }

    const exMap = EDB.dynamicExclusionMap ?? EDB.buildExclusionMap(EDB.fallbackExclusionPairs);
    const partners = exMap[id];
    if (partners !== undefined) {
        for (let i = 0; i < partners.length; i++) {
            const partnerId = partners[i];
            const partnerMod = EDB.edictModById[partnerId];
            if (partnerMod !== undefined && unit.HasModifier(partnerMod)) return false;
            if (activeDoorEdicts !== undefined) {
                for (let j = 0; j < activeDoorEdicts.length; j++) {
                    if (Eda.normalizeEdictId(activeDoorEdicts[j]) === partnerId) return false;
                }
            }
        }
    }

    if (id === "IRON_BULWARK" && unit.GetPhysicalArmorBaseValue() < minIronBulwarkArmor) {
        return false;
    }
    if (
        (id === "METEOR_BULLCHARGE" || id === "PHASE_AEGIS") &&
        !unit.HasMovementCapability()
    ) {
        return false;
    }

    const rt = Eda.getEdictRuntimeState();
    if (id === "METEOR_BULLCHARGE" && (rt.packBullchargerCount[packId] ?? 0) >= maxActiveBullchargers) {
        return false;
    }
    if (EDB.groundThinkerEdicts[id] === true && (rt.packGroundThinkerCount[packId] ?? 0) >= maxPackGroundThinkers) {
        return false;
    }
    return true;
}

const LINGERING_HERO_EDICT_CHILD_MODS: readonly string[] = [
    "modifier_ot_gravity_drift",
    "modifier_ot_glacial_skate",
    "modifier_ot_glacial_ice_path_frozen",
];

export function purgeLingeringHeroEdictChildModifiers(): void {
    if (!IsServer()) return;
    const stripHero = (hero: CDOTA_BaseNPC | undefined): void => {
        if (hero === undefined || hero.IsNull()) return;
        for (let i = 0; i < LINGERING_HERO_EDICT_CHILD_MODS.length; i++) {
            const mod = hero.FindModifierByName(LINGERING_HERO_EDICT_CHILD_MODS[i]);
            if (mod !== undefined && !mod.IsNull()) {
                mod.Destroy();
            }
        }
    };
    stripHero(Eda.resolveMainCommander());
    const heroes = FindUnitsInRadius(
        DotaTeam.GOODGUYS,
        Vector(0, 0, 0),
        undefined,
        FIND_UNITS_EVERYWHERE,
        UnitTargetTeam.FRIENDLY,
        UnitTargetType.HERO,
        UnitTargetFlags.INVULNERABLE + UnitTargetFlags.OUT_OF_WORLD + UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
        FindOrder.ANY,
        false,
    );
    for (let i = 0; i < heroes.length; i++) {
        stripHero(heroes[i]);
    }
}

function safeCleanupNpcList(list: CDOTA_BaseNPC[], modToRemove?: string): void {
    const snap: CDOTA_BaseNPC[] = [];
    for (let i = 0; i < list.length; i++) {
        snap.push(list[i]);
    }
    list.length = 0;
    for (let i = 0; i < snap.length; i++) {
        const u = snap[i];
        if (u !== undefined && !u.IsNull()) {
            const propMod = u.FindModifierByName(Eda.modifier_ot_edict_shatter_prop.name) as
                | Eda.modifier_ot_edict_shatter_prop
                | undefined;
            if (propMod !== undefined && !propMod.IsNull()) {
                propMod.SafeTeardownProp(false);
                if (!u.IsNull()) {
                    Eda.destroyAllEntityModifiersSync(u);
                }
                continue;
            }
            if (modToRemove !== undefined) {
                u.RemoveModifierByName(modToRemove);
            }
            if (!u.IsNull()) {
                Eda.destroyAllEntityModifiersSync(u);
            }
            if (!u.IsNull()) {
                u.AddNoDraw();
                Soa.safeRemoveManagedNpc(u);
            }
        }
    }
}

export function resetEncounterEdictRoundState(): void {
    if (!IsServer()) return;
    purgeBloodLedgerDebtImpl(undefined, undefined);
    const rt = Eda.getEdictRuntimeState();
    safeCleanupNpcList(rt.shatterProps, undefined);
    safeCleanupNpcList(rt.voidCores, undefined);
    safeCleanupNpcList(rt.prismClones, modifier_ot_mirror_tether.name);
    safeCleanupNpcList(rt.trackedThinkers, undefined);
    purgeLingeringHeroEdictChildModifiers();
    rt.shatterPropsByKind = {};
    rt.activeFieldHoldersByKey = {};
    rt.voidTroopDeathCounter = 0;
    rt.packBullchargerCount = {};
    rt.packActiveBullchargerByPack = {};
    rt.packNextBullchargeAt = {};
    rt.packGroundThinkerCount = {};
    rt.packUnitEdictCounts = {};
    for (const [k] of pairs(rt.bloodLedgerCarriers)) {
        rt.bloodLedgerCarriers[k] = undefined;
    }
    (globalThis as unknown as { __otBloodLedgerCarriers?: Record<number, CDOTA_BaseNPC | undefined> })
        .__otBloodLedgerCarriers = rt.bloodLedgerCarriers;
    rt.bloodDebtVictims = {};
    rt.arcaneDampenByEntIdx = {};
    rt.nextBloodChaliceAt = 0;
    rt.lastGlobalCarapaceFxAt = -10;
    rt.lastGlobalVampFxAt = -10;
}
