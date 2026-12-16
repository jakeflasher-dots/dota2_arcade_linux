import { MUTATION_COMBAT_GEN as TUNING } from "../shared/client_modifier_tuning_generated";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
/** Server-side spell dispatch and event matching for ability transformations. */
import { readAbilityDamage } from "../core/ability_amounts";
import { ABILITY_ATTR_AMP_SHARE, computeDampedSpellAmpMult } from "../core/attr_amp_damping_catalog";
import { getEffectiveAttrSpellAmpFrac } from "../core/temp_attr_ledger";
import { UnitFlag, UnitFlag2, UnitStateSoA, hasUnitFlag, hasUnitFlag2, uEntIdx } from "../core/unit_state_soa";
import { GENERATED_COMPANION_TO_PARENT_MAP, getAbilityCompatMask } from "../data/omg_mutation_catalog";
import {
    OT_COMPAT_ACT_ANY,
    OtCompatTag,
} from "../shared/omg_mutation_shared";
import type { OmgArbiterApi, OmgMutatorHandler, ProjectedCastOpts, SlotDriverCtx } from "./omg_mutator_types";

export const DRV_HOOK_DAMAGE_DEALT = 1 << 0;
export const DRV_HOOK_OWNER_DAMAGED = 1 << 1;
export const DRV_HOOK_MOD_GAINED = 1 << 2;
export const DRV_HOOK_ENEMY_KILLED = 1 << 4;
export const DRV_HOOK_ENEMY_CAST = 1 << 5;
export const DRV_HOOK_SHIELD_BROKEN = 1 << 6;

export interface SlotDriverRuntimeCtx extends SlotDriverCtx {
    rtAbilityName: string;
    hookMask: number;
    matchedInflictorIds: Record<number, boolean | undefined>;
    triggeredCastIds: Record<number, boolean | undefined>;
}

export interface SecondaryCastDispatchOpts {
    originX: number;
    originY: number;
    originZ: number;
    target?: CDOTA_BaseNPC;
    cursorX?: number;
    cursorY?: number;
    cursorZ?: number;
    hasCursor?: boolean;
    vecEndX?: number;
    vecEndY?: number;
    hasVecEnd?: boolean;
    potencyPct: number;
    ccDurScalePct?: number;
    maxChannelSec?: number;
    withPhantom?: boolean;
    phantomDurSec?: number;
    phantomRate?: number;
    phantomScale?: number;
    pointBlank?: boolean;
    preserveManaAndCd?: boolean;
    preserveCasterAngles?: boolean;
    autoAimIfNoTarget?: boolean;
    useCastSnap?: boolean;
}

export interface OmgArbiterRuntimeApi extends OmgArbiterApi {
    dispatchSecondaryCast(
        ctx: SlotDriverCtx,
        ab: CDOTABaseAbility | undefined,
        opts: SecondaryCastDispatchOpts,
    ): boolean;
    lastDispatchedStandHandle: number;
}

const C = {
    dmgProbeKeys: [
        "damage",
        "base_damage",
        "blast_damage",
        "pulse_damage",
        "aoe_damage",
        "burn_damage",
        "total_damage",
        "ability_damage",
    ] as readonly string[],
    projScratch: {
        caster: undefined as unknown as CDOTA_BaseNPC_Hero,
        ability: undefined as unknown as CDOTABaseAbility,
        originX: 0,
        originY: 0,
        originZ: 0,
        target: undefined,
        cursorX: 0,
        cursorY: 0,
        cursorZ: 0,
        hasCursor: false,
        vecEndX: undefined,
        vecEndY: undefined,
        hasVecEnd: false,
        potencyPct: 100,
        ccDurScalePct: undefined,
        preserveCasterAngles: undefined,
        pointBlankImpact: undefined,
    } as ProjectedCastOpts,
};

export function computeDriverHookMask(
    handler: OmgMutatorHandler | undefined,
): number {
    if (handler === undefined) {
        return 0;
    }
    let mask = 0;
    if (handler?.onMutatedDamageDealt !== undefined) mask |= DRV_HOOK_DAMAGE_DEALT;
    if (handler?.onOwnerDamagedOrEvaded !== undefined) mask |= DRV_HOOK_OWNER_DAMAGED;
    if (handler?.onModifierGained !== undefined) {
        mask |= DRV_HOOK_MOD_GAINED;
    }
    if (handler?.onEnemyKilled !== undefined) mask |= DRV_HOOK_ENEMY_KILLED;
    if (handler?.onEnemySpellCastNearby !== undefined) mask |= DRV_HOOK_ENEMY_CAST;
    if (handler?.onAstralShieldBroken !== undefined) mask |= DRV_HOOK_SHIELD_BROKEN;
    return mask;
}

export function dist2D(dx: number, dy: number): number {
    return Math.sqrt(dx * dx + dy * dy);
}

export function norm2D(dx: number, dy: number, fbX: number, fbY: number): LuaMultiReturn<[number, number, number]> {
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > 1e-3) {
        return $multi(dx / len, dy / len, len);
    }
    const fl = Math.sqrt(fbX * fbX + fbY * fbY);
    if (fl > 1e-3) {
        return $multi(fbX / fl, fbY / fl, 0);
    }
    return $multi(1, 0, 0);
}

export function isAliveNpc(u: CDOTA_BaseNPC | undefined): u is CDOTA_BaseNPC {
    return u !== undefined && !u.IsNull() && u.IsAlive();
}

export function resolveEntNpc(entIdx: number): CDOTA_BaseNPC | undefined {
    if (entIdx <= 0) return undefined;
    const ent = EntIndexToHScript(entIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
    return ent !== undefined && !ent.IsNull() && ent.IsAlive() ? ent : undefined;
}

export function resolveEntAb(entIdx: number): CDOTABaseAbility | undefined {
    if (entIdx <= 0) return undefined;
    const ent = EntIndexToHScript(entIdx as EntityIndex) as CDOTABaseAbility | undefined;
    return ent !== undefined && !ent.IsNull() ? ent : undefined;
}

export function isTwinOrSameAbility(cand: CDOTABaseAbility | undefined, boundAb: CDOTABaseAbility): boolean {
    if (cand === undefined || cand.IsNull() || boundAb === undefined || boundAb.IsNull()) {
        return false;
    }
    if (cand === boundAb) return true;
    const candName = cand.GetAbilityName();
    return candName !== "" && candName === boundAb.GetAbilityName();
}

export function resolveExecAb(ctx: SlotDriverCtx, castAb?: CDOTABaseAbility): CDOTABaseAbility {
    if (castAb !== undefined && !castAb.IsNull() && isTwinOrSameAbility(castAb, ctx.runtimeAbility)) {
        ctx.i7 = castAb.entindex() as number;
        return castAb;
    }
    const prev = resolveEntAb(ctx.i7);
    if (prev !== undefined && !prev.IsHidden() && isTwinOrSameAbility(prev, ctx.runtimeAbility)) {
        return prev;
    }
    return ctx.runtimeAbility;
}

export function resolveEffectiveCompatMask(ab: CDOTABaseAbility, ctxFallbackMask = 0): number {
    if (ab === undefined || ab.IsNull()) return ctxFallbackMask;
    const abName = ab.GetAbilityName();
    let mask = getAbilityCompatMask(abName);
    if (mask === 0) {
        const parentName = GENERATED_COMPANION_TO_PARENT_MAP[abName];
        if (parentName !== undefined) {
            mask = getAbilityCompatMask(parentName);
        }
    }
    if (mask !== 0) return mask;
    if (ctxFallbackMask !== 0) return ctxFallbackMask;

    const beh = getSafeBehaviorBits(ab);
    if ((beh & AbilityBehavior.PASSIVE) !== 0) mask |= OtCompatTag.PASSIVE_PROC;
    if ((beh & AbilityBehavior.NO_TARGET) !== 0) mask |= OtCompatTag.ACT_NOTGT_OFF;
    if ((beh & AbilityBehavior.UNIT_TARGET) !== 0) {
        mask |=
            ab.GetAbilityTargetTeam() === UnitTargetTeam.FRIENDLY
                ? OtCompatTag.ACT_UNIT_ALLY
                : OtCompatTag.ACT_UNIT_ENEMY;
    }
    if ((beh & (AbilityBehavior.POINT | AbilityBehavior.AOE)) !== 0) mask |= OtCompatTag.ACT_POINT_AOE;
    if ((beh & AbilityBehavior.CHANNELLED) !== 0) mask |= OtCompatTag.CHANNELLED;
    if ((beh & AbilityBehavior.TOGGLE) !== 0) mask |= OtCompatTag.TOGGLE;
    if ((beh & AbilityBehavior.AUTOCAST) !== 0) mask |= OtCompatTag.ATTACK_ORB;
    if ((beh & AbilityBehavior.VECTOR_TARGETING) !== 0) mask |= OtCompatTag.ACT_VECTOR;
    if (ab.GetCastPoint() > 0) mask |= OtCompatTag.HAS_CAST_POINT;
    return mask;
}

export function isTrueBoss(u: CDOTA_BaseNPC, _eIdx: number): boolean {
    return u.IsAncient() || u.IsBoss();
}

/** Team-symmetric apex-leader check (`EB*` Bosses on `BADGUYS` + Player `Commander` on `GOODGUYS`). */
export function isTrueBossOrCommander(u: CDOTA_BaseNPC, eIdx: number): boolean {
    if (isTrueBoss(u, eIdx)) return true;
    return eIdx >= 0 && hasUnitFlag(eIdx, UnitFlag.IS_COMMANDER);
}

export function isBossOrHero(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull()) return false;
    const eIdx = uEntIdx(u);
    if (
        eIdx >= 0 &&
        hasUnitFlag(
            eIdx,
            UnitFlag.IS_CAPTAIN |
                UnitFlag.IS_HERO_CREEP |
                UnitFlag.IS_COMMANDER |
                UnitFlag.IS_ENEMY_LEADER,
        )
    ) {
        return true;
    }
    return u.IsRealHero() || u.IsConsideredHero() || u.IsBoss() || u.IsAncient();
}

export function isSkipDurExtendMod(modName: string): boolean {
    return (
        modName === "" ||
        string.find(modName, "modifier_ot_mutator_", 1, true)[0] === 1 ||
        modName.indexOf("reapers_scythe") >= 0 ||
        modName.indexOf("astral_imprisonment") >= 0
    );
}

/** Resolves a unit's fractional attribute-derived Spell Amp (`0` for `BADGUYS` or non-scaling units). */
export function resolveCasterAttrSpellAmpFrac(caster: CDOTA_BaseNPC | undefined): number {
    if (caster === undefined || caster.IsNull()) {
        return 0;
    }
    const cIdx = uEntIdx(caster);
    if (cIdx < 0) {
        return 0;
    }
    if (caster.GetTeamNumber() !== DotaTeam.GOODGUYS && !hasUnitFlag2(cIdx, UnitFlag2.MIRAGE_CLONE)) return 0;
    return UnitStateSoA.attrSpellAmpFrac[cIdx] ?? 0;
}

/**
 * Estimates secondary-cast / bypass spell damage with catalog-aware attribute Spell Amp damping:
 * - Applies `ABILITY_ATTR_AMP_SHARE[abName]` (`wAb`, default `1.0`) to the flat/KV/level-floor component.
 * - Damps the intelligence floor excess by the authored share limit so high-INT Commanders do not double-dip `INT * AttrSpellAmp`.
 */
export function estimateDampedSpellDamage(
    owner: CDOTA_BaseNPC | undefined,
    ab: CDOTABaseAbility | undefined,
): number {
    let best = 0;
    let abName = "";
    if (ab !== undefined && !ab.IsNull()) {
        abName = ab.GetAbilityName();
        const kvAbDmg = ab.GetSpecialValueFor("AbilityDamage");
        if (kvAbDmg > best && kvAbDmg < TUNING.damageProbeLimit) best = kvAbDmg;
        const topDmg = readAbilityDamage(ab);
        if (topDmg > best && topDmg < TUNING.damageProbeLimit) best = topDmg;
        for (let i = 0; i < C.dmgProbeKeys.length; i++) {
            const v = ab.GetSpecialValueFor(C.dmgProbeKeys[i]);
            if (v > best && v < TUNING.damageProbeLimit) best = v;
        }
    }
    const lv = owner !== undefined && !owner.IsNull() ? Math.max(1, owner.GetLevel()) : 1;
    const heroLike = owner as (CDOTA_BaseNPC & { GetIntellect?: (skipItems: boolean) => number }) | undefined;
    const intel =
        heroLike !== undefined && !heroLike.IsNull() && typeof heroLike.GetIntellect === "function"
            ? heroLike.GetIntellect(false)
            : TUNING.creatureInt;
    const lvFloor = TUNING.baseDamage + lv * TUNING.damagePerLevel;
    const floor = lvFloor + intel * TUNING.damagePerInt;
    const flatBase = best > lvFloor ? best : lvFloor;
    const intExcess = floor > flatBase ? floor - flatBase : 0;
    if (owner === undefined || owner.IsNull()) {
        return flatBase + intExcess;
    }
    const wAb = ABILITY_ATTR_AMP_SHARE[abName] ?? 1.0;
    const sAttr = getEffectiveAttrSpellAmpFrac(owner);
    const flatMult = computeDampedSpellAmpMult(owner, abName, sAttr, wAb);
    if (intExcess <= 0) {
        return flatBase * flatMult;
    }
    const intMult = computeDampedSpellAmpMult(owner, abName, sAttr, Math.min(wAb, TUNING.intAmpShare));
    return flatBase * flatMult + intExcess * intMult;
}

/** Preserve natural charges while refreshing a missing intrinsic. */
export function refreshAbilityIntrinsicPreservingO02Charges(
    ent: CDOTA_BaseNPC,
    ab: CDOTABaseAbility | undefined,
    preserveO02Charges: boolean,
): void {
    if (ent === undefined || ent.IsNull() || ab === undefined || ab.IsNull() || ab.GetLevel() <= 0) {
        return;
    }
    const intr = ab.GetIntrinsicModifierName();
    if (intr !== undefined && intr !== "" && !ent.HasModifier(intr)) {
        const lv0 = Math.max(0, ab.GetLevel() - 1);
        const prevMaxCh = ab.GetMaxAbilityCharges(lv0);
        const prevCurCh = prevMaxCh > 0 ? ab.GetCurrentAbilityCharges() : -1;
        ab.RefreshIntrinsicModifier();
        if (preserveO02Charges && prevMaxCh > 0) {
            const newMaxCh = ab.GetMaxAbilityCharges(lv0);
            if (prevCurCh >= prevMaxCh && newMaxCh > prevCurCh) {
                ab.SetCurrentAbilityCharges(newMaxCh);
            }
        }
    }
}

/** Project an eligible spell without recursively triggering its mutation. */
export function dispatchSecondaryCast(
    ctx: SlotDriverCtx,
    ab: CDOTABaseAbility | undefined,
    api: OmgArbiterApi,
    opts: SecondaryCastDispatchOpts,
): boolean {
    const owner = ctx.owner;
    if (!isAliveNpc(owner) || ab === undefined || ab.IsNull() || ab.GetLevel() <= 0) {
        return false;
    }
    const rtApi = api as OmgArbiterRuntimeApi;
    rtApi.lastDispatchedStandHandle = 0;

    const cachedCompat = ab === ctx.runtimeAbility ? ctx.compatMask : 0;
    const mask = resolveEffectiveCompatMask(ab, cachedCompat);
    const beh = getSafeBehaviorBits(ab);
    const ox = opts.originX;
    const oy = opts.originY;
    const oz = opts.originZ;
    let aimTarget = opts.target !== undefined && isAliveNpc(opts.target) ? opts.target : undefined;
    let aimX = opts.cursorX ?? ox;
    let aimY = opts.cursorY ?? oy;
    let aimZ = opts.cursorZ ?? oz;
    let hasCursor = opts.hasCursor === true || opts.cursorX !== undefined;

    if (opts.autoAimIfNoTarget === true) {
        const team = owner.GetTeamNumber();
        const isAllyOnly = (mask & OtCompatTag.ACT_UNIT_ALLY) !== 0 && (mask & OtCompatTag.ACT_UNIT_ENEMY) === 0;
        const isSelfBuff =
            (mask & OtCompatTag.ACT_NOTGT_BUFF) !== 0 &&
            (mask & (OtCompatTag.ACT_UNIT_ENEMY | OtCompatTag.ACT_POINT_AOE | OtCompatTag.ACT_NOTGT_OFF)) === 0;

        if (isAllyOnly) {
            if (aimTarget === undefined || aimTarget.GetTeamNumber() !== team) {
                aimTarget = owner;
            }
            const ap = aimTarget.GetAbsOrigin();
            aimX = ap.x;
            aimY = ap.y;
            aimZ = ap.z;
            hasCursor = true;
        } else if (isSelfBuff) {
            aimTarget = undefined;
            const op = owner.GetAbsOrigin();
            aimX = op.x;
            aimY = op.y;
            aimZ = op.z;
            hasCursor = false;
        } else {
            if (aimTarget !== undefined && aimTarget.GetTeamNumber() === team) {
                aimTarget = undefined;
            }
            if (aimTarget === undefined && opts.useCastSnap === true && ctx.lastCast.targetEntIdx > 0) {
                const snapEnt = resolveEntNpc(ctx.lastCast.targetEntIdx);
                if (snapEnt !== undefined && snapEnt.GetTeamNumber() !== team) {
                    aimTarget = snapEnt;
                }
            }
            if (aimTarget !== undefined) {
                const tp = aimTarget.GetAbsOrigin();
                aimX = tp.x;
                aimY = tp.y;
                aimZ = tp.z;
                hasCursor = true;
            } else if (opts.useCastSnap === true && ctx.lastCast.hasCursor) {
                aimX = ctx.lastCast.cursorX;
                aimY = ctx.lastCast.cursorY;
                aimZ = ctx.lastCast.cursorZ;
                hasCursor = true;
                aimTarget = api.findEnemiesInRadius(team, aimX, aimY, 450, 1, true)[0];
            } else if (!hasCursor) {
                const near = api.findEnemiesInRadius(team, ox, oy, 1350, 1, true)[0];
                if (near !== undefined) {
                    aimTarget = near;
                    const tp = near.GetAbsOrigin();
                    aimX = tp.x;
                    aimY = tp.y;
                    aimZ = tp.z;
                    hasCursor = true;
                } else {
                    const fwd = owner.GetForwardVector();
                    aimX = ox + fwd.x * 420;
                    aimY = oy + fwd.y * 420;
                    aimZ = oz;
                    hasCursor = true;
                }
            }
        }
    } else if (aimTarget !== undefined && !hasCursor) {
        const tp = aimTarget.GetAbsOrigin();
        aimX = tp.x;
        aimY = tp.y;
        aimZ = tp.z;
        hasCursor = true;
    }

    if ((mask & OtCompatTag.MOBILITY_DASH) !== 0 || (mask & OT_COMPAT_ACT_ANY) === 0) return false;

    const needsUnitTarget =
        (beh & AbilityBehavior.UNIT_TARGET) !== 0 &&
        (beh & (AbilityBehavior.POINT | AbilityBehavior.NO_TARGET)) === 0;
    if (needsUnitTarget && aimTarget === undefined) {
        return false;
    }

    let castX = ox;
    let castY = oy;
    let castZ = oz;
    if (opts.autoAimIfNoTarget === true && aimTarget !== undefined) {
        const isPurePbaoe =
            (mask & OtCompatTag.ACT_NOTGT_OFF) !== 0 &&
            (mask & (OtCompatTag.ACT_UNIT_ENEMY | OtCompatTag.ACT_POINT_AOE | OtCompatTag.ACT_VECTOR)) === 0;
        if (isPurePbaoe && ab.GetAbilityName().indexOf("nevermore_shadowraze") < 0) {
            const dxT = aimX - ox;
            const dyT = aimY - oy;
            if (dxT * dxT + dyT * dyT > 280 * 280) {
                [castX, castY, castZ] = api.clampToActiveArena(owner, aimX, aimY);
            }
        }
    }

    // 3. Channelled secondary cast: Commander delegates to Autonomous Stand; non-Commander casts directly (or via Stand if C++ hero channel):
    const isChan = (mask & OtCompatTag.CHANNELLED) !== 0 || (beh & AbilityBehavior.CHANNELLED) !== 0;
    if (isChan) {
        const abName = ab.GetAbilityName();
        const isCommander = hasUnitFlag(ctx.ownerEntIdx, UnitFlag.IS_COMMANDER);
        const isUnitCustomSpell = string.sub(abName, 1, 5) === "ot_u_";
        if (isCommander || !isUnitCustomSpell) {
            const maxChanSec = opts.maxChannelSec ?? 4.8;
            const withPh = opts.withPhantom !== false;
            const vecX = opts.hasVecEnd === true ? opts.vecEndX : undefined;
            const vecY = opts.hasVecEnd === true ? opts.vecEndY : undefined;
            const sh = api.castViaAutonomousStand(
                owner,
                abName,
                Math.max(1, ab.GetLevel()),
                castX,
                castY,
                castZ,
                aimTarget,
                aimX,
                aimY,
                aimZ,
                opts.potencyPct,
                maxChanSec,
                withPh,
                vecX,
                vecY,
            );
            rtApi.lastDispatchedStandHandle = sh;
            if (sh > 0) return true;
            if (isCommander) return false;
        }
    }

    // 4. Standard projected / point-blank secondary cast directly from `owner` (Commander or `EB*` Boss):
    const preserve = opts.preserveManaAndCd === true;
    let savedRemCd = -1;
    let savedMana = -1;
    if (preserve) {
        const lv0 = Math.max(0, ab.GetLevel() - 1);
        savedRemCd = ab.GetMaxAbilityCharges(lv0) > 0 ? -1 : ab.GetCooldownTimeRemaining();
        savedMana = owner.GetMana();
    }

    const sc = C.projScratch;
    sc.caster = owner;
    sc.ability = ab;
    sc.originX = castX;
    sc.originY = castY;
    sc.originZ = castZ;
    sc.target = aimTarget;
    sc.cursorX = aimX;
    sc.cursorY = aimY;
    sc.cursorZ = aimZ;
    sc.hasCursor = hasCursor;
    sc.vecEndX = opts.vecEndX;
    sc.vecEndY = opts.vecEndY;
    sc.hasVecEnd = opts.hasVecEnd;
    sc.potencyPct = opts.potencyPct;
    sc.ccDurScalePct = opts.ccDurScalePct;
    sc.preserveCasterAngles = opts.preserveCasterAngles;
    sc.pointBlankImpact = opts.pointBlank;

    const ok = opts.pointBlank === true ? api.executePointBlankImpactCast(sc) : api.executeProjectedCast(sc);
    sc.caster = undefined as unknown as CDOTA_BaseNPC_Hero;
    sc.ability = undefined as unknown as CDOTABaseAbility;
    sc.target = undefined;

    if (ok && opts.withPhantom === true) {
        const oFwd = owner.GetForwardVector();
        const [dirX, dirY] = norm2D(aimX - castX, aimY - castY, oFwd.x, oFwd.y);
        const phDur = opts.phantomDurSec ?? 0.48;
        const phRate = opts.phantomRate ?? 1.35;
        api.spawnVisualPhantomAt(owner, castX, castY, castZ, dirX, dirY, phDur, ab, phRate, opts.phantomScale);
    }

    if (preserve) {
        if (!owner.IsNull() && owner.IsAlive() && savedMana >= 0 && owner.GetMana() + 1 < savedMana) {
            owner.SetMana(savedMana);
        }
        if (!ab.IsNull() && savedRemCd >= 0) {
            const afterCd = ab.GetCooldownTimeRemaining();
            if (savedRemCd <= 0) {
                if (afterCd > 0) ab.EndCooldown();
            } else if (Math.abs(afterCd - savedRemCd) > 0.1) {
                ab.EndCooldown();
                ab.StartCooldown(savedRemCd);
            }
        }
    }
    return ok;
}
