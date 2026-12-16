/**
 * Cycle-free shared server types & handler registry (`MUTATOR_HANDLERS[1..28]`) for `outworld_tavern`'s
 * Server-only module (`0` imports from `addon_game_mode_client.ts`).
 */

import type { OmgMutatorIndex } from "../shared/omg_mutation_shared";
import type { modifier_ot_mutator_slot_driver } from "../modifiers/ot_omg_modifiers";
import type { OtMutatorStatusBase } from "../modifiers/ot_mutator_status_modifiers";

export type SlotDriverMode = "ACTIVE" | "ATTACK_ORB" | "TOGGLE" | "PASSIVE";

export interface CastSnapshot {
    targetEntIdx: number;
    wasPointCast?: boolean;
    cursorX: number;
    cursorY: number;
    cursorZ: number;
    hasCursor: boolean;
    vecEndX: number;
    vecEndY: number;
    hasVecEnd: boolean;
    casterX: number;
    casterY: number;
    casterZ: number;
    fwdX: number;
    fwdY: number;
    castTime: number;
}

export interface SlotDriverCtx {
    mod: modifier_ot_mutator_slot_driver;
    owner: CDOTA_BaseNPC_Hero;
    ownerEntIdx: number;
    slotId: OmgSlotId;
    variantId: string;
    baseAbilityName: string;
    runtimeAbility: CDOTABaseAbility;
    abilityEntIdx: number;
    mutatorIdx: OmgMutatorIndex;
    compatMask: number;
    driverMode: SlotDriverMode;
    lastCast: CastSnapshot;
    /** One visible, independently removable counter for this slot. */
    slotStatus?: OtMutatorStatusBase;
    slotStatusTexture?: string;

    /** Pre-allocated scalar scratch slots (`0` Lua hash table churn across all 28 drivers). */
    f0: number;
    f1: number;
    f2: number;
    f3: number;
    f4: number;
    f5: number;
    f6: number;
    f7: number;
    f8: number;
    f9: number;
    i0: number;
    i1: number;
    i2: number;
    i3: number;
    i4: number;
    i5: number;
    i6: number;
    i7: number;
    b0: boolean;
    b1: boolean;
    b2: boolean;
    b3: boolean;
    jobs?: unknown[];


}

export interface ProjectedCastOpts {
    caster: CDOTA_BaseNPC_Hero;
    ability: CDOTABaseAbility;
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
    preserveCasterAngles?: boolean;
    pointBlankImpact?: boolean;
}

export interface OmgDamageHookParams {
    attacker: CDOTA_BaseNPC;
    victim: CDOTA_BaseNPC;
    victimEntIdx: number;
    inflictor: CDOTABaseAbility | undefined;
    damage: number;
    damageType: DamageTypes;
    damageFlags: DamageFlag;
    isBossOrHero: boolean;
    isFromMutatedAbility: boolean;
}

export interface OmgArbiterApi {
    now(): number;
    /** Notify a single other slot on this owner. Partners never dispatch synthetic casts. */
    signalPartner(ctx: SlotDriverCtx, to: OmgMutatorIndex, target?: CDOTA_BaseNPC): boolean;
    isInLiveOrDummyCombat(unit: CDOTA_BaseNPC | undefined): boolean;
    isPrepDummyPractice(unit: CDOTA_BaseNPC | undefined): boolean;
    startThink(ctx: SlotDriverCtx, intervalSec: number): void;
    doesAbilityMatchDriver(ctx: SlotDriverCtx, cand: CDOTABaseAbility | undefined): boolean;

    canRunSyntheticCast(): boolean;
    enqueueDeferredCast(delaySec: number, fn: () => void): void;
    executeProjectedCast(opts: ProjectedCastOpts): boolean;
    executePointBlankImpactCast(opts: ProjectedCastOpts): boolean;
    spawnVisualPhantomAt(
        owner: CDOTA_BaseNPC_Hero,
        x: number,
        y: number,
        z: number,
        fwdX: number,
        fwdY: number,
        durationSec: number,
        castAb?: CDOTABaseAbility,
        playbackRate?: number,
        scale?: number,
        pinned?: boolean,
        skipSpawnGesture?: boolean,
    ): number;

    castViaAutonomousStand(
        owner: CDOTA_BaseNPC_Hero,
        abilityName: string,
        level: number,
        originX: number,
        originY: number,
        originZ: number,
        target: CDOTA_BaseNPC | undefined,
        cursorX: number,
        cursorY: number,
        cursorZ: number,
        potencyPct: number,
        maxChannelSec?: number,
        withPhantomVisual?: boolean,
        vecEndX?: number,
        vecEndY?: number,
    ): number;

    tryPerformBudgetedAttack(
        attacker: CDOTA_BaseNPC,
        victim: CDOTA_BaseNPC,
        dmgPct: number,
        trueStrike: boolean,
        forceCritPct?: number,
        useCastOrb?: boolean,
    ): boolean;

    applyBypassSpellDamage(
        attacker: CDOTA_BaseNPC,
        victim: CDOTA_BaseNPC,
        ability: CDOTABaseAbility | undefined,
        damage: number,
        damageType: DamageTypes,
        extraFlags?: DamageFlag,
    ): number;

    findEnemiesInRadius(
        team: DotaTeam,
        x: number,
        y: number,
        radius: number,
        maxCount?: number,
        prioritizeBoss?: boolean,
        accept?: (this: void, unit: CDOTA_BaseNPC, point: Vector) => boolean,
    ): CDOTA_BaseNPC[];
    findBossAllies(owner: CDOTA_BaseNPC_Hero, maxCount?: number): CDOTA_BaseNPC[];
    clampToActiveArena(unit: CDOTA_BaseNPC, x: number, y: number): LuaMultiReturn<[number, number, number]>;

    grantOrAddAstralShield(
        owner: CDOTA_BaseNPC_Hero,
        ctx: SlotDriverCtx,
        addAmount: number,
        capAmount: number,
        durationSec: number,
    ): void;
    syncMutatorBuff(
        unit: CDOTA_BaseNPC,
        ctx: SlotDriverCtx,
        modName: string,
        stacks: number,
        v1: number,
        v2?: number,
        durationSec?: number,
        customTex?: string,
    ): void;
    clearMutatorBuff(unit: CDOTA_BaseNPC, modName: string, slot?: SlotDriverCtx): void;
    applyMutatorDebuff(
        caster: CDOTA_BaseNPC,
        ability: CDOTABaseAbility | undefined,
        victim: CDOTA_BaseNPC,
        modName: string,
        stacks: number,
        v1: number,
        v2: number,
        durationSec: number,
        customTex?: string,
    ): void;
    playThrottledVfx(
        vfxPath: string,
        attachEnt: CDOTA_BaseNPC | undefined,
        x: number,
        y: number,
        z: number,
        soundName?: string,
        throttleSec?: number,
    ): void;
}

export interface OmgMutatorHandler {
    onEquip?(ctx: SlotDriverCtx, api: OmgArbiterApi): void;
    onUnequip?(ctx: SlotDriverCtx, api: OmgArbiterApi): void;
    onResetPrep?(ctx: SlotDriverCtx, api: OmgArbiterApi): void;
    onQuiesce?(ctx: SlotDriverCtx, api: OmgArbiterApi): void;
    onOwnerDied?(ctx: SlotDriverCtx, api: OmgArbiterApi): void;
    onCombatWake?(ctx: SlotDriverCtx, api: OmgArbiterApi): void;
    onAstralShieldBroken?(ctx: SlotDriverCtx, api: OmgArbiterApi): void;
    onThink?(ctx: SlotDriverCtx, now: number, dt: number, api: OmgArbiterApi): number;
    onPreOrder?(
        ctx: SlotDriverCtx,
        orderType: UnitOrder,
        target: CDOTA_BaseNPC | undefined,
        posX: number,
        posY: number,
        posZ: number,
        orderAb: CDOTABaseAbility | undefined,
        api: OmgArbiterApi,
    ): boolean | void;
    onAbilityPhaseStart?(ctx: SlotDriverCtx, castAb: CDOTABaseAbility, api: OmgArbiterApi): void;
    onPartner?(ctx: SlotDriverCtx, sourceIndex: OmgMutatorIndex, api: OmgArbiterApi, target?: CDOTA_BaseNPC): boolean | void;
    onRealCast?(
        ctx: SlotDriverCtx,
        castAb: CDOTABaseAbility,
        caster: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC | undefined,
        api: OmgArbiterApi,
    ): void;
    onOtherSpellDamage?(ctx: SlotDriverCtx, p: OmgDamageHookParams, api: OmgArbiterApi): void;
    onAbilityFullyCast?(
        ctx: SlotDriverCtx,
        castAb: CDOTABaseAbility,
        isOwnMutated: boolean,
        api: OmgArbiterApi,
    ): void;
    onAttackLanded?(
        ctx: SlotDriverCtx,
        target: CDOTA_BaseNPC,
        attackDamage: number,
        isOrbHit: boolean,
        api: OmgArbiterApi,
    ): void;
    onOwnerDamagedOrEvaded?(
        ctx: SlotDriverCtx,
        attacker: CDOTA_BaseNPC | undefined,
        dmgTaken: number,
        wasEvaded: boolean,
        api: OmgArbiterApi,
    ): void;
    onEnemySpellCastNearby?(
        ctx: SlotDriverCtx,
        enemyCaster: CDOTA_BaseNPC,
        enemyAb: CDOTABaseAbility,
        dist: number,
        api: OmgArbiterApi,
    ): void;
    onMutatedDamageDealt?(ctx: SlotDriverCtx, p: OmgDamageHookParams, api: OmgArbiterApi): void;
    onEnemyKilled?(
        ctx: SlotDriverCtx,
        victim: CDOTA_BaseNPC,
        inflictor: CDOTABaseAbility | undefined,
        api: OmgArbiterApi,
        killer?: CDOTA_BaseNPC,
    ): void;
    onModifierGained?(
        ctx: SlotDriverCtx,
        victim: CDOTA_BaseNPC,
        modName: string,
        duration: number,
        api: OmgArbiterApi,
        ability?: CDOTABaseAbility,
    ): number | void;
}

export const MUTATOR_HANDLERS: Record<number, OmgMutatorHandler | undefined> = {};

export function registerMutatorHandler(idx: OmgMutatorIndex, handler: OmgMutatorHandler): void {
    MUTATOR_HANDLERS[idx] = handler;
}
