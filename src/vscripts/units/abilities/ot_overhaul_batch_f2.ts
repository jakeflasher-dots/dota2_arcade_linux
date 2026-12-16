import { HealCredit } from "../../shared/health_credit";
import { packNumbers, unpackNumbers } from "../../shared/number_wire";
import { getSafeBehaviorBits } from "../../shared/ability_behavior";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Base Kit Replacements (`19` Specs across 5 scoped registration groups):
 *  - Group 1 (`4`): Hoodwink (`ot_hoodwink_sharpshooter` + Scepter),
 *                   Timbersaw (`ot_shredder_chakram`), Ancient Apparition (`ot_ancient_apparition_ice_blast` + Shard),
 *                   Shadow Demon (`ot_shadow_demon_shadow_poison`)
 *  - Group 2 (`4`): Kunkka (`ot_kunkka_x_marks_the_spot`), Tusk (`ot_tusk_snowball`),
 *                   Bane (`ot_bane_nightmare`), Naga Siren (`ot_naga_siren_song_of_the_siren` + Shard)
 *  - Group 3 (`4`): Dark Willow (`ot_dark_willow_terrorize`, `ot_dark_willow_shadow_realm` + Scepter),
 *                   Bounty Hunter (`ot_bounty_hunter_wind_walk` + Shard),
 *                   Nyx Assassin (`ot_nyx_assassin_vendetta` + Shard)
 *  - Group 4 (`3`): Clinkz (`ot_clinkz_wind_walk`), Slark (`ot_slark_shadow_dance`),
 *                   Phantom Assassin (`ot_phantom_assassin_blur` + Shard)
 *  - Group 5 (`4`): Doom (`ot_doom_bringer_devour` + Shard), Clinkz (`ot_clinkz_death_pact`),
 *                   Night Stalker (`ot_night_stalker_midnight_feast`), Enigma (`ot_enigma_forge_spirit`)
 *
 * Every `@registerAbility` precedes its own modifiers & private helpers so static VFX/special-key
 * analyzers attribute every `.vpcf` literal and `GetSpecialValueFor` lookup to the exact owning ability.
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

const MOD_FILE = "units/abilities/ot_overhaul_batch_f2.lua";
const PROC_BIT_NS_MAUL = (1 << 15) as Oh.ProcBit;

const F2 = {
    // kv_units.py precaches the base rigs here. The selected cosmetic rigs come from SUMMON_MODELS.
    summonModels: [
        "models/heroes/clinkz/clinkz_archer.vmdl",
        "models/heroes/invoker/forge_spirit.vmdl",
    ] as readonly string[],
    breakStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    stunnedStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    phasedStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    unobstructedStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    disarmStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    fearStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    tooltipOnlyFuncs: undefined as ModifierFunction[] | undefined,
    hoodwinkBreakFuncs: undefined as ModifierFunction[] | undefined,
    aaFrostbiteFuncs: undefined as ModifierFunction[] | undefined,
    aaVortexDebuffFuncs: undefined as ModifierFunction[] | undefined,
    nagaDebuffFuncs: undefined as ModifierFunction[] | undefined,
    dwTwilightFuncs: undefined as ModifierFunction[] | undefined,
    bhCloakFuncs: undefined as ModifierFunction[] | undefined,
    nyxBreakFuncs: undefined as ModifierFunction[] | undefined,
    slarkShroudFuncs: undefined as ModifierFunction[] | undefined,
    paBlurFuncs: undefined as ModifierFunction[] | undefined,
    doomBrandFuncs: undefined as ModifierFunction[] | undefined,
    nsBloodScentFuncs: undefined as ModifierFunction[] | undefined,
    enigmaMeltingFuncs: undefined as ModifierFunction[] | undefined,
    enigmaSpiritFuncs: undefined as ModifierFunction[] | undefined,
    nextCastId: 1,
    refundedCastIds: {} as Record<number, true | undefined>,
    chargeCreditByAb: {} as Record<number, number | undefined>,
    clinkzArchersByOwner: {} as Record<number, CDOTA_BaseNPC[] | undefined>,
    enigmaSpiritsByOwner: {} as Record<number, CDOTA_BaseNPC[] | undefined>,
    paCounterGuard: {} as Record<number, true | undefined>,
    spawnClinkzArcherFn: undefined as
        | ((
              this: void,
              caster: CDOTA_BaseNPC,
              ab: CDOTABaseAbility,
              pos: Vector,
              dur: number,
              hp: number,
              atk: number,
              inheritPct: number,
              maxCap: number,
              skipDefaultBurst: boolean,
          ) => CDOTA_BaseNPC | undefined)
        | undefined,
};

if (Tw.IS_SRV) {
    Oh.registerRoundCleanupCallback("batch_f2", () => {
        F2.nextCastId = 1;
        F2.refundedCastIds = {};
        F2.chargeCreditByAb = {};
        F2.clinkzArchersByOwner = {};
        F2.enigmaSpiritsByOwner = {};
        F2.paCounterGuard = {};
    });
}

const Int = {
    sv(ab: CDOTABaseAbility | undefined, key: string, fb: number): number {
        if (ab === undefined || ab.IsNull()) return fb;
        const v = ab.GetSpecialValueFor(key);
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
            anchor !== u &&
            !anchor.IsNull() &&
            ((typeof anchor.HasScepter === "function" && anchor.HasScepter()) ||
                anchor.HasModifier("modifier_item_ultimate_scepter") ||
                anchor.HasModifier("modifier_item_ultimate_scepter_consumed"))
        );
    },

    hasShard(u: CDOTA_BaseNPC | undefined): boolean {
        if (u === undefined || u.IsNull()) return false;
        if (u.HasModifier("modifier_item_aghanims_shard")) return true;
        if (!Tw.IS_SRV) return false;
        const anchor = Oh.resolveTangibleAllyAnchor(u);
        return anchor !== u && !anchor.IsNull() && anchor.HasModifier("modifier_item_aghanims_shard");
    },

    isProjectedCast(u: CDOTA_BaseNPC | undefined): boolean {
        if (!Tw.IS_SRV || u === undefined || u.IsNull()) return false;
        return Oh.isSyntheticOrProxyCast(u) || u.GetUnitName() === "npc_ot_omg_vfx_carrier";
    },

    isCombatActive(u: CDOTA_BaseNPC | undefined): boolean {
        if (!Tw.IS_SRV || u === undefined || u.IsNull()) return false;
        return Oh.isActiveCombatOrFreePractice(Oh.resolveTangibleAllyAnchor(u), true);
    },

    playSfx(soundName: string, emitter: CDOTA_BaseNPC | undefined, minIntervalSec = 0.12, maxPerTick = 3): void {
        if (!Tw.IS_SRV || emitter === undefined || emitter.IsNull()) return;
        Tw.getItemEventHub()?.emitCombatSound(soundName, emitter, minIntervalSec, maxPerTick);
    },

    isSingleTargetHit(event: ModifierAttackEvent): boolean {
        const inf = event.inflictor;
        if (inf === undefined || inf.IsNull()) {
            return event.damage_category === DamageCategory.ATTACK;
        }
        const beh = getSafeBehaviorBits(inf);
        return (beh & AbilityBehavior.UNIT_TARGET) !== 0 && (beh & AbilityBehavior.AOE) === 0;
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
        if (dist > 1) {
            return { ux: dx / dist, uy: dy / dist, dist };
        }
        const fwd = caster.GetForwardVector();
        const fl = math.sqrt(fwd.x * fwd.x + fwd.y * fwd.y);
        return fl > 0.01 ? { ux: fwd.x / fl, uy: fwd.y / fl, dist: 0 } : { ux: 1, uy: 0, dist: 0 };
    },

    clampDest(origin: Vector, rawDest: Vector, maxDist: number, caster: CDOTA_BaseNPC): Vector {
        const dir = Int.dir2D(origin, rawDest, caster);
        if (dir.dist <= maxDist) return GetGroundPosition(rawDest, caster);
        return GetGroundPosition(Vector(origin.x + dir.ux * maxDist, origin.y + dir.uy * maxDist, origin.z), caster);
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

    findTangibleAllies(
        caster: CDOTA_BaseNPC,
        center: Vector,
        radius: number,
        alwaysIncludeAnchor: boolean,
    ): CDOTA_BaseNPC[] {
        if (!Tw.IS_SRV || caster.IsNull() || radius <= 0) return [];
        const raw = FindUnitsInRadius(
            caster.GetTeamNumber(),
            center,
            undefined,
            radius,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.CLOSEST,
            false,
        );
        const anchor = alwaysIncludeAnchor ? Oh.resolveTangibleAllyAnchor(caster) : undefined;
        let foundAnchor = false;
        let count = 0;
        for (let i = 0; i < raw.length; i++) {
            const u = raw[i];
            if (
                u === undefined ||
                u.IsNull() ||
                !u.IsAlive() ||
                u.IsInvulnerable() ||
                u.IsOutOfGame() ||
                u.IsBuilding() ||
                u.IsOther() ||
                Oh.isUnitDefeatedOrDead(u) ||
                u.GetUnitName() === "npc_ot_omg_vfx_carrier" ||
                !Tw.isEligibleCombatRecipient(u, caster)
            ) {
                continue;
            }
            if (u === anchor) foundAnchor = true;
            raw[count++] = u;
        }
        while (raw.length > count) raw.pop();
        if (anchor !== undefined && !foundAnchor && !anchor.IsNull() && anchor.IsAlive() && !Oh.isUnitDefeatedOrDead(anchor)) {
            raw.push(anchor);
        }
        return raw;
    },

    healUnit(target: CDOTA_BaseNPC | undefined, ab: CDOTABaseAbility | undefined, amount: number, credit?: HealCredit): void {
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
        if (
            !Tw.IS_SRV ||
            maxPull <= 0 ||
            enemy.IsNull() ||
            !enemy.IsAlive() ||
            enemy.IsMagicImmune() ||
            enemy.IsDebuffImmune() ||
            Oh.isDisplacementImmuneUnit(enemy)
        ) {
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
            dist < 0 ||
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

    isNormalExecutableCreep(u: CDOTA_BaseNPC | undefined): boolean {
        if (!Tw.IS_SRV || u === undefined || u.IsNull() || !u.IsAlive()) return false;
        if (
            Oh.isBossUnit(u) ||
            Oh.isCaptainOrEliteUnit(u) ||
            Oh.isTrainingDummyUnit(u) ||
            Tw.isBossConstructTarget(u) ||
            u.IsRealHero() ||
            u.IsHero() ||
            u.IsAncient() ||
            u.IsBuilding() ||
            u.IsOther()
        ) {
            return false;
        }
        return true;
    },

    executeUnitSafely(caster: CDOTA_BaseNPC, victim: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined): void {
        if (!Tw.IS_SRV || victim.IsNull() || !victim.IsAlive()) return;
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            hub.executePersistentSafeLethalKill(victim, caster, ab);
        } else {
            Oh.dealOverhaulSpellDamage(
                caster,
                victim,
                ab,
                victim.GetHealth() + Oh.hook.executionSurplus,
                DamageTypes.PURE,
                DamageFlag.NO_DAMAGE_MULTIPLIERS,
            );
        }
    },

    nextCastToken(): number {
        const id = F2.nextCastId;
        F2.nextCastId = id + 1;
        return id;
    },

    advanceAbilityCooldown(ab: CDOTABaseAbility | undefined, shaveSec: number, chargeFrac: number): boolean {
        if (!Tw.IS_SRV || ab === undefined || ab.IsNull()) return false;
        const abLv = math.max(0, ab.GetLevel() - 1);
        const maxC = typeof ab.GetMaxAbilityCharges === "function" ? ab.GetMaxAbilityCharges(abLv) : 0;
        if (maxC > 0) {
            if (typeof ab.GetCurrentAbilityCharges !== "function" || typeof ab.SetCurrentAbilityCharges !== "function") {
                return false;
            }
            const curC = ab.GetCurrentAbilityCharges();
            if (curC >= maxC) return false;
            const rem = ab.GetCooldownTimeRemaining();
            const restore =
                typeof ab.GetAbilityChargeRestoreTime === "function" ? ab.GetAbilityChargeRestoreTime(abLv) : 0;
            const effShave = shaveSec > 0 ? shaveSec : restore * chargeFrac;
            if (rem > 0.05 && effShave >= rem - 0.05) {
                ab.SetCurrentAbilityCharges(math.min(maxC, curC + 1));
                return true;
            }
            const abIdx = Oh.entIdxOf(ab);
            if (abIdx < 0) return false;
            const frac = chargeFrac > 0 ? chargeFrac : restore > 0.1 ? shaveSec / restore : 0.25;
            const nextCredit = (F2.chargeCreditByAb[abIdx] ?? 0) + frac;
            if (nextCredit >= 1.0) {
                F2.chargeCreditByAb[abIdx] = nextCredit - 1.0;
                ab.SetCurrentAbilityCharges(math.min(maxC, curC + 1));
                return true;
            }
            F2.chargeCreditByAb[abIdx] = nextCredit;
            return false;
        }
        const rem = ab.GetCooldownTimeRemaining();
        if (rem <= 0.05) return false;
        const effShave = shaveSec > 0 ? shaveSec : rem * chargeFrac;
        if (effShave <= 0.01) return false;
        const next = math.max(0, rem - effShave);
        ab.EndCooldown();
        if (next > 0.05) {
            ab.StartCooldown(next);
        }
        return true;
    },

    refundCooldownPct(ab: CDOTABaseAbility | undefined, pct: number, castId: number): boolean {
        if (!Tw.IS_SRV || pct <= 0 || ab === undefined || ab.IsNull()) return false;
        if (castId > 0) {
            if (F2.refundedCastIds[castId] === true) return false;
            F2.refundedCastIds[castId] = true;
        }
        return Int.advanceAbilityCooldown(ab, 0, pct * 0.01);
    },

    shaveCooldownSec(ab: CDOTABaseAbility | undefined, sec: number): boolean {
        if (!Tw.IS_SRV || sec <= 0 || ab === undefined || ab.IsNull()) return false;
        return Int.advanceAbilityCooldown(ab, sec, 0);
    },

    removeSummonUnit(u: CDOTA_BaseNPC | undefined): void {
        if (!Tw.IS_SRV || u === undefined || u.IsNull()) return;
        Oh.acquireNoDraw(u, "overhaul_remove");
        const bridge = Oh.getRosterBridgeLazy();
        if (bridge !== undefined) bridge.safeRemoveEntity(u);
        else Oh.safeRemoveOverhaulUnit(u);
    },

    pruneSummonList(list: CDOTA_BaseNPC[] | undefined): CDOTA_BaseNPC[] {
        if (list === undefined) return [];
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const u = list[i];
            if (u !== undefined && !u.IsNull() && u.IsAlive() && !Oh.isUnitDefeatedOrDead(u)) {
                list[w++] = u;
            }
        }
        while (list.length > w) list.pop();
        return list;
    },

    trackOwnerSummon(
        map: Record<number, CDOTA_BaseNPC[] | undefined>,
        owner: CDOTA_BaseNPC,
        summon: CDOTA_BaseNPC,
        maxCap: number,
    ): void {
        const idx = Oh.entIdxOf(owner);
        if (idx < 0) return;
        const list = Int.pruneSummonList(map[idx]);
        while (list.length >= maxCap && list.length > 0) {
            const oldest = list.shift();
            Int.removeSummonUnit(oldest);
        }
        list.push(summon);
        map[idx] = list;
    },

    issueInitialSummonOrder(unit: CDOTA_BaseNPC, owner: CDOTA_BaseNPC): void {
        if (!Tw.IS_SRV || unit.IsNull() || !unit.IsAlive()) return;
        const preferred = !owner.IsNull() && owner.IsAlive() ? owner.GetAttackTarget() : undefined;
        if (
            preferred !== undefined &&
            !preferred.IsNull() &&
            preferred.IsAlive() &&
            !preferred.IsInvulnerable() &&
            !preferred.IsAttackImmune() &&
            !Oh.isUnitDefeatedOrDead(preferred)
        ) {
            ExecuteOrderFromTable({
                UnitIndex: unit.entindex(),
                OrderType: UnitOrder.ATTACK_TARGET,
                TargetIndex: preferred.entindex(),
            });
            return;
        }
        const pos = unit.GetAbsOrigin();
        const near = Oh.pickClosestEnemy(
            Oh.queryOverhaulEnemies(unit.GetTeamNumber(), pos, 1400, false, true),
            pos.x,
            pos.y,
        );
        if (near !== undefined && !near.IsNull()) {
            ExecuteOrderFromTable({
                UnitIndex: unit.entindex(),
                OrderType: UnitOrder.ATTACK_TARGET,
                TargetIndex: near.entindex(),
            });
        } else {
            ExecuteOrderFromTable({
                UnitIndex: unit.entindex(),
                OrderType: UnitOrder.ATTACK_MOVE,
                Position: !owner.IsNull() ? owner.GetAbsOrigin() : pos,
            });
        }
    },

    ensureFocusBridge(owner: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined, dur: number): void {
        if (!Tw.IS_SRV || owner.IsNull() || !owner.IsAlive()) return;
        const existing = owner.FindModifierByName("modifier_ot_oh_f2_summon_focus");
        const effDur =
            existing !== undefined && !existing.IsNull() ? math.max(existing.GetRemainingTime(), dur) : dur;
        owner.AddNewModifier(owner, ab, "modifier_ot_oh_f2_summon_focus", { duration: effDur });
    },
};

// Shared O(1) owner ON_ATTACK_LANDED focus-fire forwarder for Clinkz Archers & Enigma Forge Spirits (0 Hz polling).
@registerModifier(MOD_FILE, "modifier_ot_oh_f2_summon_focus")
class modifier_ot_oh_f2_summon_focus extends BaseModifier {
    private nextSyncAt = 0;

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
            Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttack, true);
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
    private forwardList(list: CDOTA_BaseNPC[] | undefined, target: CDOTA_BaseNPC): void {
        if (list === undefined || list.length === 0) return;
        const clean = Int.pruneSummonList(list);
        const tIdx = target.entindex();
        for (let i = 0; i < clean.length; i++) {
            const u = clean[i];
            const cur = u.GetAttackTarget();
            if (cur === undefined || cur.IsNull() || !cur.IsAlive() || cur !== target) {
                ExecuteOrderFromTable({
                    UnitIndex: u.entindex(),
                    OrderType: UnitOrder.ATTACK_TARGET,
                    TargetIndex: tIdx,
                });
            }
        }
    }
    private onOwnerAttack(params: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
        const p = this.GetParent();
        const t = params.target;
        if (
            p === undefined ||
            p.IsNull() ||
            !t.IsAlive() ||
            t.IsInvulnerable() ||
            t.IsAttackImmune() ||
            t.GetTeamNumber() === p.GetTeamNumber()
        ) {
            return;
        }
        const now = GameRules.GetGameTime();
        if (now < this.nextSyncAt) return;
        this.nextSyncAt = now + 0.45;
        const idx = Oh.entIdxOf(p);
        if (idx < 0) return;
        this.forwardList(F2.clinkzArchersByOwner[idx], t);
        this.forwardList(F2.enigmaSpiritsByOwner[idx], t);
    }
}

// ============================================================================
// GROUP 1: Hoodwink, Timbersaw, Ancient Apparition, Shadow Demon
// ============================================================================

function registerBatchF2Group1(): void {
    // ------------------------------------------------------------------------
    // 1. HOODWINK — `ot_hoodwink_sharpshooter` (`hoodwink_deadeye_bolt`, +Scepter)
    // ------------------------------------------------------------------------

    @registerAbility("ot_hoodwink_sharpshooter")
    class ot_hoodwink_sharpshooter extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 180);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const dest = Int.resolveCastCenter(caster, origin, target, cursor, 1300);

            const hasScepter = Int.hasScepter(caster);
            const radius = Int.sv(this, "radius", 180);
            const boltDist = Int.sv(this, "bolt_distance", 1400);
            const baseSpeed = Int.sv(this, "bolt_speed", 2200);
            const scepSpeedPct = hasScepter ? Int.sv(this, "scepter_speed_pct", 40) : 0;
            const boltSpeed = baseSpeed * (1.0 + scepSpeedPct * 0.01);
            const dmg = Oh.special(this, "damage");
            const slowPct = Int.sv(this, "slow_pct", 45) + (hasScepter ? Int.sv(this, "scepter_bonus_slow_pct", 20) : 0);
            const debuffDur =
                Int.sv(this, "debuff_duration", 3.5) + (hasScepter ? Int.sv(this, "scepter_bonus_break_dur", 1.5) : 0);
            const killCdrPct = Int.sv(this, "kill_cdr_pct", 40);
            const castId = Int.nextCastToken();

            const dir = Int.dir2D(origin, dest, caster);
            Int.playSfx("Hero_Hoodwink.Sharpshooter.Projectile", caster, 0.1, 3);

            const abRef = this;
            Oh.launchOverhaulLinearProj({
                caster,
                ability: abRef,
                effectName:
                    "particles/econ/items/hoodwink/hoodwink_2022_immortal/hoodwink_2022_immortal_sharpshooter_projectile_blossom.vpcf",
                origin: Vector(origin.x, origin.y, origin.z + 64),
                dirX: dir.ux,
                dirY: dir.uy,
                distance: boltDist,
                speed: boltSpeed,
                startWidth: radius,
                endWidth: radius,
                dmg: 0,
                dmgType: DamageTypes.MAGICAL,
                onHit(e) {
                    if (
                        e === undefined ||
                        e.IsNull() ||
                        !e.IsAlive() ||
                        e.IsMagicImmune() ||
                        e.IsDebuffImmune() ||
                        e.IsInvulnerable() ||
                        caster.IsNull()
                    ) {
                        return false;
                    }
                    const wasAlive = !Oh.isUnitDefeatedOrDead(e);
                    const isEligibleKill = Oh.countsAsHeroForOverhaul(e, 1);
                    const hit = e.ScriptLookupAttachment("attach_hitloc");
                    const ep = hit > 0 ? e.GetAttachmentOrigin(hit) : e.GetAbsOrigin();
                    Oh.burstFx({
                        path: "particles/econ/items/hoodwink/hoodwink_2022_immortal/hoodwink_2022_immortal_sharpshooter_impact_blossom.vpcf",
                        pos: ep,
                        owner: caster,
                        cp1Pos: ep,
                        extraPosCps: [3, 6, 10],
                    });
                    Int.playSfx("Hero_Hoodwink.Sharpshooter.Target", e, 0.08, 3);
                    Oh.dealOverhaulSpellDamage(caster, e, abRef, dmg, DamageTypes.MAGICAL);
                    if (wasAlive && (e.IsNull() || !e.IsAlive() || Oh.isUnitDefeatedOrDead(e))) {
                        if (isEligibleKill) {
                            Int.refundCooldownPct(abRef, killCdrPct, castId);
                        }
                    } else if (!e.IsNull() && e.IsAlive()) {
                        e.AddNewModifier(caster, abRef, "modifier_ot_oh_hoodwink_deadeye_break", {
                            duration: Tw.scaleEnemyDebuffDur(caster, e, debuffDur),
                            sp: slowPct,
                            cdr: killCdrPct,
                            cid: castId,
                        });
                    }
                    return false;
                },
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_hoodwink_deadeye_break")
    class modifier_ot_oh_hoodwink_deadeye_break extends BaseModifier {
        private slowPct = 45;
        private killCdrPct = 40;
        private castId = 0;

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
            return "hoodwink_sharpshooter";
        }
        private readVals(params?: { sp?: number; cdr?: number; cid?: number }): void {
            const ab = this.GetAbility();
            const scepBonus = Int.hasScepter(this.GetCaster()) ? Int.sv(ab, "scepter_bonus_slow_pct", 20) : 0;
            this.slowPct = params?.sp ?? Int.sv(ab, "slow_pct", 45) + scepBonus;
            this.killCdrPct = params?.cdr ?? Int.sv(ab, "kill_cdr_pct", 40);
            if (params?.cid !== undefined) this.castId = params.cid;
        }
        OnCreated(params?: { sp?: number; cdr?: number; cid?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/hoodwink/hoodwink_2022_immortal/hoodwink_2022_immortal_base_attack_crimson_trail.vpcf",
                    ParticleAttachment.POINT_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 3, p, pos);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_DEATH", this, this.onUnitDeath);
            }
        }
        OnRefresh(params?: { sp?: number; cdr?: number; cid?: number }): void {
            this.readVals(params);
        }
        private onUnitDeath(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && Oh.countsAsHeroForOverhaul(p, 1)) {
                Int.refundCooldownPct(this.GetAbility(), this.killCdrPct, this.castId);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (F2.breakStates ??= { [ModifierState.PASSIVES_DISABLED]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.hoodwinkBreakFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.slowPct;
        }
    }

    // ------------------------------------------------------------------------
    // 2. TIMBERSAW — `ot_shredder_chakram` (`shredder_saw_boomerang`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_shredder_chakram")
    class ot_shredder_chakram extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 300);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const dest = Int.resolveCastCenter(caster, origin, target, cursor, 1000);

            const radius = Int.sv(this, "radius", 300);
            const passDmg = Oh.special(this, "pass_damage");
            const dps = Oh.special(this, "dps");
            const duration = Int.sv(this, "duration", 4.5);
            const tickInt = math.max(0.2, Int.sv(this, "tick_interval", 0.5));
            const slowPct = Int.sv(this, "slow_pct", 35);
            const speed = Int.sv(this, "travel_speed", 950);
            const maxDist = Int.sv(this, "max_travel_dist", 1200);
            const twinPct = Int.sv(this, "twin_dmg_pct", 75) * 0.01;
            const twinOffset = Int.sv(this, "twin_offset", 115);
            const passSlowDur = Int.sv(this, "pass_slow_duration", 1.2);

            Int.playSfx("Hero_Shredder.Chakram.Cast", caster, 0.12, 3);

            const dir = Int.dir2D(origin, dest, caster);
            const dist1 = math.max(64, math.min(maxDist, dir.dist));
            const land1 = GetGroundPosition(
                Vector(origin.x + dir.ux * dist1, origin.y + dir.uy * dist1, origin.z),
                caster,
            );
            const perpX = -dir.uy;
            const perpY = dir.ux;
            const rawDest2 = Vector(land1.x + perpX * twinOffset, land1.y + perpY * twinOffset, land1.z);
            const dir2 = Int.dir2D(origin, rawDest2, caster);
            const dist2 = math.max(64, math.min(maxDist, dir2.dist));
            const land2 = GetGroundPosition(
                Vector(origin.x + dir2.ux * dist2, origin.y + dir2.uy * dist2, origin.z),
                caster,
            );

            launchOutboundSaw(caster, this, origin, dir.ux, dir.uy, dist1, speed, radius, passDmg, slowPct, passSlowDur, false);
            launchOutboundSaw(
                caster,
                this,
                origin,
                dir2.ux,
                dir2.uy,
                dist2,
                speed,
                radius,
                passDmg * twinPct,
                slowPct,
                passSlowDur,
                true,
            );

            const travelSec = math.max(0.05, math.max(dist1, dist2) / math.max(200, speed));
            const abRef = this;
            Oh.scheduleOverhaulTimer(travelSec, () => {
                if (caster.IsNull() || !caster.IsAlive() || abRef.IsNull() || !Int.isCombatActive(caster)) {
                    return undefined;
                }
                const thinker = CreateModifierThinker(
                    caster,
                    abRef,
                    "modifier_ot_oh_shredder_saw_thinker",
                    {
                        duration: duration + 0.05,
                        r: radius,
                        td: dps * tickInt,
                        pd: passDmg,
                        ti: tickInt,
                        sp: slowPct,
                        spd: speed,
                        md: maxDist,
                        tp: twinPct,
                        psd: passSlowDur,
                        maxt: math.max(1, math.floor(duration / tickInt + 0.001)),
                        x2: land2.x,
                        y2: land2.y,
                        z2: land2.z,
                    },
                    land1,
                    caster.GetTeamNumber(),
                    false,
                );
                Oh.registerTransientOverhaulEntity(thinker);
                return undefined;
            });
        }
    }

    function launchOutboundSaw(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        origin: Vector,
        dirX: number,
        dirY: number,
        travelDist: number,
        speed: number,
        radius: number,
        passDmg: number,
        slowPct: number,
        passSlowDur: number,
        isBlue: boolean,
    ): void {
        if (isBlue) {
            Oh.launchOverhaulLinearProj({
                caster,
                ability: ab,
                effectName: "particles/econ/items/shredder/hero_shredder_icefx/shredder_chakram_ice.vpcf",
                origin,
                dirX,
                dirY,
                distance: travelDist,
                speed,
                startWidth: radius * 0.85,
                endWidth: radius * 0.85,
                dmg: 0,
                dmgType: DamageTypes.PURE,
                onHit(e) {
                    if (e === undefined || e.IsNull() || !e.IsAlive() || caster.IsNull()) return false;
                    Oh.burstFx({
                        path: "particles/econ/events/fall_2022/shivas/shivas_guard_fall2022_impact_2_flek.vpcf",
                        ent: e,
                        owner: caster,
                    });
                    Int.playSfx("Hero_Shredder.Chakram.Target", e, 0.08, 3);
                    Oh.dealOverhaulSpellDamage(caster, e, ab, passDmg, DamageTypes.PURE);
                    if (!e.IsNull() && e.IsAlive()) Oh.applyGenericMsSlow(e, caster, ab, slowPct, passSlowDur);
                    return false;
                },
            });
            return;
        }
        Oh.launchOverhaulLinearProj({
            caster,
            ability: ab,
            effectName: "particles/econ/items/shredder/timber_controlled_burn/timber_controlled_burn_timberchain_trail.vpcf",
            origin,
            dirX,
            dirY,
            distance: travelDist,
            speed,
            startWidth: radius * 0.85,
            endWidth: radius * 0.85,
            dmg: 0,
            dmgType: DamageTypes.PURE,
            onHit(e) {
                if (e === undefined || e.IsNull() || !e.IsAlive() || caster.IsNull()) return false;
                Oh.burstFx({
                    path: "particles/econ/items/shredder/timber_controlled_burn/timber_cb_amb_sp.vpcf",
                    ent: e,
                    owner: caster,
                });
                Int.playSfx("Hero_Shredder.Chakram.Target", e, 0.08, 3);
                Oh.dealOverhaulSpellDamage(caster, e, ab, passDmg, DamageTypes.PURE);
                if (!e.IsNull() && e.IsAlive()) Oh.applyGenericMsSlow(e, caster, ab, slowPct, passSlowDur);
                return false;
            },
        });
    }

    function recallSingleSaw(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        startPos: Vector,
        retPos: Vector,
        rad: number,
        passDmg: number,
        slowPct: number,
        passSlowDur: number,
        speed: number,
        maxDist: number,
        isBlue: boolean,
    ): void {
        const dir = Int.dir2D(startPos, retPos, caster);
        const retDist = math.max(32, math.min(maxDist, dir.dist));
        const endPos = Vector(startPos.x + dir.ux * retDist, startPos.y + dir.uy * retDist, retPos.z);
        const recall = Oh.createSpellParticle(
            "particles/econ/items/shredder/hero_shredder_icefx/shredder_chakram_return_ice.vpcf",
            ParticleAttachment.WORLDORIGIN,
            Int.fxOwner(caster),
        );
        ParticleManager.SetParticleControl(recall, 0, startPos);
        ParticleManager.SetParticleControl(recall, 1, startPos);
        ParticleManager.SetParticleControl(recall, 2, Vector(speed, 0, 0));
        ParticleManager.SetParticleControl(recall, 3, startPos);
        ParticleManager.SetParticleControl(recall, 5, Vector(rad, 0, 0));
        ParticleManager.SetParticleControl(recall, 6, endPos);
        Tw.destroyTimedParticle(recall, math.max(0.08, retDist / math.max(200, speed)));
        Oh.launchOverhaulLinearProj({
            caster,
            ability: ab,
            effectName: "",
            origin: startPos,
            dirX: dir.ux,
            dirY: dir.uy,
            distance: retDist,
            speed,
            startWidth: rad * 0.85,
            endWidth: rad * 0.85,
            dmg: 0,
            dmgType: DamageTypes.PURE,
            onHit(e) {
                if (e === undefined || e.IsNull() || !e.IsAlive() || caster.IsNull()) return false;
                if (isBlue) {
                    Oh.burstFx({
                        path: "particles/econ/events/fall_2022/shivas/shivas_guard_fall2022_impact_2_flek.vpcf",
                        ent: e,
                        owner: caster,
                    });
                } else {
                    Oh.burstFx({
                        path: "particles/econ/items/shredder/timber_controlled_burn/timber_cb_amb_sp.vpcf",
                        ent: e,
                        owner: caster,
                    });
                }
                Oh.dealOverhaulSpellDamage(caster, e, ab, passDmg, DamageTypes.PURE);
                if (!e.IsNull() && e.IsAlive()) Oh.applyGenericMsSlow(e, caster, ab, slowPct, passSlowDur);
                return false;
            },
        });
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_shredder_saw_thinker")
    class modifier_ot_oh_shredder_saw_thinker extends BaseModifier {
        private rad = 300;
        private tickDmg = 0;
        private passDmg = 0;
        private tickInt = 0.5;
        private slowPct = 35;
        private speed = 950;
        private maxDist = 1200;
        private twinPct = 0.75;
        private passSlowDur = 1.2;
        private ticksLeft = 9;
        private pos2 = Vector(0, 0, 0);

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: {
            r?: number;
            td?: number;
            pd?: number;
            ti?: number;
            sp?: number;
            spd?: number;
            md?: number;
            tp?: number;
            psd?: number;
            maxt?: number;
            x2?: number;
            y2?: number;
            z2?: number;
        }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.rad = params?.r ?? Int.sv(ab, "radius", 300);
            this.tickInt = math.max(0.2, params?.ti ?? Int.sv(ab, "tick_interval", 0.5));
            this.tickDmg = params?.td ?? Oh.special(ab, "dps") * this.tickInt;
            this.passDmg = params?.pd ?? Oh.special(ab, "pass_damage");
            this.slowPct = params?.sp ?? Int.sv(ab, "slow_pct", 35);
            this.speed = params?.spd ?? Int.sv(ab, "travel_speed", 950);
            this.maxDist = params?.md ?? Int.sv(ab, "max_travel_dist", 1200);
            this.twinPct = params?.tp ?? Int.sv(ab, "twin_dmg_pct", 75) * 0.01;
            this.passSlowDur = params?.psd ?? Int.sv(ab, "pass_slow_duration", 1.2);
            this.ticksLeft = params?.maxt ?? 9;

            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (parent === undefined || parent.IsNull() || caster === undefined || caster.IsNull() || !caster.IsAlive()) {
                this.Destroy();
                return;
            }
            const pos1 = parent.GetAbsOrigin();
            this.pos2 = params?.x2 !== undefined ? Vector(params.x2, params.y2 ?? pos1.y, params.z2 ?? pos1.z) : pos1;

            const fx1 = Oh.createSpellParticle(
                "particles/econ/items/shredder/timber_controlled_burn/timber_controlled_burn_timberchain_trail.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControl(fx1, 0, pos1);
            ParticleManager.SetParticleControl(fx1, 1, pos1);
            ParticleManager.SetParticleControl(fx1, 3, pos1);
            ParticleManager.SetParticleControl(fx1, 4, Vector(this.rad, 0, 0));
            this.AddParticle(fx1, false, false, -1, false, false);

            const fx2 = Oh.createSpellParticle(
                "particles/econ/items/shredder/hero_shredder_icefx/shredder_chakram_spin_ice.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControl(fx2, 0, this.pos2);
            ParticleManager.SetParticleControl(fx2, 3, this.pos2);
            ParticleManager.SetParticleControl(fx2, 5, Vector(this.rad, 0, 0));
            this.AddParticle(fx2, false, false, -1, false, false);

            this.pulseBoth();
            if (!this.IsNull()) {
                this.StartIntervalThink(this.tickInt);
            }
        }
        private pulseZone(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility | undefined, pos: Vector, dmg: number): void {
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pos, this.rad, false);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Oh.dealOverhaulSpellDamage(caster, e, ab, dmg, DamageTypes.PURE);
                if (!e.IsNull() && e.IsAlive()) {
                    Oh.applyGenericMsSlow(e, caster, ab, this.slowPct, this.tickInt + 0.35);
                }
            }
        }
        private pulseBoth(): void {
            if (this.ticksLeft <= 0) return;
            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (
                parent === undefined ||
                parent.IsNull() ||
                caster === undefined ||
                caster.IsNull() ||
                !caster.IsAlive() ||
                !Int.isCombatActive(caster)
            ) {
                this.Destroy();
                return;
            }
            this.ticksLeft -= 1;
            const ab = this.GetAbility();
            this.pulseZone(caster, ab, parent.GetAbsOrigin(), this.tickDmg);
            this.pulseZone(caster, ab, this.pos2, this.tickDmg * this.twinPct);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            this.pulseBoth();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const parent = this.GetParent();
            const caster = this.GetCaster();
            if (
                this.GetRemainingTime() <= FrameTime() + 0.05 &&
                parent !== undefined &&
                !parent.IsNull() &&
                caster !== undefined &&
                !caster.IsNull() &&
                caster.IsAlive() &&
                Int.isCombatActive(caster)
            ) {
                const anchor = Oh.resolveTangibleAllyAnchor(caster);
                if (!anchor.IsNull() && anchor.IsAlive()) {
                    const retPos = anchor.GetAbsOrigin();
                    const ab = this.GetAbility();
                    Int.playSfx("Hero_Shredder.Chakram.Return", caster, 0.12, 3);
                    recallSingleSaw(
                        caster,
                        ab,
                        parent.GetAbsOrigin(),
                        retPos,
                        this.rad,
                        this.passDmg,
                        this.slowPct,
                        this.passSlowDur,
                        this.speed,
                        this.maxDist,
                        false,
                    );
                    recallSingleSaw(
                        caster,
                        ab,
                        this.pos2,
                        retPos,
                        this.rad,
                        this.passDmg * this.twinPct,
                        this.slowPct,
                        this.passSlowDur,
                        this.speed,
                        this.maxDist,
                        true,
                    );
                }
            }
            Oh.safeRemoveOverhaulUnit(parent);
        }
    }

    // ------------------------------------------------------------------------
    // 3. ANCIENT APPARITION — `ot_ancient_apparition_ice_blast` (`aa_hailstorm_comet`, +Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_ancient_apparition_ice_blast")
    class ot_ancient_apparition_ice_blast extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 450);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const rawDest = Int.resolveCastCenter(caster, origin, target, cursor, 1400);
            const maxRange = math.max(1400, this.GetCastRange(origin, target) + caster.GetCastRangeBonus());
            const dest = Int.clampDest(origin, rawDest, maxRange, caster);

            const radius = Int.sv(this, "radius", 450);
            const impactDmg = Oh.special(this, "impact_damage");
            const dotDps = Oh.special(this, "dot_dps");
            const frostDur = Int.sv(this, "frost_duration", 6.0);
            const shatterPct = Int.sv(this, "shatter_pct", 10);
            const bossShatterDmg = Oh.special(this, "boss_shatter_dmg");
            const vortexRad = math.min(radius, Int.sv(this, "vortex_radius", 380));
            const vortexDpsPct = Int.sv(this, "vortex_dps_pct", 30);
            const vortexSlow = Int.sv(this, "vortex_slow_pct", 25);
            const vortexMr = Int.sv(this, "vortex_mr_red", 20);
            const hasShard = Int.hasShard(caster);
            let shardFreezeDur = 0;
            if (hasShard) {
                const cfPct = Int.sv(this, "shard_cold_feet_pct", 60);
                const cfAb = Oh.findAbilityOrOverhaul(caster, "ancient_apparition_cold_feet");
                if (cfAb !== undefined && !cfAb.IsNull() && cfAb.GetLevel() > 0) {
                    shardFreezeDur =
                        Oh.getLinkedAbilitySpecial(caster, "ancient_apparition_cold_feet", "stun_duration", 1) *
                        (cfPct * 0.01);
                } else {
                    shardFreezeDur = Int.sv(this, "shard_fallback_freeze_dur", 1.5);
                }
            }

            const dir = Int.dir2D(origin, dest, caster);
            const travelDist = math.max(120, dir.dist);
            const speed = math.max(1600, travelDist / 0.42);
            const travelSec = math.min(0.42, math.max(0.12, travelDist / speed));
            const startPos = Vector(origin.x, origin.y, origin.z + 96);

            Int.playSfx("Hero_Ancient_Apparition.IceBlastRelease.Cast", caster, 0.12, 2);
            const blast = Oh.createSpellParticle(
                "particles/econ/items/ancient_apparition/aa_blast_ti_5/ancient_apparition_ice_blast_final_ti5.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControlTransformForward(blast, 0, startPos, Vector(dir.ux, dir.uy, 0));
            ParticleManager.SetParticleControl(
                blast,
                1,
                Vector((dest.x - origin.x) / travelSec, (dest.y - origin.y) / travelSec, 0),
            );
            ParticleManager.SetParticleControl(blast, 3, startPos);
            ParticleManager.SetParticleControl(blast, 5, Vector(travelSec, 0, 0));
            Tw.destroyTimedParticle(blast, travelSec);

            const abRef = this;
            Oh.scheduleOverhaulTimer(travelSec, () => {
                if (caster.IsNull() || abRef.IsNull() || !Int.isCombatActive(caster)) return undefined;
                Oh.burstFx({
                    path: "particles/econ/items/ancient_apparition/aa_blast_ti_5/ancient_apparition_ice_blast_sphere_final_explosion_smoke_ti5.vpcf",
                    pos: dest,
                    owner: caster,
                });
                Int.playSfx("Hero_Ancient_Apparition.IceBlast.Target", caster, 0.12, 3);

                // Frostbite anti-heal & shatter pierce Debuff Immunity; magical impact damage & Shard stun check !IsMagicImmune.
                const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), dest, radius, false);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (!e.IsMagicImmune() && !e.IsDebuffImmune()) {
                        Oh.dealOverhaulSpellDamage(caster, e, abRef, impactDmg, DamageTypes.MAGICAL);
                    }
                    if (!e.IsNull() && e.IsAlive()) {
                        if (shardFreezeDur > 0 && !e.IsMagicImmune() && !e.IsDebuffImmune()) {
                            e.AddNewModifier(caster, abRef, "modifier_stunned", {
                                duration: Tw.scaleEnemyDebuffDur(caster, e, shardFreezeDur),
                            });
                        }
                        e.AddNewModifier(caster, abRef, "modifier_ot_oh_aa_frostbite_curse", {
                            duration: Tw.scaleEnemyDebuffDur(caster, e, frostDur),
                            dps: dotDps,
                            sp: shatterPct,
                            bsd: bossShatterDmg,
                        });
                    }
                }

                Int.playSfx("Hero_Ancient_Apparition.IceVortex", caster, 0.15, 2);
                const thinker = CreateModifierThinker(
                    caster,
                    abRef,
                    "modifier_ot_oh_aa_cold_vortex_thinker",
                    {
                        duration: frostDur,
                        r: vortexRad,
                        td: dotDps * (vortexDpsPct * 0.01) * 0.5,
                        mr: vortexMr,
                        sp: vortexSlow,
                    },
                    dest,
                    caster.GetTeamNumber(),
                    false,
                );
                Oh.registerTransientOverhaulEntity(thinker);
                return undefined;
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_aa_frostbite_curse")
    class modifier_ot_oh_aa_frostbite_curse extends BaseModifier {
        private dotDps = 0;
        private shatterPct = 10;
        private bossShatterDmg = 0;
        private shattered = false;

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
            return "ancient_apparition_ice_blast";
        }
        private readVals(params?: { dps?: number; sp?: number; bsd?: number }): void {
            const ab = this.GetAbility();
            this.dotDps = params?.dps ?? Oh.special(ab, "dot_dps");
            this.shatterPct = params?.sp ?? Int.sv(ab, "shatter_pct", 10);
            this.bossShatterDmg = params?.bsd ?? Oh.special(ab, "boss_shatter_dmg");
        }
        OnCreated(params?: { dps?: number; sp?: number; bsd?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.shattered = false;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/ancient_apparition/aa_2021_immortal/aa_2021_immortal_chilling_projectile_hit.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 1, p);
                setPfxControlEntHitloc(fx, 3, p);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.checkShatter, true);
                this.checkShatter();
            }
            if (!this.IsNull()) {
                this.StartIntervalThink(1.0);
            }
        }
        OnRefresh(params?: { dps?: number; sp?: number; bsd?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.shattered = false;
            this.checkShatter();
        }
        private checkShatter(): void {
            if (!Tw.IS_SRV || this.shattered) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                c === undefined ||
                c.IsNull() ||
                Oh.isUnitDefeatedOrDead(p)
            ) {
                return;
            }
            if (p.GetHealth() * 100 > p.GetMaxHealth() * this.shatterPct) return;
            this.shattered = true;
            const ab = this.GetAbility();
            Oh.burstFx({
                path: "particles/econ/items/ancient_apparition/ancient_apparation_ti8/ancient_ice_vortex_ti8_start_burst.vpcf",
                ent: p,
                owner: c,
            });
            Int.playSfx("Hero_Ancient_Apparition.IceBlast.Target", p, 0.1, 3);
            if (Oh.isBossUnit(p) || Oh.isTrainingDummyUnit(p) || Tw.isBossConstructTarget(p) || p.IsOther()) {
                Oh.dealOverhaulSpellDamage(c, p, ab, this.bossShatterDmg, DamageTypes.PURE);
            } else {
                Int.executeUnitSafely(c, p, ab);
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull()) {
                this.Destroy();
                return;
            }
            if (!p.IsMagicImmune() && !p.IsDebuffImmune()) {
                Oh.dealOverhaulSpellDamage(c, p, this.GetAbility(), this.dotDps, DamageTypes.MAGICAL);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.aaFrostbiteFuncs ??= [
                ModifierFunction.DISABLE_HEALING,
                Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetDisableHealing(): 0 | 1 {
            return 1;
        }
        GetModifierPropertyRestorationAmplification(): number {
            return -100;
        }
        OnTooltip(): number {
            return this.shatterPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_aa_cold_vortex_debuff")
    class modifier_ot_oh_aa_cold_vortex_debuff extends BaseModifier {
        private mrRed = 20;
        private slowPct = 25;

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
        private readVals(): void {
            const ab = this.GetAbility();
            this.mrRed = Int.sv(ab, "vortex_mr_red", 20);
            this.slowPct = Int.sv(ab, "vortex_slow_pct", 25);
        }
        OnCreated(): void {
            this.readVals();
        }
        OnRefresh(): void {
            this.readVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.aaVortexDebuffFuncs ??= [
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.mrRed;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.mrRed;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_aa_cold_vortex_thinker")
    class modifier_ot_oh_aa_cold_vortex_thinker extends BaseModifier {
        private rad = 380;
        private tickDmg = 0;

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
            return "modifier_ot_oh_aa_cold_vortex_debuff";
        }
        GetAuraRadius(): number {
            return this.rad;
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
            return 0.25;
        }
        OnCreated(params?: { r?: number; td?: number }): void {
            const ab = this.GetAbility();
            this.rad = params?.r ?? Int.sv(ab, "vortex_radius", 380);
            this.tickDmg = params?.td ?? 0;
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull()) {
                this.Destroy();
                return;
            }
            const pos = p.GetAbsOrigin();
            const fxZone = Oh.createSpellParticle(
                "particles/econ/items/ancient_apparition/ancient_apparation_ti8/ancient_ice_vortex_ti8_vortex.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(c),
            );
            ParticleManager.SetParticleControl(fxZone, 0, pos);
            ParticleManager.SetParticleControl(fxZone, 1, pos);
            this.AddParticle(fxZone, false, false, -1, false, false);

            const fxCore = Oh.createSpellParticle(
                "particles/econ/items/ancient_apparition/aa_blast_ti_5/ancient_apparition_ice_blast_sphere_ti5.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(c),
            );
            ParticleManager.SetParticleControl(fxCore, 0, pos);
            ParticleManager.SetParticleControl(fxCore, 3, pos);
            this.AddParticle(fxCore, false, false, -1, false, false);

            this.pulseOnce();
            if (!this.IsNull()) {
                this.StartIntervalThink(0.5);
            }
        }
        private pulseOnce(): void {
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull() || !Int.isCombatActive(c)) {
                this.Destroy();
                return;
            }
            const ab = this.GetAbility();
            const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), p.GetAbsOrigin(), this.rad, true);
            for (let i = 0; i < enemies.length; i++) {
                Oh.dealOverhaulSpellDamage(c, enemies[i], ab, this.tickDmg, DamageTypes.MAGICAL);
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            this.pulseOnce();
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) Oh.safeRemoveOverhaulUnit(this.GetParent());
        }
    }

    // ------------------------------------------------------------------------
    // 4. SHADOW DEMON — `ot_shadow_demon_shadow_poison` (`sd_auto_shadow_poison`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_shadow_demon_shadow_poison")
    class ot_shadow_demon_shadow_poison extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 240);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const travelDist = Int.sv(this, "travel_distance", 1100);
            const dest = Int.resolveCastCenter(caster, origin, target, cursor, travelDist);

            const radius = Int.sv(this, "radius", 240);
            const speed = Int.sv(this, "speed", 1150);
            const hitDmg = Oh.special(this, "hit_damage");
            const stackBaseDmg = Oh.special(this, "stack_base_dmg");
            const maxAutoStacks = math.max(2, math.floor(Int.sv(this, "max_auto_stacks", 4)));
            const poisonDur = Int.sv(this, "poison_duration", 7.0);

            const dir = Int.dir2D(origin, dest, caster);
            Int.playSfx("Hero_ShadowDemon.ShadowPoison.Cast", caster, 0.1, 3);

            const abRef = this;
            Oh.launchOverhaulLinearProj({
                caster,
                ability: abRef,
                effectName:
                    "particles/econ/items/shadow_demon/sd_ti7_shadow_poison/sd_ti7_golden_shadow_poison_proj_ground_cloud.vpcf",
                origin,
                dirX: dir.ux,
                dirY: dir.uy,
                distance: travelDist,
                speed,
                startWidth: radius,
                endWidth: radius,
                dmg: 0,
                dmgType: DamageTypes.MAGICAL,
                onHit(e) {
                    if (
                        e === undefined ||
                        e.IsNull() ||
                        !e.IsAlive() ||
                        e.IsMagicImmune() ||
                        e.IsDebuffImmune() ||
                        e.IsInvulnerable() ||
                        caster.IsNull()
                    ) {
                        return false;
                    }
                    Oh.burstFx({
                        path: "particles/econ/items/shadow_demon/sd_ti7_shadow_poison/sd_ti7_golden_shadow_poison_claw_trail_light.vpcf",
                        ent: e,
                        owner: caster,
                        extraPosCps: [5],
                    });
                    Int.playSfx("Hero_ShadowDemon.ShadowPoison.Impact", e, 0.08, 3);
                    Oh.dealOverhaulSpellDamage(caster, e, abRef, hitDmg, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive()) {
                        e.AddNewModifier(caster, abRef, "modifier_ot_oh_sd_auto_poison", {
                            duration: Tw.scaleEnemyDebuffDur(caster, e, poisonDur),
                            sbd: stackBaseDmg,
                            mas: maxAutoStacks,
                        });
                    }
                    return false;
                },
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_sd_auto_poison")
    class modifier_ot_oh_sd_auto_poison extends BaseModifier {
        private stackBaseDmg = 0;
        private maxAutoStacks = 4;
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
            return "shadow_demon_shadow_poison";
        }
        private readVals(params?: { sbd?: number; mas?: number }): void {
            const ab = this.GetAbility();
            this.stackBaseDmg = params?.sbd ?? Oh.special(ab, "stack_base_dmg");
            this.maxAutoStacks = math.max(2, math.floor(params?.mas ?? Int.sv(ab, "max_auto_stacks", 4)));
        }
        private detonate(fromDestroy: boolean): void {
            if (!Tw.IS_SRV || this.detonated) return;
            this.detonated = true;
            const st = this.GetStackCount();
            this.SetStackCount(0);
            const p = this.GetParent();
            const c = this.GetCaster();
            if (
                st <= 0 ||
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.IsMagicImmune() ||
                p.IsDebuffImmune() ||
                p.IsInvulnerable() ||
                Oh.isUnitDefeatedOrDead(p) ||
                !Oh.isActiveCombatOrFreePractice(p) ||
                c === undefined ||
                c.IsNull() ||
                !Int.isCombatActive(c)
            ) {
                if (!fromDestroy && !this.IsNull()) this.Destroy();
                return;
            }
            const clampedSt = math.min(this.maxAutoStacks + 2, st);
            const burst = this.stackBaseDmg * math.pow(2, clampedSt - 1);
            Oh.burstFx({
                path: "particles/econ/items/shadow_demon/gate_of_hell/gate_of_hell_disruption_beams.vpcf",
                pos: p.GetAbsOrigin(),
                owner: c,
            });
            Int.playSfx("Hero_ShadowDemon.ShadowPoison.Release", p, 0.1, 3);
            Oh.dealOverhaulSpellDamage(c, p, this.GetAbility(), burst, DamageTypes.MAGICAL);
            if (!fromDestroy && !this.IsNull()) {
                this.Destroy();
            }
        }
        OnCreated(params?: { sbd?: number; mas?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.detonated = false;
            this.SetStackCount(1);
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/shadow_demon/sd_ti7_shadow_poison/sd_ti7_golden_shadow_poison_proj_ground.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 3, p);
                setPfxControlEntHitloc(fx, 4, p);
                this.AddParticle(fx, false, false, -1, false, false);
            }
        }
        OnRefresh(params?: { sbd?: number; mas?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV || this.detonated) return;
            const next = this.GetStackCount() + 1;
            this.SetStackCount(next);
            if (next >= this.maxAutoStacks) {
                this.detonate(false);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (!this.detonated && this.GetStackCount() > 0 && this.GetRemainingTime() <= FrameTime() + 0.05) {
                this.detonate(true);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.tooltipOnlyFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            const st = math.max(1, this.GetStackCount());
            return this.stackBaseDmg * math.pow(2, st - 1);
        }
    }
}

// ============================================================================
// GROUP 2: Kunkka, Tusk, Bane, Naga Siren
// ============================================================================

function registerBatchF2Group2(): void {
    // ------------------------------------------------------------------------
    // 5. KUNKKA — `ot_kunkka_x_marks_the_spot` (`kunkka_sea_legs`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_kunkka_x_marks_the_spot")
    class ot_kunkka_x_marks_the_spot extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 500);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const center = caster.GetAbsOrigin();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);

            const radius = Int.sv(this, "radius", 500);
            const duration = Int.sv(this, "duration", 5.0);
            const wakeDmg = Oh.special(this, "wake_damage");
            const torrentInt = Int.sv(this, "torrent_interval", 1.25);
            const torrentRad = Int.sv(this, "torrent_radius", 260);
            const torrentStun = Int.sv(this, "torrent_stun_dur", 0.75);
            const wavePct = Int.sv(this, "wave_dmg_pct", 70) * 0.01;
            const waveDist = Int.sv(this, "wave_distance", 650);
            const waveSpd = Int.sv(this, "wave_speed", 850);
            const waveW = Int.sv(this, "wave_width", 280);
            const waveKb = Int.sv(this, "wave_knockback_dist", 160);

            if (!anchor.IsNull() && anchor.IsAlive()) {
                anchor.AddNewModifier(caster, this, "modifier_ot_oh_kunkka_sea_legs", {
                    duration,
                    r: radius,
                    wd: wakeDmg,
                    ti: torrentInt,
                    tr: torrentRad,
                    ts: torrentStun,
                    wp: wavePct,
                    wdist: waveDist,
                    wspd: waveSpd,
                    ww: waveW,
                    wkb: waveKb,
                });
            }

            const near = Oh.pickClosestEnemy(
                Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, true),
                center.x,
                center.y,
            );
            eruptWakeTorrent(caster, this, near !== undefined ? near.GetAbsOrigin() : center, wakeDmg, torrentRad, torrentStun);

            const dir =
                near !== undefined ? Int.dir2D(center, near.GetAbsOrigin(), anchor) : Int.dir2D(center, center, anchor);
            launchMiniTidalWave(caster, this, center, dir.ux, dir.uy, wakeDmg * wavePct, waveDist, waveSpd, waveW, waveKb);
        }
    }

    function eruptWakeTorrent(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        pos: Vector,
        wakeDmg: number,
        torrentRad: number,
        stunDur: number,
    ): void {
        if (caster.IsNull()) return;
        const gPos = GetGroundPosition(pos, caster);
        Oh.burstFx({
            path: "particles/econ/items/kunkka/divine_anchor/hero_kunkka_dafx_skills/kunkka_spell_torrent_splash_a_impact_fxset.vpcf",
            pos: gPos,
            owner: caster,
        });
        Oh.burstFx({
            path: "particles/econ/items/kunkka/divine_anchor/hero_kunkka_dafx_skills/kunkka_spell_torrent_wave_fxset.vpcf",
            pos: gPos,
            owner: caster,
        });
        Int.playSfx("Ability.Torrent", caster, 0.12, 3);
        const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), gPos, torrentRad, true);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            Oh.dealOverhaulSpellDamage(caster, e, ab, wakeDmg, DamageTypes.MAGICAL);
            if (!e.IsNull() && e.IsAlive()) {
                e.AddNewModifier(caster, ab, "modifier_stunned", {
                    duration: Tw.scaleEnemyDebuffDur(caster, e, stunDur),
                });
                Int.knockbackEnemy(caster, ab, e, gPos.x, gPos.y, gPos.z, 24, 0.45, 135);
            }
        }
    }

    function launchMiniTidalWave(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        origin: Vector,
        dirX: number,
        dirY: number,
        waveDmg: number,
        waveDist: number,
        waveSpd: number,
        waveW: number,
        waveKb: number,
    ): void {
        Int.playSfx("Hero_Kunkka.TidalWave", caster, 0.15, 2);
        Oh.launchOverhaulLinearProj({
            caster,
            ability: ab,
            effectName: "particles/units/heroes/hero_kunkka/kunkka_shard_tidal_wave.vpcf",
            origin,
            dirX,
            dirY,
            distance: waveDist,
            speed: waveSpd,
            startWidth: waveW,
            endWidth: waveW + 40,
            dmg: 0,
            dmgType: DamageTypes.MAGICAL,
            onHit(e, loc) {
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune() || e.IsDebuffImmune() || caster.IsNull()) {
                    return false;
                }
                Oh.dealOverhaulSpellDamage(caster, e, ab, waveDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive()) {
                    Int.knockbackEnemy(caster, ab, e, loc.x - dirX * 120, loc.y - dirY * 120, loc.z, waveKb, 0.4, 20);
                }
                return false;
            },
        });
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_kunkka_sea_legs")
    class modifier_ot_oh_kunkka_sea_legs extends BaseModifier {
        private rad = 500;
        private wakeDmg = 0;
        private torrentRad = 260;
        private torrentStun = 0.75;
        private wavePct = 0.7;
        private waveDist = 650;
        private waveSpd = 850;
        private waveW = 280;
        private waveKb = 160;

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
            return "kunkka_x_marks_the_spot";
        }
        private readVals(params?: {
            r?: number;
            wd?: number;
            tr?: number;
            ts?: number;
            wp?: number;
            wdist?: number;
            wspd?: number;
            ww?: number;
            wkb?: number;
        }): void {
            const ab = this.GetAbility();
            this.rad = params?.r ?? Int.sv(ab, "radius", 500);
            this.wakeDmg = params?.wd ?? Oh.special(ab, "wake_damage");
            this.torrentRad = params?.tr ?? Int.sv(ab, "torrent_radius", 260);
            this.torrentStun = params?.ts ?? Int.sv(ab, "torrent_stun_dur", 0.75);
            this.wavePct = params?.wp ?? Int.sv(ab, "wave_dmg_pct", 70) * 0.01;
            this.waveDist = params?.wdist ?? Int.sv(ab, "wave_distance", 650);
            this.waveSpd = params?.wspd ?? Int.sv(ab, "wave_speed", 850);
            this.waveW = params?.ww ?? Int.sv(ab, "wave_width", 280);
            this.waveKb = params?.wkb ?? Int.sv(ab, "wave_knockback_dist", 160);
        }
        OnCreated(params?: {
            r?: number;
            wd?: number;
            ti?: number;
            tr?: number;
            ts?: number;
            wp?: number;
            wdist?: number;
            wspd?: number;
            ww?: number;
            wkb?: number;
        }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/kunkka/divine_anchor/hero_kunkka_dafx_weapon/kunkka_wep_tide_ring_d.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 11, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(fx, false, false, -1, false, false);
            }
            const ti = math.max(0.4, params?.ti ?? Int.sv(this.GetAbility(), "torrent_interval", 1.25));
            this.StartIntervalThink(ti);
        }
        OnRefresh(params?: {
            r?: number;
            wd?: number;
            ti?: number;
            tr?: number;
            ts?: number;
            wp?: number;
            wdist?: number;
            wspd?: number;
            ww?: number;
            wkb?: number;
        }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            const ti = math.max(0.4, params?.ti ?? Int.sv(this.GetAbility(), "torrent_interval", 1.25));
            this.StartIntervalThink(ti);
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
                !Int.isCombatActive(caster)
            ) {
                return;
            }
            const pPos = parent.GetAbsOrigin();
            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pPos, this.rad, true);
            const target = Oh.pickClosestEnemy(enemies, pPos.x, pPos.y);
            eruptWakeTorrent(
                caster,
                this.GetAbility(),
                target !== undefined ? target.GetAbsOrigin() : pPos,
                this.wakeDmg,
                this.torrentRad,
                this.torrentStun,
            );
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.GetRemainingTime() > FrameTime() + 0.05) return;
            const parent = this.GetParent();
            const caster = this.GetCaster() ?? parent;
            if (
                parent === undefined ||
                parent.IsNull() ||
                !parent.IsAlive() ||
                caster === undefined ||
                caster.IsNull() ||
                !Int.isCombatActive(caster)
            ) {
                return;
            }
            const pPos = parent.GetAbsOrigin();
            const near = Oh.pickClosestEnemy(
                Oh.queryOverhaulEnemies(caster.GetTeamNumber(), pPos, this.rad + 150, true),
                pPos.x,
                pPos.y,
            );
            const dir = near !== undefined ? Int.dir2D(pPos, near.GetAbsOrigin(), parent) : Int.dir2D(pPos, pPos, parent);
            launchMiniTidalWave(
                caster,
                this.GetAbility(),
                pPos,
                dir.ux,
                dir.uy,
                this.wakeDmg * this.wavePct,
                this.waveDist,
                this.waveSpd,
                this.waveW,
                this.waveKb,
            );
        }
    }

    // ------------------------------------------------------------------------
    // 6. TUSK — `ot_tusk_snowball` (`tusk_avalanche_bowl` -> Avalanche Scoop Redesign)
    // ------------------------------------------------------------------------

    @registerAbility("ot_tusk_snowball")
    class ot_tusk_snowball extends BaseAbility {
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
            const dest = Int.resolveCastCenter(caster, origin, target, cursor, 1000);

            const startRad = Int.sv(this, "start_radius", 200);
            const radius = Int.sv(this, "radius", 320);
            const speed = Int.sv(this, "speed", 950);
            const scoopDmg = Oh.special(this, "damage");
            const slamDmg = Oh.special(this, "slam_damage");
            const bonusDmgPer = Oh.special(this, "bonus_dmg_per_enemy");
            const baseStun = Int.sv(this, "stun_duration", 1.0);
            const bonusStunPer = Int.sv(this, "bonus_stun_per_enemy", 0.15);
            const maxPack = math.max(1, math.floor(Int.sv(this, "max_pack_stacks", 6)));

            const dir = Int.dir2D(origin, dest, caster);
            const maxDist = math.max(1000, this.GetCastRange(origin, target) + caster.GetCastRangeBonus());
            const travelDist = math.max(220, math.min(maxDist, dir.dist));
            const endPos = GetGroundPosition(
                Vector(origin.x + dir.ux * travelDist, origin.y + dir.uy * travelDist, origin.z),
                caster,
            );
            const travelSec = math.max(0.14, travelDist / math.max(250, speed));

            Int.playSfx("Hero_Tusk.Snowball.Cast", caster, 0.12, 3);
            const ball = Oh.createSpellParticle(
                "particles/units/heroes/hero_tusk/tusk_snowball.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(caster),
            );
            ParticleManager.SetParticleControlTransformForward(ball, 0, origin, Vector(dir.ux, dir.uy, 0));
            ParticleManager.SetParticleControl(ball, 1, endPos);
            ParticleManager.SetParticleControl(ball, 2, Vector(speed, 0, 0));
            ParticleManager.SetParticleControl(ball, 3, Vector(0, 0, radius));
            ParticleManager.SetParticleControl(ball, 4, endPos);
            ParticleManager.SetParticleControl(ball, 5, Vector(radius, 0, 0));
            Tw.destroyTimedParticle(ball, travelSec);

            const scooped: CDOTA_BaseNPC[] = [];
            const scoopedSet: Record<number, true | undefined> = {};
            const abRef = this;
            Oh.launchOverhaulLinearProj({
                caster,
                ability: abRef,
                effectName: "",
                origin,
                dirX: dir.ux,
                dirY: dir.uy,
                distance: travelDist,
                speed,
                startWidth: startRad,
                endWidth: radius,
                dmg: 0,
                dmgType: DamageTypes.MAGICAL,
                onHit(e) {
                    if (
                        e === undefined ||
                        e.IsNull() ||
                        !e.IsAlive() ||
                        e.IsMagicImmune() ||
                        e.IsDebuffImmune() ||
                        e.IsInvulnerable() ||
                        caster.IsNull()
                    ) {
                        return false;
                    }
                    const eIdx = Oh.entIdxOf(e);
                    if (eIdx >= 0 && scoopedSet[eIdx] !== true) {
                        scoopedSet[eIdx] = true;
                        scooped.push(e);
                    }
                    Int.playSfx("Hero_Tusk.Snowball.Stun", e, 0.08, 3);
                    Oh.dealOverhaulSpellDamage(caster, e, abRef, scoopDmg, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive()) {
                        Int.pullEnemyInward(caster, abRef, e, endPos.x, endPos.y, endPos.z, travelDist * 0.65, math.min(0.45, travelSec));
                    }
                    return false;
                },
            });

            Oh.scheduleOverhaulTimer(travelSec, () => {
                if (caster.IsNull() || abRef.IsNull() || !Int.isCombatActive(caster)) return undefined;
                Oh.burstFx({
                    path: "particles/econ/items/tuskarr/tusk_ti5_immortal/tusk_snowball_destroy.vpcf",
                    pos: endPos,
                    owner: caster,
                    extraPosCps: [3, 4],
                });
                Oh.burstFx({
                    path: "particles/econ/items/tuskarr/tusk_ti5_immortal/tusk_ice_shards_stout_ground_burst.vpcf",
                    pos: endPos,
                    owner: caster,
                    extraPosCps: [8],
                });
                Oh.burstFx({
                    path: "particles/econ/items/tuskarr/tusk_ti9_immortal/tusk_ti9_golden_walruspunch_start_sparks.vpcf",
                    pos: endPos,
                    owner: caster,
                });
                Int.playSfx("Hero_Tusk.Snowball.Stun", caster, 0.12, 3);

                const apexEnemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), endPos, radius, true);
                const pile: CDOTA_BaseNPC[] = [];
                const seen: Record<number, true | undefined> = {};
                for (let i = 0; i < scooped.length; i++) {
                    const e = scooped[i];
                    if (
                        e === undefined ||
                        e.IsNull() ||
                        !e.IsAlive() ||
                        e.IsMagicImmune() ||
                        e.IsDebuffImmune() ||
                        e.IsInvulnerable()
                    ) {
                        continue;
                    }
                    const idx = Oh.entIdxOf(e);
                    if (idx >= 0 && seen[idx] !== true) {
                        seen[idx] = true;
                        pile.push(e);
                    }
                }
                for (let i = 0; i < apexEnemies.length; i++) {
                    const e = apexEnemies[i];
                    if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsMagicImmune() || e.IsDebuffImmune()) continue;
                    const idx = Oh.entIdxOf(e);
                    if (idx >= 0 && seen[idx] !== true) {
                        seen[idx] = true;
                        pile.push(e);
                    }
                }
                const packed = math.min(maxPack, pile.length);
                const totalSlam = slamDmg + bonusDmgPer * packed;
                const totalStun = baseStun + bonusStunPer * packed;
                for (let i = 0; i < pile.length; i++) {
                    const e = pile[i];
                    Int.pullEnemyInward(caster, abRef, e, endPos.x, endPos.y, endPos.z, 260, 0.25);
                    Oh.dealOverhaulSpellDamage(caster, e, abRef, totalSlam, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive() && totalStun > 0) {
                        e.AddNewModifier(caster, abRef, "modifier_stunned", {
                            duration: Tw.scaleEnemyDebuffDur(caster, e, totalStun),
                        });
                    }
                }
                return undefined;
            });
        }
    }

    // ------------------------------------------------------------------------
    // 7. BANE — `ot_bane_nightmare` (`bane_waking_nightmare` -> Nightmare Trance + Waking Dread Redesign)
    // ------------------------------------------------------------------------

    @registerAbility("ot_bane_nightmare")
    class ot_bane_nightmare extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
                return;
            }
            if (target.GetTeamNumber() === caster.GetTeamNumber() || target.IsMagicImmune() || target.IsDebuffImmune()) return;
            if (target.TriggerSpellAbsorb(this)) return;

            const tranceDur = Int.sv(this, "trance_duration", 1.0);
            const breakPct = Int.sv(this, "trance_break_hp_pct", 15);
            const dreadDur = Int.sv(this, "dread_duration", 3.5);
            const lashDmg = Oh.special(this, "backlash_damage");
            const slowPct = Int.sv(this, "slow_pct", 25);
            const healPct = Int.sv(this, "heal_pct", 50);
            const icd = Int.sv(this, "backlash_icd", 0.25);

            Oh.burstFx({
                path: "particles/econ/items/bane/bane_fall20_immortal/bane_fall20_immortal_grip_beam.vpcf",
                ent: target,
                owner: caster,
                extraPosCps: [2, 5, 6],
            });
            Int.playSfx("Hero_Bane.Nightmare", target, 0.12, 2);

            target.AddNewModifier(caster, this, "modifier_ot_oh_bane_nightmare_trance", {
                duration: Tw.scaleEnemyDebuffDur(caster, target, tranceDur),
                bp: breakPct,
                dd: dreadDur,
                ld: lashDmg,
                sp: slowPct,
                hp: healPct,
                icd,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_bane_nightmare_trance")
    class modifier_ot_oh_bane_nightmare_trance extends BaseModifier {
        private breakThresh = 0;
        private accumDmg = 0;
        private dreadDur = 3.5;
        private lashDmg = 0;
        private slowPct = 25;
        private healPct = 50;
        private icd = 0.25;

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
            return "bane_nightmare";
        }
        OnCreated(params?: { bp?: number; dd?: number; ld?: number; sp?: number; hp?: number; icd?: number }): void {
            const ab = this.GetAbility();
            const bp = params?.bp ?? Int.sv(ab, "trance_break_hp_pct", 15);
            this.dreadDur = params?.dd ?? Int.sv(ab, "dread_duration", 3.5);
            this.lashDmg = params?.ld ?? Oh.special(ab, "backlash_damage");
            this.slowPct = params?.sp ?? Int.sv(ab, "slow_pct", 25);
            this.healPct = params?.hp ?? Int.sv(ab, "heal_pct", 50);
            this.icd = params?.icd ?? Int.sv(ab, "backlash_icd", 0.25);
            this.accumDmg = 0;
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                this.breakThresh = math.max(1, p.GetMaxHealth() * (bp * 0.01));
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/bane/slumbering_terror/bane_slumbering_nightmare_hands.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 2, pos);
                setPfxControlEntHitloc(fx, 3, p, pos);
                ParticleManager.SetParticleControl(fx, 12, pos);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onTakeDamage, true);
            }
        }
        private onTakeDamage(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.damage <= 0) return;
            if (Tw.getItemEventHub()?.isReflectOrHpLoss(params.damage_flags)) return;
            this.accumDmg += params.damage;
            if (this.accumDmg >= this.breakThresh && !this.IsNull()) {
                this.Destroy();
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
            if (
                p !== undefined &&
                !p.IsNull() &&
                p.IsAlive() &&
                !p.IsMagicImmune() &&
                !p.IsDebuffImmune() &&
                !Oh.isUnitDefeatedOrDead(p) &&
                c !== undefined &&
                !c.IsNull() &&
                Int.isCombatActive(c)
            ) {
                p.AddNewModifier(c, this.GetAbility(), "modifier_ot_oh_bane_waking_nightmare", {
                    duration: Tw.scaleEnemyDebuffDur(c, p, this.dreadDur),
                    ld: this.lashDmg,
                    sp: this.slowPct,
                    hp: this.healPct,
                    icd: this.icd,
                });
            }
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (F2.stunnedStates ??= { [ModifierState.STUNNED]: true });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_bane_waking_nightmare")
    class modifier_ot_oh_bane_waking_nightmare extends BaseModifier {
        private readonly healCredit = new HealCredit(this);
        private lashDmg = 0;
        private slowPct = 25;
        private healPct = 50;
        private icd = 0.25;
        private nextLashAt = 0;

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
            return "bane_nightmare";
        }
        private readVals(params?: { ld?: number; sp?: number; hp?: number; icd?: number }): void {
            const ab = this.GetAbility();
            this.lashDmg = params?.ld ?? Oh.special(ab, "backlash_damage");
            this.slowPct = params?.sp ?? Int.sv(ab, "slow_pct", 25);
            this.healPct = params?.hp ?? Int.sv(ab, "heal_pct", 50);
            this.icd = params?.icd ?? Int.sv(ab, "backlash_icd", 0.25);
        }
        OnCreated(params?: { ld?: number; sp?: number; hp?: number; icd?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/bane/slumbering_terror/slumbering_terror_nightmare_ringdriver.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 3, p);
                this.AddParticle(fx, false, false, -1, false, false);
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onHostileAttack, true);
                    hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onHostileCast, true);
                }
            }
        }
        OnRefresh(params?: { ld?: number; sp?: number; hp?: number; icd?: number }): void {
            this.readVals(params);
        }
        private triggerBacklash(): void {
            const now = GameRules.GetGameTime();
            if (now < this.nextLashAt) return;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.IsMagicImmune() ||
                p.IsDebuffImmune() ||
                Oh.isUnitDefeatedOrDead(p) ||
                c === undefined ||
                c.IsNull() ||
                !Int.isCombatActive(c)
            ) {
                return;
            }
            this.nextLashAt = now + this.icd;
            const ab = this.GetAbility();
            Oh.burstFx({
                path: "particles/econ/items/bane/bane_fall20_immortal/bane_fall20_immortal_grip_beam.vpcf",
                ent: p,
                owner: c,
                extraPosCps: [2, 5, 6],
            });
            Int.playSfx("Hero_Bane.BrainSap", p, 0.12, 3);
            const dealt = Oh.dealOverhaulSpellDamage(c, p, ab, this.lashDmg, DamageTypes.MAGICAL);
            if (!p.IsNull() && p.IsAlive() && this.slowPct > 0) {
                Oh.applyGenericMsSlow(p, c, ab, this.slowPct, 1.5);
            }
            const anchor = Oh.resolveTangibleAllyAnchor(c);
            if (dealt > 0 && !anchor.IsNull() && anchor.IsAlive()) {
                Int.healUnit(anchor, ab, dealt * (this.healPct * 0.01), this.healCredit);
            }
        }
        private onHostileAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || params.target.GetTeamNumber() === p.GetTeamNumber()) return;
            this.triggerBacklash();
        }
        private onHostileCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
            const castAb = params.ability;
            if (castAb.IsItem() || Tw.SKIP_CAST_ABS[castAb.GetAbilityName()] === true) return;
            this.triggerBacklash();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.tooltipOnlyFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.lashDmg;
        }
    }

    // ------------------------------------------------------------------------
    // 8. NAGA SIREN — `ot_naga_siren_song_of_the_siren` (`naga_sirens_undertow` -> Siren's Lure & Crescendo, +Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_naga_siren_song_of_the_siren")
    class ot_naga_siren_song_of_the_siren extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 750);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) return;

            const radius = Int.sv(this, "radius", 750);
            const dur = Int.sv(this, "duration", 6.0);
            const hasShard = Int.hasShard(caster);

            Oh.burstFx({
                path: "particles/econ/events/frostivus/frostivus_fireworks_explosion_snow.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });
            Oh.burstFx({
                path: "particles/econ/items/naga/naga_ti10_immortal_head/naga_ti10_immortal_song_waves.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });
            EmitSoundOn("Hero_NagaSiren.SongOfTheSiren", anchor);

            anchor.AddNewModifier(caster, this, "modifier_ot_oh_naga_undertow", {
                duration: dur,
                r: radius,
                sh: hasShard ? 1 : 0,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_naga_undertow_debuff")
    class modifier_ot_oh_naga_undertow_debuff extends BaseModifier {
        private slowPct = 40;
        private bossMissPct = 50;
        private isBoss = false;
        private storedDmg = 0;
        private lastSyncedStored = -1;
        private readonly txScratch = { sd: 0, b: 0 };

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
            return "naga_siren_song_of_the_siren";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/naga/naga_prismatic_empress/naga_prismatic_weapon_blade_trail.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private readVals(): void {
            const ab = this.GetAbility();
            this.slowPct = Int.sv(ab, "slow_pct", 40);
            this.bossMissPct = Int.sv(ab, "boss_miss_pct", 50);
        }
        OnCreated(): void {
            this.readVals();
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            this.isBoss = p !== undefined && !p.IsNull() && Oh.isBossUnit(p);
            this.storedDmg = 0;
            this.lastSyncedStored = 0;
            this.SetHasCustomTransmitterData(true);
            this.SendBuffRefreshToClients();
            const c = this.GetCaster();
            if (p !== undefined && !p.IsNull()) {
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onTakeDamage, true);
                if (c !== undefined && !c.IsNull() && c.IsAlive()) {
                    const cp = c.GetAbsOrigin();
                    const lureDist = Int.sv(this.GetAbility(), "lure_distance", 180);
                    Int.pullEnemyInward(c, this.GetAbility(), p, cp.x, cp.y, cp.z, lureDist, 0.5);
                }
            }
        }
        OnRefresh(): void {
            this.readVals();
            if (Tw.IS_SRV) this.SendBuffRefreshToClients();
        }
        AddCustomTransmitterData(): { sd: number; b: number } {
            this.txScratch.sd = math.floor(this.storedDmg);
            this.txScratch.b = this.isBoss ? 1 : 0;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { sd?: number; b?: number } | undefined): void {
            data = unpackNumbers(data);
            if (data?.sd !== undefined) this.storedDmg = data.sd;
            if (data?.b !== undefined) this.isBoss = data.b === 1;
        }
        private onTakeDamage(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.damage <= 0) return;
            if (Tw.getItemEventHub()?.isReflectOrHpLoss(params.damage_flags)) return;
            if (params.inflictor === this.GetAbility()) return;
            this.storedDmg += params.damage;
            const floored = math.floor(this.storedDmg);
            if (floored !== this.lastSyncedStored) {
                this.lastSyncedStored = floored;
                this.SendBuffRefreshToClients();
            }
            const c = this.GetCaster();
            const p = this.GetParent();
            if (c !== undefined && !c.IsNull() && p !== undefined && !p.IsNull()) {
                const aura = c.FindModifierByName("modifier_ot_oh_naga_undertow") as
                    | modifier_ot_oh_naga_undertow
                    | undefined;
                if (aura !== undefined && !aura.IsNull()) {
                    aura.recordHarmonicDamage(p, params.damage);
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            if (this.isBoss) return Tw.EMPTY_MOD_STATES;
            return (F2.disarmStates ??= { [ModifierState.DISARMED]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.nagaDebuffFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.MISS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        GetModifierMiss_Percentage(): number {
            return this.isBoss ? this.bossMissPct : 0;
        }
        OnTooltip(): number {
            return math.floor(this.storedDmg);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_naga_undertow")
    class modifier_ot_oh_naga_undertow extends BaseModifier {
        private readonly pulseCredit = new HealCredit(this);
        private rad = 750;
        private hasShard = false;
        private shardHpPct = 5.0;
        private shardMpPct = 5.0;
        private harmonicDmg!: LuaMap<CDOTA_BaseNPC, number>;
        private recovery!: LuaMap<CDOTA_BaseNPC, { heal: number; mana: number }>;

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
            return "naga_siren_song_of_the_siren";
        }
        IsAura(): boolean {
            return true;
        }
        GetModifierAura(): string {
            return "modifier_ot_oh_naga_undertow_debuff";
        }
        GetAuraRadius(): number {
            return this.rad;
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
            return 0.25;
        }
        recordHarmonicDamage(enemy: CDOTA_BaseNPC, dmg: number): void {
            if (!Tw.IS_SRV || dmg <= 0) return;
            this.harmonicDmg.set(enemy, (this.harmonicDmg.get(enemy) ?? 0) + dmg);
        }
        private readVals(params?: { r?: number; sh?: number }): void {
            const ab = this.GetAbility();
            this.rad = params?.r ?? Int.sv(ab, "radius", 750);
            this.hasShard = (params?.sh ?? (Int.hasShard(this.GetCaster()) ? 1 : 0)) === 1;
            this.shardHpPct = Int.sv(ab, "shard_hp_regen_pct", 5.0);
            this.shardMpPct = Int.sv(ab, "shard_mana_regen_pct", 5.0);
        }
        OnCreated(params?: { r?: number; sh?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.harmonicDmg = new LuaMap();
            this.recovery = new LuaMap();
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/naga/naga_ti10_immortal_head/naga_ti10_immortal_song.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 1, Vector(this.rad, 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
            }
            if (this.hasShard) {
                this.pulseShardRecovery();
                this.StartIntervalThink(1.0);
            }
        }
        OnRefresh(params?: { r?: number; sh?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            if (this.hasShard) {
                this.pulseShardRecovery();
                this.StartIntervalThink(1.0);
            }
        }
        private pulseShardRecovery(): void {
            const p = this.GetParent();
            const c = this.GetCaster() ?? p;
            if (p === undefined || p.IsNull() || !p.IsAlive() || c === undefined || c.IsNull() || !Int.isCombatActive(c)) {
                return;
            }
            const ab = this.GetAbility();
            const allies = Int.findTangibleAllies(c, p.GetAbsOrigin(), this.rad, true);
            for (let i = 0; i < allies.length; i++) {
                const ally = allies[i];
                let amount = this.recovery.get(ally);
                if (!amount) {
                    amount = {
                        heal: ally.GetMaxHealth() * (this.shardHpPct * 0.01),
                        mana: ally.GetMaxMana() * (this.shardMpPct * 0.01),
                    };
                    this.recovery.set(ally, amount);
                }
                Int.healUnit(ally, ab, amount.heal, this.pulseCredit);
                if (amount.mana > 0) ally.GiveMana(amount.mana);
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            if (this.hasShard) this.pulseShardRecovery();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                StopSoundOn("Hero_NagaSiren.SongOfTheSiren", p);
            }
            const c = this.GetCaster() ?? p;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                c === undefined ||
                c.IsNull() ||
                !Int.isCombatActive(c) ||
                this.GetRemainingTime() > FrameTime() + 0.05
            ) {
                return;
            }
            const ab = this.GetAbility();
            const pos = p.GetAbsOrigin();
            const baseDmg = Oh.special(ab, "crescendo_base_dmg");
            const storedPct = Int.sv(ab, "crescendo_stored_pct", 25) * 0.01;
            const bossCap = Oh.special(ab, "crescendo_boss_cap");

            Oh.burstFx({
                path: "particles/econ/items/naga/naga_ti10_immortal_head/naga_ti10_immortal_song_waves.vpcf",
                pos,
                owner: c,
            });
            Int.playSfx("Hero_NagaSiren.Riptide.Cast", p, 0.12, 2);

            const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), pos, this.rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                const rawStored = (this.harmonicDmg.get(e) ?? 0) * storedPct;
                const bonus = Oh.isBossUnit(e) && bossCap > 0 ? math.min(bossCap, rawStored) : rawStored;
                Oh.dealOverhaulSpellDamage(c, e, ab, baseDmg + bonus, DamageTypes.MAGICAL);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.tooltipOnlyFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return Int.sv(this.GetAbility(), "crescendo_stored_pct", 25);
        }
    }
}

// ============================================================================
// GROUP 3: Dark Willow (x2), Bounty Hunter, Nyx Assassin
// ============================================================================

function registerBatchF2Group3(): void {
    // ------------------------------------------------------------------------
    // 9. DARK WILLOW — `ot_dark_willow_terrorize` (`dw_bedlam_vortex`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_dark_willow_terrorize")
    class ot_dark_willow_terrorize extends BaseAbility {
        GetAOERadius(): number {
            return Int.sv(this, "radius", 425);
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const target = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const center = Int.resolveCastCenter(caster, origin, target, cursor, 950);

            const radius = Int.sv(this, "radius", 425);
            const vortexDur = Int.sv(this, "vortex_duration", 4.5);
            const pullDist = Int.sv(this, "pull_distance", 200);
            const pullDur = Int.sv(this, "pull_duration", 0.35);
            const stunDur = Int.sv(this, "stun_duration", 1.3);
            const boltInt = math.max(0.15, Int.sv(this, "bolt_interval", 0.4));
            const boltDmg = Oh.special(this, "bolt_damage");
            const boltSpeed = Int.sv(this, "bolt_speed", 1250);

            Oh.burstFx({
                path: "particles/econ/items/dark_willow/dark_willow_immortal_2021/dw_2021_willow_wisp_spell_impact_ring.vpcf",
                pos: center,
                owner: caster,
                radiusCp: 1,
                radius,
            });
            Int.playSfx("Hero_DarkWillow.Fear.Cast", caster, 0.15, 2);

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                Int.pullEnemyInward(caster, this, e, center.x, center.y, center.z, pullDist, pullDur);
                if (!e.IsNull() && e.IsAlive() && !e.IsDebuffImmune() && stunDur > 0) {
                    e.AddNewModifier(caster, this, "modifier_stunned", {
                        duration: Tw.scaleEnemyDebuffDur(caster, e, stunDur),
                    });
                }
            }

            const thinker = CreateModifierThinker(
                caster,
                this,
                "modifier_ot_oh_dw_bedlam_thinker",
                { duration: vortexDur, r: radius, bi: boltInt, bd: boltDmg, bs: boltSpeed },
                center,
                caster.GetTeamNumber(),
                false,
            );
            Oh.registerTransientOverhaulEntity(thinker);
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            _location: Vector,
            extraData: { d?: number },
        ): boolean {
            if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive()) return true;
            if (target.IsMagicImmune() || target.IsDebuffImmune() || target.IsInvulnerable()) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return true;
            const dmg = extraData?.d ?? Oh.special(this, "bolt_damage");
            Oh.burstFx({
                path: "particles/econ/items/dark_willow/dark_willow_immortal_2021/dw_2021_willow_wisp_bedlam_projectile_impact.vpcf",
                ent: target,
                owner: caster,
                extraPosCps: [3],
            });
            Oh.dealOverhaulSpellDamage(caster, target, this, dmg, DamageTypes.MAGICAL);
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_dw_bedlam_thinker")
    class modifier_ot_oh_dw_bedlam_thinker extends BaseModifier {
        private rad = 425;
        private boltInt = 0.4;
        private boltDmg = 0;
        private boltSpeed = 1250;
        private angle = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { r?: number; bi?: number; bd?: number; bs?: number }): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            this.rad = params?.r ?? Int.sv(ab, "radius", 425);
            this.boltInt = math.max(0.15, params?.bi ?? Int.sv(ab, "bolt_interval", 0.4));
            this.boltDmg = params?.bd ?? Oh.special(ab, "bolt_damage");
            this.boltSpeed = params?.bs ?? Int.sv(ab, "bolt_speed", 1250);
            this.angle = 0;

            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull()) {
                this.Destroy();
                return;
            }
            const pos = p.GetAbsOrigin();
            const orbPos = Vector(pos.x, pos.y, pos.z + 96);

            const ringFx = Oh.createSpellParticle(
                "particles/econ/items/dark_willow/dark_willow_immortal_2021/dw_2021_willow_wisp_aoe.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(c),
            );
            ParticleManager.SetParticleControl(ringFx, 0, pos);
            ParticleManager.SetParticleControl(ringFx, 1, Vector(this.rad, 0, 0));
            ParticleManager.SetParticleControl(ringFx, 2, pos);
            this.AddParticle(ringFx, false, false, -1, false, false);

            const orbFx = Oh.createSpellParticle(
                "particles/econ/items/dark_willow/dark_willow_immortal_2021/dw_2021_willow_wisp_spell_channel.vpcf",
                ParticleAttachment.WORLDORIGIN,
                Int.fxOwner(c),
            );
            ParticleManager.SetParticleControl(orbFx, 0, orbPos);
            ParticleManager.SetParticleControl(orbFx, 1, orbPos);
            ParticleManager.SetParticleControl(orbFx, 3, orbPos);
            ParticleManager.SetParticleControl(orbFx, 5, pos);
            this.AddParticle(orbFx, false, false, -1, false, false);

            this.fireBolt();
            if (!this.IsNull()) {
                this.StartIntervalThink(this.boltInt);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Oh.safeRemoveOverhaulUnit(this.GetParent());
        }
        private fireBolt(): void {
            const p = this.GetParent();
            const c = this.GetCaster();
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                c === undefined ||
                c.IsNull() ||
                ab === undefined ||
                ab.IsNull() ||
                !Int.isCombatActive(c)
            ) {
                this.Destroy();
                return;
            }
            const center = p.GetAbsOrigin();
            this.angle += 1.45;
            const orbitR = math.min(200, this.rad * 0.45);
            const wPos = Vector(
                center.x + math.cos(this.angle) * orbitR,
                center.y + math.sin(this.angle) * orbitR,
                center.z + 96,
            );
            const enemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), center, this.rad + 100, true);
            if (enemies.length === 0) return;
            const pick = enemies[RandomInt(1, enemies.length) - 1];
            if (pick === undefined || pick.IsNull() || !pick.IsAlive()) return;
            Int.playSfx("Hero_DarkWillow.WispStrike.Cast", c, 0.12, 3);
            ProjectileManager.CreateTrackingProjectile({
                Target: pick,
                Source: c,
                Ability: ab,
                EffectName: Oh.spellParticle(
                    "particles/econ/items/dark_willow/dark_willow_immortal_2021/dw_2021_willow_wisp_bedlam_projectile.vpcf",
                ),
                iMoveSpeed: this.boltSpeed,
                bDodgeable: false,
                bProvidesVision: false,
                vSourceLoc: wPos,
                ExtraData: { d: this.boltDmg },
            });
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            this.fireBolt();
        }
    }

    // ------------------------------------------------------------------------
    // 10. DARK WILLOW — `ot_dark_willow_shadow_realm` (`dw_pixie_twilight` -> Twilight Veil Redesign, +Scepter)
    // ------------------------------------------------------------------------

    @registerAbility("ot_dark_willow_shadow_realm")
    class ot_dark_willow_shadow_realm extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) return;

            const hasScepter = Int.hasScepter(caster);
            const duration =
                Int.sv(this, "duration", 4.5) + (hasScepter ? Int.sv(this, "scepter_bonus_duration", 2.0) : 0);
            const drPct = Int.sv(this, "dmg_reduction_pct", 30);
            const baseDmg = Oh.special(this, "bonus_magic_dmg");
            const maxChargePct = Int.sv(this, "max_charge_pct", 150);
            const chargeTime = Int.sv(this, "charge_time", 2.5);
            const rechargeDelay = Int.sv(this, "recharge_delay", 2.0);
            const splashRad = Int.sv(this, "splash_radius", 220);
            const scepBounceTargets = math.max(1, math.floor(Int.sv(this, "scepter_bounce_targets", 1)));
            const scepBounceRad = Int.sv(this, "scepter_bounce_radius", 450);

            ProjectileManager.ProjectileDodge(anchor);
            Oh.burstFx({
                path: "particles/econ/items/dark_willow/dark_willow_immortal_2021/dw_2021_willow_wisp_petal_bounce.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
                extraPosCps: [1],
            });
            Int.playSfx("Hero_DarkWillow.Shadow_Realm", anchor, 0.15, 2);

            anchor.AddNewModifier(caster, this, "modifier_ot_oh_dw_pixie_twilight", {
                duration,
                dr: drPct,
                bd: baseDmg,
                mc: maxChargePct,
                ct: chargeTime,
                rd: rechargeDelay,
                sr: splashRad,
                sc: hasScepter ? 1 : 0,
                sbt: scepBounceTargets,
                sbr: scepBounceRad,
            });
        }
        OnProjectileHit_ExtraData(
            target: CDOTA_BaseNPC | undefined,
            _location: Vector,
            extraData: { d?: number },
        ): boolean {
            if (!Tw.IS_SRV || target === undefined || target.IsNull() || !target.IsAlive()) return true;
            if (target.IsMagicImmune() || target.IsDebuffImmune() || target.IsInvulnerable()) return true;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return true;
            const dmg = extraData?.d ?? Oh.special(this, "bonus_magic_dmg");
            Oh.dealOverhaulSpellDamage(caster, target, this, dmg, DamageTypes.MAGICAL);
            return true;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_dw_pixie_twilight")
    class modifier_ot_oh_dw_pixie_twilight extends BaseModifier {
        private drPct = 30;
        private baseDmg = 0;
        private maxChargePct = 150;
        private chargeTime = 2.5;
        private rechargeDelay = 2.0;
        private splashRad = 220;
        private isScepter = false;
        private scepBounceTargets = 1;
        private scepBounceRad = 450;
        private chargeStartAt = 0;
        private nextReadyAt = 0;
        private shotsLeft = 2;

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
            return "dark_willow_shadow_realm";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/dark_willow/dark_willow_cc_2021/dark_willow_cc_2021_body_trail.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private readVals(params?: {
            dr?: number;
            bd?: number;
            mc?: number;
            ct?: number;
            rd?: number;
            sr?: number;
            sc?: number;
            sbt?: number;
            sbr?: number;
        }): void {
            const ab = this.GetAbility();
            this.drPct = params?.dr ?? Int.sv(ab, "dmg_reduction_pct", 30);
            this.baseDmg = params?.bd ?? Oh.special(ab, "bonus_magic_dmg");
            this.maxChargePct = params?.mc ?? Int.sv(ab, "max_charge_pct", 150);
            this.chargeTime = math.max(0.2, params?.ct ?? Int.sv(ab, "charge_time", 2.5));
            this.rechargeDelay = math.max(0.2, params?.rd ?? Int.sv(ab, "recharge_delay", 2.0));
            this.splashRad = params?.sr ?? Int.sv(ab, "splash_radius", 220);
            this.isScepter = (params?.sc ?? (Int.hasScepter(this.GetCaster()) ? 1 : 0)) === 1;
            this.scepBounceTargets = math.max(1, math.floor(params?.sbt ?? Int.sv(ab, "scepter_bounce_targets", 1)));
            this.scepBounceRad = params?.sbr ?? Int.sv(ab, "scepter_bounce_radius", 450);
        }
        OnCreated(params?: {
            dr?: number;
            bd?: number;
            mc?: number;
            ct?: number;
            rd?: number;
            sr?: number;
            sc?: number;
            sbt?: number;
            sbr?: number;
        }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.chargeStartAt = GameRules.GetGameTime();
            this.nextReadyAt = 0;
            this.shotsLeft = 2;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const rib = Oh.createSpellParticle(
                    "particles/econ/items/dark_willow/dark_willow_immortal_2021/dw_2021_willow_wisp_terrorize_ribbon.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                this.AddParticle(rib, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        OnRefresh(params?: {
            dr?: number;
            bd?: number;
            mc?: number;
            ct?: number;
            rd?: number;
            sr?: number;
            sc?: number;
            sbt?: number;
            sbr?: number;
        }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.chargeStartAt = GameRules.GetGameTime();
            this.nextReadyAt = 0;
            this.shotsLeft = 2;
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const t = params.target;
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                ab === undefined ||
                ab.IsNull() ||
                !t.IsAlive() ||
                t.IsBuilding() ||
                t.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const c = this.GetCaster() ?? p;
            const now = GameRules.GetGameTime();
            if (this.isScepter) {
                const fullDmg = this.baseDmg * (this.maxChargePct * 0.01);
                const tPos = t.GetAbsOrigin();
                if (!t.IsMagicImmune() && !t.IsDebuffImmune()) {
                    Oh.dealOverhaulSpellDamage(c, t, ab, fullDmg, DamageTypes.MAGICAL);
                }
                const near = Oh.queryOverhaulEnemies(c.GetTeamNumber(), tPos, this.scepBounceRad, true);
                const visited: Record<number, true | undefined> = {};
                const tIdx = Oh.entIdxOf(t);
                if (tIdx >= 0) visited[tIdx] = true;
                const srcLoc = Vector(tPos.x, tPos.y, tPos.z + 72);
                for (let b = 0; b < this.scepBounceTargets; b++) {
                    let pick: CDOTA_BaseNPC | undefined;
                    let bestDsq = 1e18;
                    for (let j = 0; j < near.length; j++) {
                        const cand = near[j];
                        if (cand === undefined || cand.IsNull() || !cand.IsAlive() || cand === t) continue;
                        const cIdx = Oh.entIdxOf(cand);
                        if (cIdx >= 0 && visited[cIdx] === true) continue;
                        const cp = cand.GetAbsOrigin();
                        const dx = cp.x - tPos.x;
                        const dy = cp.y - tPos.y;
                        const dsq = dx * dx + dy * dy;
                        if (dsq < bestDsq) {
                            bestDsq = dsq;
                            pick = cand;
                        }
                    }
                    if (pick === undefined) break;
                    const pIdx = Oh.entIdxOf(pick);
                    if (pIdx >= 0) visited[pIdx] = true;
                    ProjectileManager.CreateTrackingProjectile({
                        Target: pick,
                        Source: c,
                        Ability: ab,
                        EffectName: Oh.spellParticle("particles/units/heroes/hero_dark_willow/dark_willow_shadow_attack.vpcf"),
                        iMoveSpeed: 1300,
                        bDodgeable: false,
                        bProvidesVision: false,
                        vSourceLoc: srcLoc,
                        ExtraData: { d: fullDmg },
                    });
                }
                Int.playSfx("Hero_DarkWillow.Shadow_Realm.Damage", !t.IsNull() ? t : p, 0.12, 3);
                return;
            }
            if (this.shotsLeft <= 0 || now < this.nextReadyAt) return;
            const frac = math.min(1.0, math.max(0.25, (now - this.chargeStartAt) / this.chargeTime));
            const maxMult = this.maxChargePct * 0.01;
            const mult = 0.5 + frac * math.max(0, maxMult - 0.5);
            const burst = this.baseDmg * mult;
            this.shotsLeft -= 1;
            this.chargeStartAt = now;
            this.nextReadyAt = now + this.rechargeDelay;

            const tPos = t.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/dark_willow/dark_willow_immortal_2021/dw_2021_willow_wisp_petal_bounce.vpcf",
                pos: tPos,
                owner: c,
                extraPosCps: [1],
            });
            Int.playSfx("Hero_DarkWillow.Shadow_Realm.Damage", t, 0.12, 3);
            const splashEnemies = Oh.queryOverhaulEnemies(c.GetTeamNumber(), tPos, this.splashRad, true);
            let hitPrimary = false;
            for (let i = 0; i < splashEnemies.length; i++) {
                const e = splashEnemies[i];
                if (e === t) hitPrimary = true;
                Oh.dealOverhaulSpellDamage(c, e, ab, burst, DamageTypes.MAGICAL);
            }
            if (!hitPrimary && !t.IsNull() && t.IsAlive() && !t.IsMagicImmune() && !t.IsDebuffImmune()) {
                Oh.dealOverhaulSpellDamage(c, t, ab, burst, DamageTypes.MAGICAL);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (F2.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.dwTwilightFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return -this.drPct;
        }
        OnTooltip(): number {
            return this.drPct;
        }
    }

    // ------------------------------------------------------------------------
    // 11. BOUNTY HUNTER — `ot_bounty_hunter_wind_walk` (`bh_shadowblade_slash` -> Shadow Cloak Ambush, +Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_bounty_hunter_wind_walk")
    class ot_bounty_hunter_wind_walk extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) return;

            const hasShard = Int.hasShard(caster);
            const cloakDur = Int.sv(this, "cloak_duration", 4.0);
            const drPct = hasShard ? Int.sv(this, "shard_dr_pct", 40) : Int.sv(this, "dmg_reduction_pct", 25);
            const stepRange = Int.sv(this, "step_range", 275);
            const slashDmg = Oh.special(this, "slash_damage");
            const stunDur = Int.sv(this, "stun_duration", 1.0);
            const lowHpPct = Int.sv(this, "low_hp_pct", 40);
            const followupRad = Int.sv(this, "followup_radius", 425);
            const followupPct = Int.sv(this, "followup_dmg_pct", 75);
            const trackedGold = Int.sv(this, "tracked_gold", 25);

            ProjectileManager.ProjectileDodge(anchor);
            Oh.burstFx({
                path: "particles/units/heroes/hero_bounty_hunter/bounty_hunter_windwalk.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });
            Int.playSfx("Hero_BountyHunter.WindWalk", anchor, 0.12, 3);

            if (hasShard) {
                const jinada = Oh.findAbilityOrOverhaul(anchor, "bounty_hunter_jinada");
                if (jinada !== undefined && !jinada.IsNull() && jinada.GetLevel() > 0) {
                    jinada.EndCooldown();
                }
            }

            anchor.AddNewModifier(caster, this, "modifier_ot_oh_bh_shadow_cloak", {
                duration: cloakDur,
                dr: drPct,
                sr: stepRange,
                sd: slashDmg,
                st: stunDur,
                lh: lowHpPct,
                fr: followupRad,
                fp: followupPct,
                tg: trackedGold,
                sh: hasShard ? 1 : 0,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_bh_shadow_cloak")
    class modifier_ot_oh_bh_shadow_cloak extends BaseModifier {
        private drPct = 25;
        private stepRange = 275;
        private slashDmg = 0;
        private stunDur = 1.0;
        private lowHpPct = 40;
        private followupRad = 425;
        private followupPct = 75;
        private trackedGold = 25;
        private isShard = false;
        private ambushSpent = false;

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
            return "bounty_hunter_wind_walk";
        }
        private readVals(params?: {
            dr?: number;
            sr?: number;
            sd?: number;
            st?: number;
            lh?: number;
            fr?: number;
            fp?: number;
            tg?: number;
            sh?: number;
        }): void {
            const ab = this.GetAbility();
            this.isShard = (params?.sh ?? (Int.hasShard(this.GetCaster()) ? 1 : 0)) === 1;
            this.drPct = params?.dr ?? (this.isShard ? Int.sv(ab, "shard_dr_pct", 40) : Int.sv(ab, "dmg_reduction_pct", 25));
            this.stepRange = params?.sr ?? Int.sv(ab, "step_range", 275);
            this.slashDmg = params?.sd ?? Oh.special(ab, "slash_damage");
            this.stunDur = params?.st ?? Int.sv(ab, "stun_duration", 1.0);
            this.lowHpPct = params?.lh ?? Int.sv(ab, "low_hp_pct", 40);
            this.followupRad = params?.fr ?? Int.sv(ab, "followup_radius", 425);
            this.followupPct = params?.fp ?? Int.sv(ab, "followup_dmg_pct", 75);
            this.trackedGold = params?.tg ?? Int.sv(ab, "tracked_gold", 25);
        }
        OnCreated(params?: {
            dr?: number;
            sr?: number;
            sd?: number;
            st?: number;
            lh?: number;
            fr?: number;
            fp?: number;
            tg?: number;
            sh?: number;
        }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.ambushSpent = false;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/bounty_hunter/bounty_hunter_hunters_hoard/bounty_hunter_hoard_shield.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 1, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                setPfxControlEntHitloc(fx, 3, p, pos);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        OnRefresh(params?: {
            dr?: number;
            sr?: number;
            sd?: number;
            st?: number;
            lh?: number;
            fr?: number;
            fp?: number;
            tg?: number;
            sh?: number;
        }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.ambushSpent = false;
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.ambushSpent || params === undefined || params.target === undefined || params.target.IsNull()) {
                return;
            }
            const p = this.GetParent();
            const t = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !t.IsAlive() ||
                t.IsBuilding() ||
                t.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            this.ambushSpent = true;
            const c = this.GetCaster() ?? p;
            const ab = this.GetAbility();
            const pPos = p.GetAbsOrigin();
            const tPos = t.GetAbsOrigin();
            const dir = Int.dir2D(pPos, tPos, p);
            if (!p.IsRooted() && dir.dist > 110 && dir.dist <= this.stepRange) {
                const behind = Vector(tPos.x + dir.ux * 72, tPos.y + dir.uy * 72, tPos.z);
                Int.safeDisplaceHero(p, behind, pPos);
            }
            const isTrackedOrLow =
                t.HasModifier("modifier_bounty_hunter_track") ||
                t.GetHealth() * 100 <= t.GetMaxHealth() * this.lowHpPct;

            Oh.burstFx({
                path: "particles/econ/items/bounty_hunter/bounty_hunter_hunters_hoard/bounty_hunter_hoard_hit.vpcf",
                ent: t,
                owner: c,
                extraPosCps: [1],
            });
            Oh.burstFx({
                path: "particles/econ/items/bounty_hunter/bounty_hunter_weapon_left_master_assassin/bounty_hunter_hand_l_flash_master_assassin.vpcf",
                ent: t,
                owner: c,
            });
            Int.playSfx("Hero_BountyHunter.WindWalk.Attack", t, 0.1, 3);
            Oh.dealOverhaulSpellDamage(c, t, ab, this.slashDmg, DamageTypes.PHYSICAL);
            if (!t.IsNull() && t.IsAlive() && this.stunDur > 0 && !t.IsMagicImmune() && !t.IsDebuffImmune()) {
                t.AddNewModifier(c, ab, "modifier_stunned", {
                    duration: Tw.scaleEnemyDebuffDur(c, t, this.stunDur),
                });
            }

            if (isTrackedOrLow) {
                const near = Oh.queryOverhaulEnemies(c.GetTeamNumber(), tPos, this.followupRad, false);
                let bonusTarget: CDOTA_BaseNPC | undefined;
                for (let i = 0; i < near.length; i++) {
                    const cand = near[i];
                    if (cand === t || cand.IsNull() || !cand.IsAlive()) continue;
                    if (cand.HasModifier("modifier_bounty_hunter_track")) {
                        bonusTarget = cand;
                        break;
                    }
                    if (bonusTarget === undefined) bonusTarget = cand;
                }
                if (bonusTarget !== undefined) {
                    Oh.burstFx({
                        path: "particles/econ/items/bounty_hunter/bounty_hunter_weapon_right_master_assassin/bounty_hunter_hand_r_flash_master_assassin.vpcf",
                        ent: bonusTarget,
                        owner: c,
                    });
                    Oh.dealOverhaulSpellDamage(c, bonusTarget, ab, this.slashDmg * (this.followupPct * 0.01), DamageTypes.PHYSICAL);
                }
                const anchor = Oh.resolveTangibleAllyAnchor(c);
                if (
                    this.trackedGold > 0 &&
                    !anchor.IsNull() &&
                    anchor.GetTeamNumber() === DotaTeam.GOODGUYS &&
                    anchor.GetPlayerOwnerID() >= 0
                ) {
                    Oh.grantOverhaulAbilityGold(this.trackedGold, anchor);
                }
            }

            if (!this.isShard && !this.IsNull()) {
                this.Destroy();
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (F2.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.bhCloakFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return -this.drPct;
        }
        OnTooltip(): number {
            return this.drPct;
        }
    }

    // ------------------------------------------------------------------------
    // 12. NYX ASSASSIN — `ot_nyx_assassin_vendetta` (`nyx_vendetta_impale` -> Chitin Fracture Vendetta, +Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_nyx_assassin_vendetta")
    class ot_nyx_assassin_vendetta extends BaseAbility {
        GetCooldown(level: number): number {
            const base = super.GetCooldown(level);
            if (Int.hasShard(this.GetCaster())) {
                return math.max(4, base - Int.sv(this, "shard_cd_reduction", 12));
            }
            return base;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            if (!Int.isProjectedCast(caster) && caster.IsRooted()) {
                this.EndCooldown();
                this.RefundManaCost();
                return;
            }
            const origin = caster.GetAbsOrigin();
            const rawTarget = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const maxRange = math.max(750, this.GetCastRange(origin, rawTarget) + caster.GetCastRangeBonus());
            const clampedDest = Int.clampDest(origin, Int.resolveCastCenter(caster, origin, rawTarget, cursor, maxRange), maxRange, caster);
            const anchor = Oh.resolveTangibleAllyAnchor(caster);

            const searchRad = Int.sv(this, "search_radius", 320);
            const dmg = Oh.special(this, "damage");
            const manaBurnPct = Int.sv(this, "mana_burn_pct", 25);
            const ampPct = Int.sv(this, "incoming_amp_pct", 22);
            const debuffDur = Int.sv(this, "debuff_duration", 5.0);
            const killCdrPct = Int.sv(this, "kill_cdr_pct", 35);
            const hasShard = Int.hasShard(caster);
            const castId = Int.nextCastToken();

            if (!anchor.IsNull() && anchor.IsAlive()) {
                ProjectileManager.ProjectileDodge(anchor);
            }
            Oh.burstFx({
                path: "particles/units/heroes/hero_nyx_assassin/nyx_assassin_vendetta_start.vpcf",
                pos: origin,
                owner: caster,
                extraPosCps: [1],
            });

            // Pick highest-priority enemy (Hero/Boss/Elite first, then closest) at cast point.
            let primary: CDOTA_BaseNPC | undefined;
            if (
                rawTarget !== undefined &&
                !rawTarget.IsNull() &&
                rawTarget.IsAlive() &&
                rawTarget.GetTeamNumber() !== caster.GetTeamNumber()
            ) {
                if (rawTarget.TriggerSpellAbsorb(this)) return;
                primary = rawTarget;
            } else {
                const cands = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), clampedDest, searchRad, false);
                let bestScore = -1;
                for (let i = 0; i < cands.length; i++) {
                    const e = cands[i];
                    const ep = e.GetAbsOrigin();
                    const dx = ep.x - clampedDest.x;
                    const dy = ep.y - clampedDest.y;
                    const dist = math.sqrt(dx * dx + dy * dy);
                    const prio = Oh.isBossUnit(e) ? 3000 : Oh.countsAsHeroForOverhaul(e, 1) ? 2000 : 1000;
                    const sc = prio - dist;
                    if (sc > bestScore) {
                        bestScore = sc;
                        primary = e;
                    }
                }
            }

            const strikeDest = primary !== undefined ? primary.GetAbsOrigin() : clampedDest;
            const strikeDir = Int.dir2D(origin, strikeDest, caster);
            const behindPos =
                primary !== undefined
                    ? Vector(strikeDest.x + strikeDir.ux * 92, strikeDest.y + strikeDir.uy * 92, strikeDest.z)
                    : clampedDest;
            const landPos = Int.isProjectedCast(caster) ? behindPos : Int.safeDisplaceHero(caster, behindPos, origin);

            Oh.burstFx({
                path: "particles/econ/items/nyx_assassin/nyx_assassin_ti6_witness/nyx_assassin_impale_ti6_witness_start.vpcf",
                pos: landPos,
                owner: caster,
                extraPosCps: [1],
            });
            Int.playSfx("Hero_NyxAssassin.Vendetta.Crit", caster, 0.12, 3);

            const applyStrike = (victim: CDOTA_BaseNPC, baseDmg: number, isPrimary: boolean): void => {
                if (victim.IsNull() || !victim.IsAlive() || victim.IsInvulnerable()) return;
                const wasAlive = !Oh.isUnitDefeatedOrDead(victim);
                const curMana = typeof victim.GetMana === "function" ? victim.GetMana() : 0;
                const burned = curMana > 0 ? curMana * (manaBurnPct * 0.01) : 0;
                if (burned > 0) {
                    victim.Script_ReduceMana(burned, this);
                }
                if (isPrimary) {
                    Oh.burstFx({
                        path: "particles/econ/items/nyx_assassin/nyx_assassin_ti6/nyx_assassin_impale_hit_ti6.vpcf",
                        ent: victim,
                        owner: caster,
                    });
                } else {
                    Oh.burstFx({
                        path: "particles/econ/items/nyx_assassin/nyx_assassin_ti6/nyx_assassin_impale_hit_ti6_gold.vpcf",
                        ent: victim,
                        owner: caster,
                    });
                }
                Oh.dealOverhaulSpellDamage(caster, victim, this, baseDmg + burned, DamageTypes.PURE);
                if (wasAlive && (victim.IsNull() || !victim.IsAlive() || Oh.isUnitDefeatedOrDead(victim))) {
                    Int.refundCooldownPct(this, killCdrPct, castId);
                } else if (!victim.IsNull() && victim.IsAlive()) {
                    victim.AddNewModifier(caster, this, "modifier_ot_oh_nyx_vendetta_break", {
                        duration: Tw.scaleEnemyDebuffDur(caster, victim, debuffDur),
                        amp: ampPct,
                        cdr: killCdrPct,
                        cid: castId,
                    });
                }
            };

            if (primary !== undefined) {
                applyStrike(primary, dmg, true);
            }

            if (hasShard) {
                const skewerW = Int.sv(this, "shard_skewer_width", 220);
                const skewerLen = Int.sv(this, "shard_skewer_length", 420);
                const skewerMult = Int.sv(this, "shard_skewer_dmg_pct", 70) * 0.01;
                const phaseDur = Int.sv(this, "shard_free_pathing_dur", 3.0);
                const lineEnd = Vector(
                    strikeDest.x + strikeDir.ux * skewerLen,
                    strikeDest.y + strikeDir.uy * skewerLen,
                    strikeDest.z,
                );
                const lineEnemies = FindUnitsInLine(
                    caster.GetTeamNumber(),
                    strikeDest,
                    lineEnd,
                    undefined,
                    skewerW * 0.5,
                    UnitTargetTeam.ENEMY,
                    UnitTargetType.HERO + UnitTargetType.BASIC,
                    UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
                );
                for (let i = 0; i < lineEnemies.length; i++) {
                    const e = lineEnemies[i];
                    if (e === undefined || e === primary || e.IsNull() || !e.IsAlive() || Oh.isUnitDefeatedOrDead(e)) {
                        continue;
                    }
                    applyStrike(e, dmg * skewerMult, false);
                }
                if (!anchor.IsNull() && anchor.IsAlive()) {
                    anchor.AddNewModifier(caster, this, "modifier_ot_oh_nyx_shard_phase", { duration: phaseDur });
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_nyx_vendetta_break")
    class modifier_ot_oh_nyx_vendetta_break extends BaseModifier {
        private ampPct = 22;
        private killCdrPct = 35;
        private castId = 0;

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
            return "nyx_assassin_vendetta";
        }
        private readVals(params?: { amp?: number; cdr?: number; cid?: number }): void {
            const ab = this.GetAbility();
            this.ampPct = params?.amp ?? Int.sv(ab, "incoming_amp_pct", 22);
            this.killCdrPct = params?.cdr ?? Int.sv(ab, "kill_cdr_pct", 35);
            if (params?.cid !== undefined) this.castId = params.cid;
        }
        OnCreated(params?: { amp?: number; cdr?: number; cid?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/nyx_assassin/nyx_monster/nyx_monster_burrow_inground.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 1, Vector(1, 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_DEATH", this, this.onUnitDeath);
            }
        }
        OnRefresh(params?: { amp?: number; cdr?: number; cid?: number }): void {
            this.readVals(params);
        }
        private onUnitDeath(): void {
            if (!Tw.IS_SRV) return;
            Int.refundCooldownPct(this.GetAbility(), this.killCdrPct, this.castId);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (F2.breakStates ??= { [ModifierState.PASSIVES_DISABLED]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.nyxBreakFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return this.ampPct;
        }
        OnTooltip(): number {
            return this.ampPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_nyx_shard_phase")
    class modifier_ot_oh_nyx_shard_phase extends BaseModifier {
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
            return "nyx_assassin_vendetta";
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (F2.unobstructedStates ??= {
                [ModifierState.NO_UNIT_COLLISION]: true,
                [ModifierState.FLYING_FOR_PATHING_PURPOSES_ONLY]: true,
            });
        }
    }
}

// ============================================================================
// GROUP 4: Clinkz (Wind Walk), Slark, Phantom Assassin
// ============================================================================

function registerBatchF2Group4(): void {
    // ------------------------------------------------------------------------
    // 13. CLINKZ — `ot_clinkz_wind_walk` (`clinkz_skeleton_volley`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_clinkz_wind_walk")
    class ot_clinkz_wind_walk extends BaseAbility {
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
            const dest = Int.resolveCastCenter(caster, origin, target, cursor, 850);
            const anchor = Oh.resolveTangibleAllyAnchor(caster);

            const radius = Int.sv(this, "radius", 320);
            const volleyDist = Int.sv(this, "volley_distance", 750);
            const arrowDmg = Oh.special(this, "arrow_damage");
            const totalArchers = math.max(1, math.floor(Int.sv(this, "archer_count", 4)));
            const archerDur = Int.sv(this, "archer_duration", 14.0);
            const archerHp = Oh.special(this, "archer_hp");
            const archerAtk = Oh.special(this, "archer_atk");
            const inheritPct = Int.sv(this, "inherit_stat_pct", 20);
            const maxCap = math.max(2, math.floor(Int.sv(this, "max_active_archers", 8)));

            const dir = Int.dir2D(origin, dest, caster);
            const baseAng = math.atan2(dir.uy, dir.ux);
            const hitSet: Record<number, true | undefined> = {};
            const abRef = this;

            Oh.burstFx({
                path: "particles/econ/items/clinkz/clinkz_dark_carnival/clinkz_dark_carnival_summon_projectile_missile_launch_flash.vpcf",
                pos: origin,
                owner: caster,
            });
            Int.playSfx("Hero_Clinkz.WindWalk", caster, 0.12, 2);
            Int.playSfx("Hero_Clinkz.SearingArrows", caster, 0.12, 3);

            const offsets = [-0.18, 0, 0.18];
            for (let k = 0; k < offsets.length; k++) {
                const ang = baseAng + offsets[k];
                Oh.launchOverhaulLinearProj({
                    caster,
                    ability: abRef,
                    effectName: "particles/units/heroes/hero_clinkz/clinkz_searing_arrow_linear_proj.vpcf",
                    origin: Vector(origin.x, origin.y, origin.z + 64),
                    dirX: math.cos(ang),
                    dirY: math.sin(ang),
                    distance: volleyDist,
                    speed: 1650,
                    startWidth: math.max(120, radius * 0.45),
                    endWidth: math.max(140, radius * 0.5),
                    dmg: 0,
                    dmgType: DamageTypes.PHYSICAL,
                    onHit(e) {
                        if (e === undefined || e.IsNull() || !e.IsAlive() || caster.IsNull()) return false;
                        const eIdx = Oh.entIdxOf(e);
                        if (eIdx >= 0) {
                            if (hitSet[eIdx] === true) return false;
                            hitSet[eIdx] = true;
                        }
                        Oh.dealOverhaulSpellDamage(caster, e, abRef, arrowDmg, DamageTypes.PHYSICAL);
                        return false;
                    },
                });
            }

            const spawnBase = !anchor.IsNull() && anchor.IsAlive() ? anchor.GetAbsOrigin() : origin;
            for (let i = 0; i < totalArchers; i++) {
                const ang = baseAng + (i - (totalArchers - 1) * 0.5) * 0.55;
                const sp = GetGroundPosition(
                    Vector(spawnBase.x + math.cos(ang) * 150, spawnBase.y + math.sin(ang) * 150, spawnBase.z),
                    caster,
                );
                spawnClinkzArcherInternal(caster, this, sp, archerDur, archerHp, archerAtk, inheritPct, maxCap, false);
            }
        }
    }

    function spawnClinkzArcherInternal(
        this: void,
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        pos: Vector,
        dur: number,
        minHp: number,
        minAtk: number,
        inheritPct: number,
        maxCap: number,
        skipDefaultBurst: boolean,
    ): CDOTA_BaseNPC | undefined {
        const src = Oh.resolveTangibleAllyAnchor(caster);
        const share = math.max(0, inheritPct * 0.01);
        const effHp = math.max(minHp, src.GetMaxHealth() * share);
        const avgBaseAtk = (src.GetBaseDamageMin() + src.GetBaseDamageMax()) * 0.5;
        const srcAtk = math.max(
            typeof src.GetAverageTrueAttackDamage === "function" ? src.GetAverageTrueAttackDamage(src) : avgBaseAtk,
            avgBaseAtk,
        );
        const effAtk = math.max(minAtk, srcAtk * share);
        const effArmor = math.max(3, src.GetPhysicalArmorValue(false) * share);

        const u = Oh.spawnRoundBoundSummon(
            caster,
            "npc_dota_clinkz_skeleton_archer",
            pos,
            dur,
            effHp,
            effAtk * 0.9,
            effAtk * 1.1,
            effArmor,
            true,
        );
        if (u === undefined || u.IsNull()) return undefined;
        u.SetMoveCapability(UnitMoveCapability.GROUND);
        u.SetBaseMoveSpeed(345);
        u.SetRangedProjectileName(
            Oh.spellParticle("particles/econ/items/clinkz/clinkz_maraxiform/clinkz_ti9_summon_projectile_lava.vpcf"),
        );
        u.AddNewModifier(caster, ab, "modifier_ot_oh_clinkz_archer_ai", { duration: dur });
        Int.trackOwnerSummon(F2.clinkzArchersByOwner, src, u, maxCap);
        Int.ensureFocusBridge(src, ab, dur);
        Int.issueInitialSummonOrder(u, src);
        if (!skipDefaultBurst) {
            Oh.burstFx({
                path: "particles/econ/items/clinkz/clinkz_dark_carnival/clinkz_dark_carnival_burning_army_ambient_light.vpcf",
                pos: u.GetAbsOrigin(),
                owner: caster,
            });
        }
        return u;
    }

    F2.spawnClinkzArcherFn = spawnClinkzArcherInternal;

    // 0 Hz Clinkz Archer modifier (native engine target acquisition + owner ON_ATTACK_LANDED focus bridge).
    @registerModifier(MOD_FILE, "modifier_ot_oh_clinkz_archer_ai")
    class modifier_ot_oh_clinkz_archer_ai extends BaseModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/clinkz/clinkz_ti9_immortal/clinkz_ti9_mouth_splat_splash.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
    }

    // ------------------------------------------------------------------------
    // 14. SLARK — `ot_slark_shadow_dance` (`slark_depth_shroud` -> Shadow Deflection Mist Redesign)
    // ------------------------------------------------------------------------

    @registerAbility("ot_slark_shadow_dance")
    class ot_slark_shadow_dance extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) return;

            const duration = Int.sv(this, "duration", 4.5);
            const deflectPct = Int.sv(this, "deflect_pct", 60);
            const healPct = Int.sv(this, "heal_max_hp_pct", 3.5);
            const cdShave = Int.sv(this, "cd_shave", 0.5);
            const procIcd = Int.sv(this, "proc_icd", 0.35);

            anchor.Purge(false, true, false, false, false);
            ProjectileManager.ProjectileDodge(anchor);
            Oh.burstFx({
                path: "particles/econ/items/slark/slark_head_immortal/slark_immortal_dark_pact_pulses_chain_edge.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });
            Int.playSfx("Hero_Slark.ShadowDance", anchor, 0.15, 2);

            anchor.AddNewModifier(caster, this, "modifier_ot_oh_slark_shroud", {
                duration,
                df: deflectPct,
                hp: healPct,
                cs: cdShave,
                icd: procIcd,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_slark_shroud")
    class modifier_ot_oh_slark_shroud extends BaseModifier {
        private readonly healCredit = new HealCredit(this);
        private deflectPct = 60;
        private healPct = 3.5;
        private cdShave = 0.5;
        private procIcd = 0.35;
        private nextProcAt = 0;
        private lastDmgRec = -1;
        private lastDmgRet = 0;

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
            return "slark_shadow_dance";
        }
        private readVals(params?: { df?: number; hp?: number; cs?: number; icd?: number }): void {
            const ab = this.GetAbility();
            this.deflectPct = params?.df ?? Int.sv(ab, "deflect_pct", 60);
            this.healPct = params?.hp ?? Int.sv(ab, "heal_max_hp_pct", 3.5);
            this.cdShave = params?.cs ?? Int.sv(ab, "cd_shave", 0.5);
            this.procIcd = params?.icd ?? Int.sv(ab, "proc_icd", 0.35);
        }
        OnCreated(params?: { df?: number; hp?: number; cs?: number; icd?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.nextProcAt = 0;
            this.lastDmgRec = -1;
            this.lastDmgRet = 0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/slark/slark_fall20_immortal/slark_fall20_shadow_dance_shark_vortex.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 1, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        OnRefresh(params?: { df?: number; hp?: number; cs?: number; icd?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.lastDmgRec = -1;
            this.lastDmgRet = 0;
        }
        private triggerSkirmishSustain(p: CDOTA_BaseNPC, other: CDOTA_BaseNPC | undefined): void {
            const now = GameRules.GetGameTime();
            if (now < this.nextProcAt) return;
            this.nextProcAt = now + this.procIcd;
            const ab = this.GetAbility();
            const healAmt = p.GetMaxHealth() * (this.healPct * 0.01);
            Int.healUnit(p, ab, healAmt, this.healCredit);

            const pounce = Oh.findAbilityOrOverhaul(p, "slark_pounce");
            const pact = Oh.findAbilityOrOverhaul(p, "slark_dark_pact");
            if ((pounce !== undefined && !pounce.IsNull()) || (pact !== undefined && !pact.IsNull())) {
                if (pounce !== undefined && !pounce.IsNull()) Int.shaveCooldownSec(pounce, this.cdShave);
                if (pact !== undefined && !pact.IsNull()) Int.shaveCooldownSec(pact, this.cdShave);
            } else {
                // OMG Draft cross-hero safety: shave active basic slots when Pounce/Dark Pact are not on this hero.
                const maxSlots = math.min(4, p.GetAbilityCount());
                for (let i = 0; i < maxSlots; i++) {
                    const slotAb = p.GetAbilityByIndex(i);
                    if (
                        slotAb !== undefined &&
                        !slotAb.IsNull() &&
                        slotAb !== ab &&
                        !slotAb.IsPassive() &&
                        slotAb.GetLevel() > 0 &&
                        slotAb.GetAbilityType() !== AbilityTypes.ULTIMATE
                    ) {
                        Int.shaveCooldownSec(slotAb, this.cdShave);
                    }
                }
            }

            const fxEnt = other !== undefined && !other.IsNull() && other.IsAlive() ? other : p;
            Oh.burstFx({
                path: "particles/econ/items/slark/slark_ti6_blade/slark_ti6_pounce_trail_gold_magic.vpcf",
                ent: fxEnt,
                owner: p,
            });
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const t = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                !t.IsAlive() ||
                t.IsBuilding() ||
                t.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            this.triggerSkirmishSustain(p, t);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (F2.phasedStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.slarkShroudFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || event === undefined || this.deflectPct <= 0) return 0;
            const rec = event.record;
            if (rec !== undefined && rec >= 0 && rec === this.lastDmgRec) {
                return this.lastDmgRet;
            }
            if ((event.damage ?? 0) <= 0 && (event.original_damage ?? 0) <= 0) return 0;
            const p = this.GetParent();
            const att = event.attacker;
            if (p === undefined || p.IsNull() || att === undefined || att.IsNull() || att === p) return 0;
            if (att.GetTeamNumber() === p.GetTeamNumber()) return 0;
            if (Tw.getItemEventHub()?.isReflectOrHpLoss(event.damage_flags)) return 0;
            if (!Int.isSingleTargetHit(event)) return 0;
            let ret = 0;
            if (Tw.rollPct(this.deflectPct)) {
                this.triggerSkirmishSustain(p, att);
                ret = -100;
            }
            if (rec !== undefined && rec >= 0) {
                this.lastDmgRec = rec;
                this.lastDmgRet = ret;
            }
            return ret;
        }
        OnTooltip(): number {
            return this.deflectPct;
        }
    }

    // ------------------------------------------------------------------------
    // 15. PHANTOM ASSASSIN — `ot_phantom_assassin_blur` (`pa_fan_of_knives_veil` -> Phantom Blur Mirage Charges, +Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_phantom_assassin_blur")
    class ot_phantom_assassin_blur extends BaseAbility {
        GetCooldown(level: number): number {
            const svCd = this.GetSpecialValueFor("blur_cooldown");
            const base = typeof svCd === "number" && svCd > 0 ? svCd : super.GetCooldown(level);
            const cd = Int.hasShard(this.GetCaster()) ? base - Int.sv(this, "shard_cd_reduction", 5) : base;
            return math.max(1, cd);
        }
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_pa_blur_mastery";
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (anchor.IsNull() || !anchor.IsAlive()) return;

            const hasShard = Int.hasShard(caster);
            const dur = Int.sv(this, "duration", 3.5);
            const baseCharges = math.max(1, math.floor(Int.sv(this, "mirage_charges", 2)));
            const charges = baseCharges + (hasShard ? math.floor(Int.sv(this, "shard_bonus_charges", 2)) : 0);
            const negatePct = Int.sv(this, "mirage_negate_pct", 85);
            const counterPct = Int.sv(this, "counter_dagger_pct", 65);
            const counterRange = Int.sv(this, "counter_range", 1000);
            const veilCutPct = Int.sv(this, "veil_cut_pct", 40);

            ProjectileManager.ProjectileDodge(anchor);
            Oh.burstFx({
                path: "particles/econ/items/phantom_assassin/pa_fall20_immortal_shoulders/pa_fall20_blur_start.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
            });
            Int.playSfx("Hero_PhantomAssassin.Blur", anchor, 0.12, 2);

            anchor.AddNewModifier(caster, this, "modifier_ot_oh_pa_phantom_blur", {
                duration: dur,
                ch: charges,
                neg: negatePct,
                ctr: counterPct,
                cr: counterRange,
                cut: veilCutPct,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_pa_blur_mastery")
    class modifier_ot_oh_pa_blur_mastery extends BaseModifier {
        private creepKills = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.creepKills = 0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                Tw.getItemEventHub()?.subscribeAnyDeath(p, this, this.onAnyDeath);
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
                ab.GetLevel() <= 0 ||
                !Int.hasShard(p) ||
                !Oh.isActiveCombatOrFreePractice(p)
            ) {
                return;
            }
            if (deadUnit === undefined || deadUnit.IsNull() || deadUnit.GetTeamNumber() === p.GetTeamNumber()) return;
            if (killer === undefined || killer.IsNull()) return;
            if (killer !== p && !Tw.isKillCreditedToCarrier(p, deadUnit, killer)) return;

            let shouldRefund = Oh.countsAsHeroForOverhaul(deadUnit, 1);
            if (!shouldRefund) {
                const needed = math.max(1, math.floor(Int.sv(ab, "shard_creep_kills_per_refund", 3)));
                this.creepKills += 1;
                if (this.creepKills >= needed) {
                    this.creepKills = 0;
                    shouldRefund = true;
                }
            }
            if (!shouldRefund) return;

            const refundPct = Int.sv(ab, "shard_kill_cd_refund_pct", 40);
            const cnt = math.min(9, p.GetAbilityCount());
            let advancedAny = false;
            for (let i = 0; i < cnt; i++) {
                const slotAb = p.GetAbilityByIndex(i);
                if (
                    slotAb === undefined ||
                    slotAb.IsNull() ||
                    slotAb.IsItem() ||
                    slotAb.IsPassive() ||
                    slotAb.IsHidden() ||
                    slotAb.GetLevel() <= 0
                ) {
                    continue;
                }
                const lv = math.max(0, slotAb.GetLevel() - 1);
                const maxCd = slotAb.GetCooldown(lv);
                const shave = maxCd > 0 ? maxCd * (refundPct * 0.01) : 0;
                if (Int.advanceAbilityCooldown(slotAb, shave, refundPct * 0.01)) {
                    advancedAny = true;
                }
            }
            if (advancedAny) {
                Oh.burstFx({
                    path: "particles/econ/items/phantom_assassin/pa_crimson_witness_2021/pa_crimson_witness_blur_start.vpcf",
                    pos: p.GetAbsOrigin(),
                    owner: p,
                });
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_pa_phantom_blur")
    class modifier_ot_oh_pa_phantom_blur extends BaseModifier {
        private negatePct = 85;
        private counterPct = 65;
        private counterRange = 1000;
        private veilCutPct = 40;
        private veilCutSpent = false;
        private lastDmgRec = -1;
        private lastDmgRet = 0;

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
            return "phantom_assassin_blur";
        }
        private readVals(params?: { ch?: number; neg?: number; ctr?: number; cr?: number; cut?: number }): void {
            const ab = this.GetAbility();
            this.negatePct = params?.neg ?? Int.sv(ab, "mirage_negate_pct", 85);
            this.counterPct = params?.ctr ?? Int.sv(ab, "counter_dagger_pct", 65);
            this.counterRange = params?.cr ?? Int.sv(ab, "counter_range", 1000);
            this.veilCutPct = params?.cut ?? Int.sv(ab, "veil_cut_pct", 40);
            if (Tw.IS_SRV) {
                const ch =
                    params?.ch ??
                    math.max(1, math.floor(Int.sv(ab, "mirage_charges", 2))) +
                        (Int.hasShard(this.GetCaster()) ? math.floor(Int.sv(ab, "shard_bonus_charges", 2)) : 0);
                this.SetStackCount(ch);
            }
        }
        OnCreated(params?: { ch?: number; neg?: number; ctr?: number; cr?: number; cut?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.veilCutSpent = false;
            this.lastDmgRec = -1;
            this.lastDmgRet = 0;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        OnRefresh(params?: { ch?: number; neg?: number; ctr?: number; cr?: number; cut?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.veilCutSpent = false;
            this.lastDmgRec = -1;
            this.lastDmgRet = 0;
        }
        private flingCounterDagger(p: CDOTA_BaseNPC, att: CDOTA_BaseNPC): void {
            const pIdx = Oh.entIdxOf(p);
            if (pIdx >= 0 && F2.paCounterGuard[pIdx] === true) return;
            const pPos = p.GetAbsOrigin();
            const aPos = att.GetAbsOrigin();
            const dx = aPos.x - pPos.x;
            const dy = aPos.y - pPos.y;
            if (dx * dx + dy * dy > this.counterRange * this.counterRange) return;
            const ab = this.GetAbility();
            const ctrPct = this.counterPct;
            Oh.scheduleOverhaulTimer(0.03, () => {
                if (p.IsNull() || !p.IsAlive() || att.IsNull() || !att.IsAlive() || att.IsInvulnerable()) return undefined;
                if (!Int.isCombatActive(p)) return undefined;
                const liveAb = ab !== undefined && !ab.IsNull() ? ab : undefined;
                if (pIdx >= 0) F2.paCounterGuard[pIdx] = true;
                pcall(function (this: void): void {
                    let dmg = p.GetAverageTrueAttackDamage(att) * (ctrPct * 0.01);
                    const coup = Oh.findAbilityOrOverhaul(p, "phantom_assassin_coup_de_grace");
                    if (coup !== undefined && !coup.IsNull() && coup.GetLevel() > 0) {
                        const daggerCrit = coup.GetSpecialValueFor("dagger_crit_chance");
                        const chance = daggerCrit > 0 ? daggerCrit : coup.GetSpecialValueFor("crit_chance");
                        const bonus = coup.GetSpecialValueFor("crit_bonus");
                        if (bonus > 100 && (p.HasModifier("modifier_phantom_assassin_mark_of_death") || Tw.rollPct(chance))) {
                            dmg = dmg * (bonus * 0.01);
                            Int.playSfx("Hero_PhantomAssassin.CoupDeGrace", att, 0.1, 2);
                        }
                    }
                    Oh.burstFx({
                        path: "particles/econ/items/phantom_assassin/pa_ti8_immortal_head/pa_ti8_immortal_stifling_dagger_explosion.vpcf",
                        ent: att,
                        owner: p,
                        extraPosCps: [3],
                    });
                    Int.playSfx("Hero_PhantomAssassin.Dagger.Target", att, 0.08, 3);
                    Oh.dealOverhaulSpellDamage(p, att, liveAb, dmg, DamageTypes.PHYSICAL, DamageFlag.NO_SPELL_AMPLIFICATION);
                });
                if (pIdx >= 0) F2.paCounterGuard[pIdx] = undefined;
                return undefined;
            });
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.veilCutSpent || params === undefined || params.target === undefined || params.target.IsNull()) {
                return;
            }
            const p = this.GetParent();
            const t = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !t.IsAlive() ||
                t.IsBuilding() ||
                t.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            this.veilCutSpent = true;
            const c = this.GetCaster() ?? p;
            const bonus = p.GetAverageTrueAttackDamage(t) * (this.veilCutPct * 0.01);
            Oh.burstFx({
                path: "particles/econ/items/phantom_assassin/phantom_assassin_arcana_elder_smith/pa_arcana_attack_blink.vpcf",
                ent: t,
                owner: c,
                cp1Hitloc: t,
                extraPosCps: [2, 4],
            });
            Int.playSfx("Hero_PhantomAssassin.Strike.End", t, 0.1, 3);
            Oh.dealOverhaulSpellDamage(c, t, this.GetAbility(), bonus, DamageTypes.PHYSICAL, DamageFlag.NO_SPELL_AMPLIFICATION);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.paBlurFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || event === undefined) return 0;
            const rec = event.record;
            if (rec !== undefined && rec >= 0 && rec === this.lastDmgRec) {
                return this.lastDmgRet;
            }
            if ((event.damage ?? 0) <= 0 && (event.original_damage ?? 0) <= 0) return 0;
            const st = this.GetStackCount();
            if (st <= 0) return 0;
            const p = this.GetParent();
            const att = event.attacker;
            if (p === undefined || p.IsNull() || att === undefined || att.IsNull() || att === p) return 0;
            if (att.GetTeamNumber() === p.GetTeamNumber()) return 0;
            if (Tw.getItemEventHub()?.isReflectOrHpLoss(event.damage_flags)) return 0;
            if (!Int.isSingleTargetHit(event)) return 0;

            this.SetStackCount(st - 1);
            this.flingCounterDagger(p, att);
            const ret = -this.negatePct;
            if (rec !== undefined && rec >= 0) {
                this.lastDmgRec = rec;
                this.lastDmgRet = ret;
            }
            return ret;
        }
        OnTooltip(): number {
            return this.negatePct;
        }
    }
}

// ============================================================================
// GROUP 5: Doom, Clinkz (Death Pact), Night Stalker, Enigma
// ============================================================================

function registerBatchF2Group5(): void {
    // ------------------------------------------------------------------------
    // 16. DOOM — `ot_doom_bringer_devour` (`doom_infernal_feast` -> Adaptive Devour Redesign, +Shard)
    // ------------------------------------------------------------------------

    @registerAbility("ot_doom_bringer_devour")
    class ot_doom_bringer_devour extends BaseAbility {
        GetAOERadius(): number {
            const base = Int.sv(this, "radius", 300);
            return base + (Int.hasShard(this.GetCaster()) ? Int.sv(this, "shard_aspect_aoe_bonus", 120) : 0);
        }
        GetIntrinsicModifierName(): string {
            return "modifier_ot_oh_doom_devour_charges";
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const origin = caster.GetAbsOrigin();
            const rawTarget = this.GetCursorTarget();
            const cursor = this.GetCursorPosition();
            const center = Int.resolveCastCenter(caster, origin, rawTarget, cursor, 650);
            const anchor = Oh.resolveTangibleAllyAnchor(caster);

            const hasShard = Int.hasShard(caster);
            const aoeBonus = hasShard ? Int.sv(this, "shard_aspect_aoe_bonus", 120) : 0;
            const radius = Int.sv(this, "radius", 300) + aoeBonus;
            const chompDmg = Oh.special(this, "chomp_damage");
            const splashMult = Int.sv(this, "splash_pct", 60) * 0.01;
            const bonusGold = Int.sv(this, "bonus_gold", 0);
            const soulDur = Int.sv(this, "soul_duration", 10.0);

            // Handle Shard 2-charge state on cast before Linken's/effects so charges always update consistently.
            if (hasShard && !Int.isProjectedCast(caster) && !anchor.IsNull() && anchor.IsAlive()) {
                const chgMod = anchor.FindModifierByName("modifier_ot_oh_doom_devour_charges") as
                    | modifier_ot_oh_doom_devour_charges
                    | undefined;
                if (chgMod !== undefined && !chgMod.IsNull()) {
                    chgMod.onDevourCast(this);
                }
            }

            if (
                rawTarget !== undefined &&
                !rawTarget.IsNull() &&
                rawTarget.IsAlive() &&
                rawTarget.GetTeamNumber() !== caster.GetTeamNumber()
            ) {
                if (rawTarget.TriggerSpellAbsorb(this)) return;
            }

            const enemies = Oh.queryOverhaulEnemies(caster.GetTeamNumber(), center, radius, true);
            const primary: CDOTA_BaseNPC | undefined =
                rawTarget !== undefined &&
                !rawTarget.IsNull() &&
                rawTarget.IsAlive() &&
                rawTarget.GetTeamNumber() !== caster.GetTeamNumber()
                    ? rawTarget
                    : Oh.pickClosestEnemy(enemies, center.x, center.y);

            const fxPos = primary !== undefined && !primary.IsNull() ? primary.GetAbsOrigin() : center;
            Oh.burstFx({
                path: "particles/econ/items/doom/doom_ti8_immortal_arms/doom_ti8_immortal_devour_ray.vpcf",
                pos: anchor.GetAbsOrigin(),
                owner: caster,
                cp1Hitloc: primary ?? anchor,
            });
            Oh.burstFx({
                path: "particles/econ/items/doom/doom_ti8_immortal_arms/doom_ti8_immortal_devour_ring.vpcf",
                pos: fxPos,
                owner: caster,
                extraPosCps: [1],
            });
            Int.playSfx("Hero_DoomBringer.Devour", anchor, 0.12, 2);

            const soulType = primary !== undefined && Oh.countsAsHeroForOverhaul(primary, 1) ? 2 : 1;

            if (
                primary !== undefined &&
                !primary.IsNull() &&
                primary.IsAlive() &&
                !primary.IsMagicImmune() &&
                !primary.IsDebuffImmune()
            ) {
                if (Int.isNormalExecutableCreep(primary) && primary.GetHealth() * 2 <= primary.GetMaxHealth()) {
                    Int.executeUnitSafely(caster, primary, this);
                } else {
                    Oh.dealOverhaulSpellDamage(caster, primary, this, chompDmg, DamageTypes.MAGICAL);
                }
            }
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === primary) continue;
                Oh.dealOverhaulSpellDamage(caster, e, this, chompDmg * splashMult, DamageTypes.MAGICAL);
            }

            if (!anchor.IsNull() && anchor.IsAlive()) {
                const maxSouls = hasShard ? math.max(1, math.floor(Int.sv(this, "shard_max_banked_souls", 2))) : 1;
                const soulMod = anchor.AddNewModifier(caster, this, "modifier_ot_oh_doom_devour_soul", {
                    duration: soulDur,
                    st: soulType,
                    ms: maxSouls,
                    ab: aoeBonus,
                }) as modifier_ot_oh_doom_devour_soul | undefined;
                if (soulMod !== undefined && !soulMod.IsNull()) {
                    soulMod.bankSoul(soulType, maxSouls, aoeBonus);
                }
                if (bonusGold > 0 && anchor.GetTeamNumber() === DotaTeam.GOODGUYS && anchor.GetPlayerOwnerID() >= 0) {
                    Oh.grantOverhaulAbilityGold(bonusGold, anchor);
                }
            }
        }
    }

    // 0 Hz Shard 2-charge state machine (wakes once per recharge cycle only when below max charges).
    @registerModifier(MOD_FILE, "modifier_ot_oh_doom_devour_charges")
    class modifier_ot_oh_doom_devour_charges extends BaseModifier {
        private charges = 2;
        private nextRestoreAt = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        private refillCharges(): void {
            if (!Tw.IS_SRV) return;
            this.charges = math.max(2, math.floor(Int.sv(this.GetAbility(), "shard_charges", 2)));
            this.nextRestoreAt = 0;
            this.StartIntervalThink(-1);
        }
        public resetRefreshablePassiveIcd(): void {
            this.refillCharges();
        }
        public resetRoundCombatState(): void {
            this.refillCharges();
        }
        OnCreated(): void {
            this.refillCharges();
        }
        onDevourCast(ab: CDOTABaseAbility): void {
            if (!Tw.IS_SRV || ab.IsNull()) return;
            const maxCh = math.max(2, math.floor(Int.sv(ab, "shard_charges", 2)));
            const lv = math.max(0, ab.GetLevel() - 1);
            const effCd = math.max(1.0, ab.GetEffectiveCooldown(lv));
            const now = GameRules.GetGameTime();
            // Refill if round reset / Refresher cleared cooldown since last tracked cast.
            if (this.charges <= 0 && now >= this.nextRestoreAt - 0.1) {
                this.charges = maxCh;
            }
            if (this.charges > maxCh) this.charges = maxCh;
            if (this.charges >= 2) {
                this.charges -= 1;
                if (this.nextRestoreAt <= now) {
                    this.nextRestoreAt = now + effCd;
                    this.StartIntervalThink(effCd);
                }
                ab.EndCooldown();
                ab.StartCooldown(0.35);
            } else {
                this.charges = 0;
                const rem = this.nextRestoreAt > now ? this.nextRestoreAt - now : effCd;
                if (this.nextRestoreAt <= now) {
                    this.nextRestoreAt = now + effCd;
                    this.StartIntervalThink(effCd);
                }
                ab.EndCooldown();
                ab.StartCooldown(math.max(0.35, rem));
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const maxCh = math.max(2, math.floor(Int.sv(ab, "shard_charges", 2)));
            this.charges = math.min(maxCh, this.charges + 1);
            if (ab !== undefined && !ab.IsNull() && this.charges > 0 && ab.GetCooldownTimeRemaining() > 0.4) {
                ab.EndCooldown();
            }
            if (this.charges < maxCh && ab !== undefined && !ab.IsNull()) {
                const lv = math.max(0, ab.GetLevel() - 1);
                const effCd = math.max(1.0, ab.GetEffectiveCooldown(lv));
                this.nextRestoreAt = GameRules.GetGameTime() + effCd;
                this.StartIntervalThink(effCd);
            } else {
                this.nextRestoreAt = 0;
                this.StartIntervalThink(-1);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_doom_infernal_brand")
    class modifier_ot_oh_doom_infernal_brand extends BaseModifier {
        private healRedPct = 50;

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
            return "doom_bringer_devour";
        }
        private readVals(params?: { hr?: number }): void {
            this.healRedPct = params?.hr ?? Int.sv(this.GetAbility(), "brand_heal_red_pct", 50);
        }
        OnCreated(params?: { hr?: number }): void {
            this.readVals(params);
        }
        OnRefresh(params?: { hr?: number }): void {
            this.readVals(params);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.doomBrandFuncs ??= [Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION, ModifierFunction.TOOLTIP]);
        }
        GetModifierPropertyRestorationAmplification(): number {
            return -this.healRedPct;
        }
        OnTooltip(): number {
            return this.healRedPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_doom_devour_soul")
    class modifier_ot_oh_doom_devour_soul extends BaseModifier {
        private souls: number[] = [];
        private aoeBonus = 0;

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
            return "doom_bringer_devour";
        }
        bankSoul(soulType: number, maxSouls: number, aoeBonus: number): void {
            if (!Tw.IS_SRV) return;
            this.aoeBonus = aoeBonus;
            while (this.souls.length >= maxSouls && this.souls.length > 0) {
                this.souls.shift();
            }
            this.souls.push(soulType);
            this.SetStackCount(this.souls.length);
        }
        OnCreated(params?: { ab?: number }): void {
            this.aoeBonus = params?.ab ?? 0;
            if (!Tw.IS_SRV) return;
            this.souls = [];
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/doom/doom_baphomet_set/doom_skullwing_fire.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(fx, 1, Vector(1, 0, 0));
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || this.souls.length === 0 || params === undefined || params.target === undefined || params.target.IsNull()) {
                return;
            }
            const p = this.GetParent();
            const t = params.target;
            const ab = this.GetAbility();
            if (
                p === undefined ||
                p.IsNull() ||
                !t.IsAlive() ||
                t.IsBuilding() ||
                t.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const soulType = this.souls.shift();
            if (soulType === undefined) return;
            const c = this.GetCaster() ?? p;
            const tPos = t.GetAbsOrigin();

            Oh.burstFx({
                path: "particles/econ/items/doom/doom_ti8_immortal_arms/doom_ti8_immortal_devour_scorch_burn.vpcf",
                pos: tPos,
                owner: c,
            });
            Int.playSfx("Hero_DoomBringer.LvlDeath", t, 0.12, 3);

            if (soulType === 2) {
                // Hero/Boss Soul -> Infernal Brand (-50% heal reduction + % max-HP Pure sear, boss-capped).
                const brandDur = Int.sv(ab, "brand_duration", 3.0);
                const healRed = Int.sv(ab, "brand_heal_red_pct", 50);
                const maxHpPct = Int.sv(ab, "brand_max_hp_pct", 8);
                const bossCap = Oh.special(ab, "brand_boss_cap");
                const rawPure = t.GetMaxHealth() * (maxHpPct * 0.01);
                const searDmg = Oh.isBossUnit(t) && bossCap > 0 ? math.min(bossCap, rawPure) : rawPure;
                Oh.dealOverhaulSpellDamage(c, t, ab, searDmg, DamageTypes.PURE, DamageFlag.NO_SPELL_AMPLIFICATION);
                if (!t.IsNull() && t.IsAlive() && !t.IsMagicImmune() && !t.IsDebuffImmune()) {
                    t.AddNewModifier(c, ab, "modifier_ot_oh_doom_infernal_brand", {
                        duration: Tw.scaleEnemyDebuffDur(c, t, brandDur),
                        hr: healRed,
                    });
                }
            } else {
                // Creep Soul -> Hellfire Nova (350u [+120 Shard] magic blast + 1.5s slow).
                const novaRad = Int.sv(ab, "nova_radius", 350) + this.aoeBonus;
                const novaDmg = Oh.special(ab, "nova_damage");
                const slowPct = Int.sv(ab, "nova_slow_pct", 35);
                const slowDur = Int.sv(ab, "nova_slow_dur", 1.5);
                const foes = Oh.queryOverhaulEnemies(c.GetTeamNumber(), tPos, novaRad, true);
                for (let i = 0; i < foes.length; i++) {
                    const e = foes[i];
                    Oh.dealOverhaulSpellDamage(c, e, ab, novaDmg, DamageTypes.MAGICAL);
                    if (!e.IsNull() && e.IsAlive()) {
                        Oh.applyGenericMsSlow(e, c, ab, slowPct, slowDur);
                    }
                }
            }

            if (this.IsNull()) return;
            this.SetStackCount(this.souls.length);
            if (this.souls.length <= 0) {
                this.Destroy();
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.tooltipOnlyFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.GetStackCount();
        }
    }

    // ------------------------------------------------------------------------
    // 17. CLINKZ — `ot_clinkz_death_pact` (`clinkz_soul_pact` -> Dual-Mode Archer Necromancy Redesign)
    // ------------------------------------------------------------------------

    @registerAbility("ot_clinkz_death_pact")
    class ot_clinkz_death_pact extends BaseAbility {
        CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull()) {
                return UnitFilterResult.FAIL_CUSTOM;
            }
            if (target.GetTeamNumber() === caster.GetTeamNumber()) {
                if (target.GetUnitName() === "npc_dota_clinkz_skeleton_archer") {
                    return UnitFilterResult.SUCCESS;
                }
                return UnitFilterResult.FAIL_FRIENDLY;
            }
            if (target.IsOther()) {
                return UnitFilterResult.FAIL_OTHER;
            }
            return UnitFilterResult.SUCCESS;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const rawTarget = this.GetCursorTarget();
            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            if (rawTarget === undefined || rawTarget.IsNull() || !rawTarget.IsAlive()) return;

            const dmg = Oh.special(this, "damage");
            const bonusHp = Oh.special(this, "bonus_hp");
            const tetherDur = Int.sv(this, "tether_duration", 6.0);
            const tetherCount = math.max(1, math.floor(Int.sv(this, "tether_archer_count", 2)));
            const archerDur = Int.sv(this, "archer_duration", 14.0);
            const archerHp = Oh.special(this, "archer_hp");
            const archerAtk = Oh.special(this, "archer_atk");
            const inheritPct = Int.sv(this, "inherit_stat_pct", 20);
            const maxCap = math.max(2, math.floor(Int.sv(this, "max_active_archers", 8)));

            // Mode 2: Friendly Skeleton Archer sacrifice -> 150% heal + Overcharge all surviving archers.
            if (
                rawTarget.GetTeamNumber() === caster.GetTeamNumber() &&
                rawTarget.GetUnitName() === "npc_dota_clinkz_skeleton_archer"
            ) {
                const sacPct = Int.sv(this, "sacrifice_heal_pct", 150) * 0.01;
                const ocBonusDur = Int.sv(this, "overcharge_bonus_dur", 6.0);
                const ocShots = math.max(1, math.floor(Int.sv(this, "overcharge_shots", 3)));
                const ocRad = Int.sv(this, "overcharge_splash_radius", 220);
                const ocPct = Int.sv(this, "overcharge_splash_pct", 75);

                Oh.burstFx({
                    path: "particles/econ/items/clinkz/clinkz_ti9_immortal/clinkz_ti9_summon_start_lava_splash.vpcf",
                    pos: rawTarget.GetAbsOrigin(),
                    owner: caster,
                });
                Int.playSfx("Hero_Clinkz.DeathPact.Cast", anchor, 0.12, 2);
                Int.removeSummonUnit(rawTarget);
                Int.healUnit(anchor, this, bonusHp * sacPct);

                const ownerIdx = Oh.entIdxOf(anchor);
                const list = ownerIdx >= 0 ? Int.pruneSummonList(F2.clinkzArchersByOwner[ownerIdx]) : [];
                for (let i = 0; i < list.length; i++) {
                    const arch = list[i];
                    const killMod = arch.FindModifierByName("modifier_kill");
                    if (killMod !== undefined && !killMod.IsNull()) {
                        killMod.SetDuration(killMod.GetRemainingTime() + ocBonusDur, true);
                    }
                    const aiMod = arch.FindModifierByName("modifier_ot_oh_clinkz_archer_ai");
                    if (aiMod !== undefined && !aiMod.IsNull()) {
                        aiMod.SetDuration(aiMod.GetRemainingTime() + ocBonusDur, true);
                    }
                    arch.AddNewModifier(caster, this, "modifier_ot_oh_clinkz_archer_overcharge", {
                        duration: ocBonusDur + 10.0,
                        sh: ocShots,
                        r: ocRad,
                        sp: ocPct,
                    });
                }
                return;
            }

            // Mode 1: Enemy Soul Siphon + Soul-Tether Mark (honors Linken's & Magic/Debuff Immunity).
            if (
                rawTarget.GetTeamNumber() === caster.GetTeamNumber() ||
                rawTarget.IsOther() ||
                rawTarget.IsMagicImmune() ||
                rawTarget.IsDebuffImmune()
            ) {
                return;
            }
            if (rawTarget.TriggerSpellAbsorb(this)) return;

            const tPos = rawTarget.GetAbsOrigin();
            Oh.burstFx({
                path: "particles/econ/items/clinkz/clinkz_ti9_immortal/clinkz_ti9_summon_start_lava_splash.vpcf",
                pos: tPos,
                owner: caster,
            });
            Int.playSfx("Hero_Clinkz.DeathPact.Cast", anchor, 0.12, 2);
            Int.healUnit(anchor, this, bonusHp);

            const wasAlive = !Oh.isUnitDefeatedOrDead(rawTarget);
            if (Int.isNormalExecutableCreep(rawTarget) && rawTarget.GetHealth() * 2 <= rawTarget.GetMaxHealth()) {
                Int.executeUnitSafely(caster, rawTarget, this);
            } else {
                Oh.dealOverhaulSpellDamage(caster, rawTarget, this, dmg, DamageTypes.MAGICAL);
            }

            if (wasAlive && (rawTarget.IsNull() || !rawTarget.IsAlive() || Oh.isUnitDefeatedOrDead(rawTarget))) {
                raiseCinderArchers(caster, this, tPos, tetherCount, archerDur, archerHp, archerAtk, inheritPct, maxCap);
            } else if (!rawTarget.IsNull() && rawTarget.IsAlive()) {
                rawTarget.AddNewModifier(caster, this, "modifier_ot_oh_clinkz_soul_tether", {
                    duration: Tw.scaleEnemyDebuffDur(caster, rawTarget, tetherDur),
                    cnt: tetherCount,
                    ad: archerDur,
                    ahp: archerHp,
                    aatk: archerAtk,
                    inh: inheritPct,
                    cap: maxCap,
                });
            }
        }
    }

    function raiseCinderArchers(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        center: Vector,
        count: number,
        dur: number,
        hp: number,
        atk: number,
        inheritPct: number,
        maxCap: number,
    ): void {
        if (caster.IsNull() || ab === undefined || ab.IsNull() || F2.spawnClinkzArcherFn === undefined) return;
        for (let i = 0; i < count; i++) {
            const ang = (2.0 * math.pi * i) / math.max(1, count);
            const sp = GetGroundPosition(Vector(center.x + math.cos(ang) * 90, center.y + math.sin(ang) * 90, center.z), caster);
            const u = F2.spawnClinkzArcherFn(caster, ab, sp, dur, hp, atk, inheritPct, maxCap, true);
            if (u !== undefined && !u.IsNull()) {
                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/teleport/teleport_start_fall2022_beam.vpcf",
                    pos: u.GetAbsOrigin(),
                    owner: caster,
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_clinkz_soul_tether")
    class modifier_ot_oh_clinkz_soul_tether extends BaseModifier {
        private count = 2;
        private archerDur = 14.0;
        private archerHp = 400;
        private archerAtk = 36;
        private inheritPct = 20;
        private maxCap = 8;
        private raised = false;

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
            return "clinkz_death_pact";
        }
        private readVals(params?: {
            cnt?: number;
            ad?: number;
            ahp?: number;
            aatk?: number;
            inh?: number;
            cap?: number;
        }): void {
            const ab = this.GetAbility();
            this.count = math.max(1, math.floor(params?.cnt ?? Int.sv(ab, "tether_archer_count", 2)));
            this.archerDur = params?.ad ?? Int.sv(ab, "archer_duration", 14.0);
            this.archerHp = params?.ahp ?? Oh.special(ab, "archer_hp");
            this.archerAtk = params?.aatk ?? Oh.special(ab, "archer_atk");
            this.inheritPct = params?.inh ?? Int.sv(ab, "inherit_stat_pct", 20);
            this.maxCap = math.max(2, math.floor(params?.cap ?? Int.sv(ab, "max_active_archers", 8)));
        }
        OnCreated(params?: { cnt?: number; ad?: number; ahp?: number; aatk?: number; inh?: number; cap?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.raised = false;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/clinkz/clinkz_ti9_immortal/clinkz_ti9_mouth_splat.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 2, p);
                setPfxControlEntHitloc(fx, 3, p);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_DEATH", this, this.onUnitDeath);
            }
        }
        OnRefresh(params?: { cnt?: number; ad?: number; ahp?: number; aatk?: number; inh?: number; cap?: number }): void {
            this.readVals(params);
        }
        private onUnitDeath(): void {
            if (!Tw.IS_SRV || this.raised) return;
            this.raised = true;
            const p = this.GetParent();
            const c = this.GetCaster();
            if (p === undefined || p.IsNull() || c === undefined || c.IsNull() || !Int.isCombatActive(c)) return;
            raiseCinderArchers(
                c,
                this.GetAbility(),
                p.GetAbsOrigin(),
                this.count,
                this.archerDur,
                this.archerHp,
                this.archerAtk,
                this.inheritPct,
                this.maxCap,
            );
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.tooltipOnlyFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.count;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_clinkz_archer_overcharge")
    class modifier_ot_oh_clinkz_archer_overcharge extends BaseModifier {
        private splashRad = 220;
        private splashPct = 75;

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
            return "clinkz_death_pact";
        }
        private readVals(params?: { sh?: number; r?: number; sp?: number }): void {
            const ab = this.GetAbility();
            this.splashRad = params?.r ?? Int.sv(ab, "overcharge_splash_radius", 220);
            this.splashPct = params?.sp ?? Int.sv(ab, "overcharge_splash_pct", 75);
            if (Tw.IS_SRV) {
                const shots = math.max(1, math.floor(params?.sh ?? Int.sv(ab, "overcharge_shots", 3)));
                this.SetStackCount(shots);
            }
        }
        OnCreated(params?: { sh?: number; r?: number; sp?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/clinkz/clinkz_ti9_immortal/clinkz_ti9_mouth_splat.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                setPfxControlEntHitloc(fx, 2, p);
                setPfxControlEntHitloc(fx, 3, p);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onArcherAttack, true);
            }
        }
        OnRefresh(params?: { sh?: number; r?: number; sp?: number }): void {
            this.readVals(params);
        }
        private onArcherAttack(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const st = this.GetStackCount();
            if (st <= 0) return;
            const p = this.GetParent();
            const t = params.target;
            if (p === undefined || p.IsNull() || !t.IsAlive() || t.IsBuilding() || t.GetTeamNumber() === p.GetTeamNumber()) {
                return;
            }
            const c = this.GetCaster() ?? p;
            const ab = this.GetAbility();
            const tPos = t.GetAbsOrigin();
            const splashRad = this.splashRad;
            const splashDmg = p.GetAverageTrueAttackDamage(t) * (this.splashPct * 0.01);
            const next = st - 1;
            if (next <= 0) {
                this.Destroy();
            } else {
                this.SetStackCount(next);
            }
            Oh.burstFx({
                path: "particles/econ/items/clinkz/clinkz_ti9_immortal/clinkz_ti9_summon_start_lava_splash.vpcf",
                pos: tPos,
                owner: c,
            });
            const foes = Oh.queryOverhaulEnemies(c.GetTeamNumber(), tPos, splashRad, true);
            for (let i = 0; i < foes.length; i++) {
                Oh.dealOverhaulSpellDamage(c, foes[i], ab, splashDmg, DamageTypes.MAGICAL);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.tooltipOnlyFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            return this.GetStackCount();
        }
    }

    // ------------------------------------------------------------------------
    // 18. NIGHT STALKER — `ot_night_stalker_midnight_feast` (`ns_umbral_feast` -> Day/Night Predator Maul Redesign)
    // ------------------------------------------------------------------------

    @registerAbility("ot_night_stalker_midnight_feast")
    class ot_night_stalker_midnight_feast extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const primary = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || primary === undefined || primary.IsNull() || !primary.IsAlive()) {
                return;
            }
            if (primary.GetTeamNumber() === caster.GetTeamNumber() || primary.IsMagicImmune() || primary.IsDebuffImmune()) return;
            if (primary.TriggerSpellAbsorb(this)) return;

            const anchor = Oh.resolveTangibleAllyAnchor(caster);
            const origin = caster.GetAbsOrigin();
            const tPos = primary.GetAbsOrigin();
            const lungeRange = Int.sv(this, "lunge_range", 400);
            const biteDmg = Oh.special(this, "bite_damage");
            const healAmt = Oh.special(this, "heal_amount");
            const manaPct = Int.sv(this, "mana_restore_pct", 30) * 0.01;
            const daySlowPct = Int.sv(this, "day_slow_pct", 25);
            const daySlowDur = Int.sv(this, "day_slow_dur", 3.0);
            const dayKillCdr = Int.sv(this, "day_kill_cdr", 3.0);
            const nightFearDur = Int.sv(this, "night_fear_dur", 1.0);
            const nightMauls = math.max(1, math.floor(Int.sv(this, "night_maul_attacks", 2)));
            const nightLeechPct = Int.sv(this, "night_leech_pct", 15) * 0.01;

            // Short predator lunge up to lunge_range if not rooted.
            const dir = Int.dir2D(origin, tPos, caster);
            if (!Int.isProjectedCast(caster) && !caster.IsRooted() && dir.dist > 120) {
                const stepDist = math.min(lungeRange, math.max(0, dir.dist - 96));
                const lungePos = Vector(origin.x + dir.ux * stepDist, origin.y + dir.uy * stepDist, tPos.z);
                Int.safeDisplaceHero(caster, lungePos, origin);
            }

            Oh.burstFx({
                path: "particles/econ/events/fall_2022/teleport/teleport_start_fall2022_l.vpcf",
                ent: primary,
                owner: caster,
            });
            Int.playSfx("Hero_Nightstalker.Darkness", anchor, 0.15, 2);

            const wasAlive = !Oh.isUnitDefeatedOrDead(primary);
            if (Int.isNormalExecutableCreep(primary) && primary.GetHealth() * 2 <= primary.GetMaxHealth()) {
                Int.executeUnitSafely(caster, primary, this);
            } else {
                Oh.dealOverhaulSpellDamage(caster, primary, this, biteDmg, DamageTypes.MAGICAL);
            }

            if (!anchor.IsNull() && anchor.IsAlive()) {
                Int.healUnit(anchor, this, healAmt);
                if (healAmt * manaPct > 0) anchor.GiveMana(healAmt * manaPct);
            }

            const isNight =
                !GameRules.IsDaytime() ||
                GameRules.IsNightstalkerNight() ||
                GameRules.IsTemporaryNight() ||
                anchor.HasModifier("modifier_night_stalker_darkness") ||
                anchor.HasModifier("modifier_ot_oh_ns_eclipse_dome");

            if (!isNight) {
                // Daytime: Blood Scent slow (-25% MS, 3s) that refunds 3.0s CD on kill.
                if (wasAlive && (primary.IsNull() || !primary.IsAlive() || Oh.isUnitDefeatedOrDead(primary))) {
                    Int.shaveCooldownSec(this, dayKillCdr);
                } else if (!primary.IsNull() && primary.IsAlive()) {
                    primary.AddNewModifier(caster, this, "modifier_ot_oh_ns_blood_scent", {
                        duration: Tw.scaleEnemyDebuffDur(caster, primary, daySlowDur),
                        sp: daySlowPct,
                        cdr: dayKillCdr,
                    });
                }
                return;
            }

            // Nighttime (or Dark Ascension): Frenzied Feast -> 1.0s Terror Fear + 2 rapid maul claws leeching 15% HP/Mana.
            if (!primary.IsNull() && primary.IsAlive()) {
                primary.AddNewModifier(caster, this, "modifier_ot_oh_ns_terror_fear", {
                    duration: Tw.scaleEnemyDebuffDur(caster, primary, nightFearDur),
                    fx: anchor.GetAbsOrigin().x,
                    fy: anchor.GetAbsOrigin().y,
                });
                const abRef = this;
                const performMaulClaw = (): void => {
                    if (anchor.IsNull() || !anchor.IsAlive() || primary.IsNull() || !primary.IsAlive()) return;
                    if (!Int.isCombatActive(anchor)) return;
                    const hpBefore = primary.GetHealth();
                    if (!Oh.fireGuardedAttack(anchor, primary, PROC_BIT_NS_MAUL, true, 100, false)) return;
                    const hpAfter = primary.IsNull() || !primary.IsAlive() ? 0 : primary.GetHealth();
                    const dealt = math.max(0, hpBefore - hpAfter);
                    if (dealt > 0 && !anchor.IsNull() && anchor.IsAlive()) {
                        const leech = dealt * nightLeechPct;
                        const liveAb = !abRef.IsNull() ? abRef : undefined;
                        Int.healUnit(anchor, liveAb, leech);
                        anchor.GiveMana(leech);
                    }
                };
                performMaulClaw();
                for (let m = 1; m < nightMauls; m++) {
                    Oh.scheduleOverhaulTimer(0.12 * m, () => {
                        performMaulClaw();
                        return undefined;
                    });
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ns_blood_scent")
    class modifier_ot_oh_ns_blood_scent extends BaseModifier {
        private slowPct = 25;
        private killCdr = 3.0;
        private refunded = false;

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
            return "night_stalker_midnight_feast";
        }
        private readVals(params?: { sp?: number; cdr?: number }): void {
            const ab = this.GetAbility();
            this.slowPct = params?.sp ?? Int.sv(ab, "day_slow_pct", 25);
            this.killCdr = params?.cdr ?? Int.sv(ab, "day_kill_cdr", 3.0);
        }
        OnCreated(params?: { sp?: number; cdr?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.refunded = false;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/nightstalker/nightstalker_ti10_silence/nightstalker_ti10_crimson_vortex.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 1, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                setPfxControlEntHitloc(fx, 3, p, pos);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeTarget(p, "ON_DEATH", this, this.onUnitDeath);
            }
        }
        OnRefresh(params?: { sp?: number; cdr?: number }): void {
            this.readVals(params);
        }
        private onUnitDeath(): void {
            if (!Tw.IS_SRV || this.refunded) return;
            this.refunded = true;
            Int.shaveCooldownSec(this.GetAbility(), this.killCdr);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.nsBloodScentFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
        OnTooltip(): number {
            return this.slowPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_ns_terror_fear")
    class modifier_ot_oh_ns_terror_fear extends BaseModifier {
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
            return "night_stalker_crippling_fear";
        }
        GetEffectName(): string {
            return Oh.spellParticle("particles/econ/items/nightstalker/nightstalker_cc_2022/nightstalker_cc_2022_steam.vpcf");
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        OnCreated(params?: { fx?: number; fy?: number }): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsAlive() || Oh.isDisplacementImmuneUnit(p)) return;
            const pPos = p.GetAbsOrigin();
            const fromX = params?.fx ?? pPos.x;
            const fromY = params?.fy ?? pPos.y;
            const dx = pPos.x - fromX;
            const dy = pPos.y - fromY;
            const dist = math.sqrt(dx * dx + dy * dy);
            const ux = dist > 1 ? dx / dist : 1;
            const uy = dist > 1 ? dy / dist : 0;
            const fleePos = GetGroundPosition(Vector(pPos.x + ux * 280, pPos.y + uy * 280, pPos.z), p);
            p.MoveToPosition(fleePos);
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (F2.fearStates ??= {
                [ModifierState.COMMAND_RESTRICTED]: true,
                [ModifierState.SILENCED]: true,
                [ModifierState.DISARMED]: true,
            });
        }
    }

    // ------------------------------------------------------------------------
    // 19. ENIGMA — `ot_enigma_forge_spirit` (`enigma_infernus_forge_spirits`)
    // ------------------------------------------------------------------------

    @registerAbility("ot_enigma_forge_spirit")
    class ot_enigma_forge_spirit extends BaseAbility {
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const src = Oh.resolveTangibleAllyAnchor(caster);
            const center = caster.GetAbsOrigin();
            const fwd = caster.GetForwardVector();
            const baseAng = math.atan2(fwd.y, fwd.x);

            const count = math.max(1, math.floor(Int.sv(this, "spirit_count", 2)));
            const eDur = Int.sv(this, "spirit_duration", 24.0);
            const minHp = Oh.special(this, "spirit_hp");
            const minAtk = Oh.special(this, "spirit_atk");
            const share = math.max(0.05, Int.sv(this, "inherit_stat_pct", 30) * 0.01);
            const shredPerHit = Int.sv(this, "armor_shred_per_hit", 2.25);
            const maxStacks = math.max(1, math.floor(Int.sv(this, "max_armor_stacks", 20)));
            const shredDur = Int.sv(this, "shred_duration", 5.0);
            const targetRange = Int.sv(this, "attack_range", 690);

            // Replace prior pair of spirits on recast (matching vanilla cap & preventing summon spam).
            const ownerIdx = Oh.entIdxOf(src);
            if (ownerIdx >= 0) {
                const prev = F2.enigmaSpiritsByOwner[ownerIdx];
                if (prev !== undefined) {
                    for (let i = 0; i < prev.length; i++) {
                        Int.removeSummonUnit(prev[i]);
                    }
                    F2.enigmaSpiritsByOwner[ownerIdx] = [];
                }
            }

            // Strictly inherit tooltip-documented 30% HP, Armor, MR, and Attack Damage (zero AS/BAT double-dip).
            const effHp = math.max(minHp, src.GetMaxHealth() * share);
            const avgBaseAtk = (src.GetBaseDamageMin() + src.GetBaseDamageMax()) * 0.5;
            const srcAtk = math.max(
                typeof src.GetAverageTrueAttackDamage === "function" ? src.GetAverageTrueAttackDamage(src) : avgBaseAtk,
                avgBaseAtk,
            );
            const effAtk = math.max(minAtk, srcAtk * share);
            const effArmor = math.max(3, src.GetPhysicalArmorValue(false) * share);
            const mrReader = src as unknown as { Script_GetMagicalArmorValue?: (inflictor?: object) => number };
            const srcMrPct =
                typeof mrReader.Script_GetMagicalArmorValue === "function"
                    ? (mrReader.Script_GetMagicalArmorValue(undefined) ?? 0) * 100
                    : 0;
            const effMrPct = math.max(0, math.min(95, srcMrPct * share));

            Int.playSfx("Hero_Enigma.Demonic_Conversion", caster, 0.12, 2);

            for (let i = 0; i < count; i++) {
                const ang = count === 2 ? baseAng + (i === 0 ? -0.65 : 0.65) : baseAng + (2.0 * math.pi * i) / count;
                const sp = GetGroundPosition(
                    Vector(center.x + math.cos(ang) * 125, center.y + math.sin(ang) * 125, center.z),
                    caster,
                );
                const u = Oh.spawnRoundBoundSummon(
                    caster,
                    "npc_dota_invoker_forged_spirit",
                    sp,
                    eDur,
                    effHp,
                    effAtk * 0.9,
                    effAtk * 1.1,
                    effArmor,
                    true,
                );
                if (u !== undefined && !u.IsNull()) {
                    u.SetMoveCapability(UnitMoveCapability.GROUND);
                    u.SetAttackCapability(UnitAttackCapability.RANGED_ATTACK);
                    u.SetRangedProjectileName(
                        Oh.spellParticle("particles/econ/items/enigma/enigma_geodesic/enigma_base_attack_eidolon_geodesic.vpcf"),
                    );
                    u.SetBaseMoveSpeed(340);
                    u.SetBaseMagicalResistanceValue(effMrPct);
                    const baseRange =
                        typeof u.GetBaseAttackRange === "function"
                            ? u.GetBaseAttackRange()
                            : typeof u.Script_GetAttackRange === "function"
                              ? u.Script_GetAttackRange()
                              : 300;
                    const rangeBonus = math.max(0, targetRange - baseRange);
                    u.AddNewModifier(caster, this, "modifier_ot_oh_enigma_forge_spirit_ai", {
                        duration: eDur,
                        rng: rangeBonus,
                        shred: shredPerHit,
                        max_st: maxStacks,
                        sdur: shredDur,
                    });
                    Oh.burstFx({
                        path: "particles/econ/items/enigma/enigma_geodesic/enigma_base_attack_launch_geodesic.vpcf",
                        pos: u.GetAbsOrigin(),
                        owner: caster,
                        extraPosCps: [9],
                    });
                    Int.trackOwnerSummon(F2.enigmaSpiritsByOwner, src, u, count);
                    Int.issueInitialSummonOrder(u, src);
                }
            }
            Int.ensureFocusBridge(src, this, eDur);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_enigma_melting_strike_debuff")
    class modifier_ot_oh_enigma_melting_strike_debuff extends BaseModifier {
        private shredPerStack = 2.25;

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
            return "forged_spirit_melting_strike";
        }
        private readVals(params?: { shred?: number; max_st?: number }): void {
            const ab = this.GetAbility();
            this.shredPerStack = params?.shred ?? Int.sv(ab, "armor_shred_per_hit", 2.25);
            if (Tw.IS_SRV) {
                const maxSt = math.max(1, math.floor(params?.max_st ?? Int.sv(ab, "max_armor_stacks", 20)));
                this.SetStackCount(math.min(maxSt, this.GetStackCount() + 1));
            }
        }
        OnCreated(params?: { shred?: number; max_st?: number }): void {
            this.readVals(params);
        }
        OnRefresh(params?: { shred?: number; max_st?: number }): void {
            this.readVals(params);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.enigmaMeltingFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS, ModifierFunction.TOOLTIP]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -(this.GetStackCount() * this.shredPerStack);
        }
        OnTooltip(): number {
            return this.GetStackCount() * this.shredPerStack;
        }
    }

    // 0 Hz Forge Spirit modifier (zero polling, zero CustomTransmitterData; native target acquisition + owner focus bridge).
    @registerModifier(MOD_FILE, "modifier_ot_oh_enigma_forge_spirit_ai")
    class modifier_ot_oh_enigma_forge_spirit_ai extends BaseModifier {
        private rangeBonus = 390;
        private shredPerHit = 2.25;
        private maxStacks = 20;
        private shredDur = 5.0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        private readVals(params?: { rng?: number; shred?: number; max_st?: number; sdur?: number }): void {
            const ab = this.GetAbility();
            const targetRange = Int.sv(ab, "attack_range", 690);
            const p = this.GetParent();
            const baseRange =
                p !== undefined && !p.IsNull() && typeof p.GetBaseAttackRange === "function"
                    ? p.GetBaseAttackRange()
                    : 0;
            this.rangeBonus = params?.rng ?? math.max(0, targetRange - baseRange);
            this.shredPerHit = params?.shred ?? Int.sv(ab, "armor_shred_per_hit", 2.25);
            this.maxStacks = math.max(1, math.floor(params?.max_st ?? Int.sv(ab, "max_armor_stacks", 20)));
            this.shredDur = params?.sdur ?? Int.sv(ab, "shred_duration", 5.0);
        }
        OnCreated(params?: { rng?: number; shred?: number; max_st?: number; sdur?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const pos = p.GetAbsOrigin();
                const fx = Oh.createSpellParticle(
                    "particles/econ/items/enigma/enigma_world_chasm/enigma_world_chasm_rings.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControlEnt(fx, 2, p, ParticleAttachment.ABSORIGIN_FOLLOW, "", pos, true);
                setPfxControlEntHitloc(fx, 3, p, pos);
                this.AddParticle(fx, false, false, -1, false, false);
                Tw.getItemEventHub()?.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onAttackLanded, true);
            }
        }
        OnRefresh(params?: { rng?: number; shred?: number; max_st?: number; sdur?: number }): void {
            this.readVals(params);
        }
        private onAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || params.target === undefined || params.target.IsNull()) return;
            const p = this.GetParent();
            const t = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                !t.IsAlive() ||
                t.IsInvulnerable() ||
                t.IsBuilding() ||
                t.IsOther() ||
                Oh.isUnitDefeatedOrDead(t) ||
                t.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const c = this.GetCaster();
            const effCaster = c !== undefined && !c.IsNull() ? c : p;
            Oh.burstFx({
                path: "particles/econ/items/enigma/enigma_geodesic/enigma_base_attack_explosion_geodesic.vpcf",
                ent: t,
                owner: effCaster,
                cp1Hitloc: t,
                extraPosCps: [3],
            });
            t.AddNewModifier(effCaster, this.GetAbility(), "modifier_ot_oh_enigma_melting_strike_debuff", {
                duration: Tw.scaleEnemyDebuffDur(effCaster, t, this.shredDur),
                shred: this.shredPerHit,
                max_st: this.maxStacks,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (F2.enigmaSpiritFuncs ??= [ModifierFunction.ATTACK_RANGE_BONUS]);
        }
        GetModifierAttackRangeBonus(): number {
            return this.rangeBonus;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }
}

registerBatchF2Group1();
registerBatchF2Group2();
registerBatchF2Group3();
registerBatchF2Group4();
registerBatchF2Group5();
