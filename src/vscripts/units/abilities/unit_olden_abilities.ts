import { UNIT_COMBAT } from "../../shared/client_modifier_tuning_generated";
import { BaseAbility, BaseModifier, registerAbilityClass, registerModifier } from "../../lib/dota_ts_adapter";
import {
    UnitFlag,
    hasEntFlag,
    uEntIdx,
} from "../../core/unit_state_soa";
import type { UnitEventHub as UnitEventHubType } from "../combat_event_hub";
import { setPfxControlEntHitloc } from "../../modifiers/particle_bindings";
import {
    EMPTY_MODIFIER_STATE,
    MAX_COMBINED_ADDITIVE_DR_PCT,
    UNIT_DR_BIT_OBSIDIAN_DISDAIN,
    UnitHiddenPassiveModifier,
    computeDagAdditiveDrPct,
    dist2D,
    findUnitAllies,
    findUnitEnemies,
    isPeaceOrStandbyUnit,
    resolveModAbName,
    setUnitDrBuffBit,
    sv,
    svMod,
} from "./unit_mod_common";

/**
 * 4 Signature Olden Era Enemy Unit (`ot_u_*`) Spatial Puzzles
 * (`units/abilities/unit_olden_abilities.ts`).
 *
 *   1. `ot_u_06_chrono_time_loop` — Worldwatcher Time Loop (2.5s circular rewind traps)
 *   2. `ot_u_10_abyssal_swap` — Bloated Arbitrator Switch Places (ally rescue / diver swap)
 *   3. `ot_u_02_fae_silence_bubble` — Faerie Dragon Bubble of Silence (blink + 260u ring + 2s cap -> 5s immunity)
 *   4. `ot_u_07_obsidian_disdain_shell` — Obsidian Dragon Disdain (distance-tiered -18% / -42% / -68% DR)
 *
 * Zero top-level server imports (`100%` Client Modifier VM parity via `unit_shared_modifiers.ts`).
 */

const MOD_FILE = "units/abilities/unit_olden_abilities.lua";
const HIST_SLOTS = 5;
const MAX_CHRONO_RUNES = 16;

function srvRequire<T>(modName: string): T {
    return require(modName) as T;
}

const UnitEventHub = (
    typeof IsServer === "function" && IsServer()
        ? srvRequire<{ UnitEventHub: typeof UnitEventHubType }>("units.combat_event_hub").UnitEventHub
        : undefined
) as typeof UnitEventHubType;

interface PosHistRing {
    readonly xs: number[];
    readonly ys: number[];
    readonly ts: number[];
    head: number;
    count: number;
    lastSampleAt: number;
}

interface ChronoRuneSlot {
    active: boolean;
    ownerIdx: number;
    caster?: CDOTA_BaseNPC;
    ability?: CDOTABaseAbility;
    team: DotaTeam;
    x: number;
    y: number;
    z: number;
    radius: number;
    lookbackSec: number;
    icdSec: number;
    damage: number;
    rootDur: number;
    expiresAt: number;
    refreshPfxAt: number;
    ringPfx?: ParticleID;
}

interface GlobalRuntimeBridge {
    __otCombatActive?: boolean;
}

const S = {
    posHist: {} as Record<number, PosHistRing | undefined>,
    chronoIcd: {} as Record<number, number | undefined>,
    chronoRunes: [] as ChronoRuneSlot[],
    chronoRunesInit: false,
    faeSilAccum: {} as Record<number, number | undefined>,
    faeSilLastAt: {} as Record<number, number | undefined>,
    disdainVfxLastAt: {} as Record<number, number | undefined>,
    swapA: undefined as CDOTA_BaseNPC | undefined,
    swapB: undefined as CDOTA_BaseNPC | undefined,
    swapFallback: false,
    wasCombatActive: false,
    rootStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    silStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    disdainFuncs: undefined as ModifierFunction[] | undefined,
    faeEmitterFuncs: undefined as ModifierFunction[] | undefined,
};

function getGlobalBridge(): GlobalRuntimeBridge {
    return globalThis as unknown as GlobalRuntimeBridge;
}

function enemySpellLevelScale(caster: CDOTA_BaseNPC): number {
    if (caster.IsRealHero()) {
        return 1.0;
    }
    const lv = caster.GetLevel();
    return lv > 1 ? 1.0 + 0.08 * (lv - 1) : 1.0;
}

function destroyPfxSafe(pfx: ParticleID | undefined, immediate = false): undefined {
    if (pfx !== undefined) {
        ParticleManager.DestroyParticle(pfx, immediate);
        ParticleManager.ReleaseParticleIndex(pfx);
    }
    return undefined;
}

function ensureChronoRunePool(): void {
    if (S.chronoRunesInit) {
        return;
    }
    S.chronoRunesInit = true;
    for (let i = 0; i < MAX_CHRONO_RUNES; i++) {
        S.chronoRunes.push({
            active: false,
            ownerIdx: -1,
            team: DotaTeam.BADGUYS,
            x: 0,
            y: 0,
            z: 128,
            radius: 220,
            lookbackSec: 2.5,
            icdSec: 8.0,
            damage: 0,
            rootDur: 0.75,
            expiresAt: 0,
            refreshPfxAt: 0,
            ringPfx: undefined,
        });
    }
}

function clearChronoRuneSlot(slot: ChronoRuneSlot): void {
    slot.active = false;
    slot.ownerIdx = -1;
    slot.caster = undefined;
    slot.ability = undefined;
    slot.expiresAt = 0;
    slot.ringPfx = destroyPfxSafe(slot.ringPfx, true);
}

function clearOwnerChronoRunes(ownerIdx: number): void {
    if (!S.chronoRunesInit || ownerIdx < 0) {
        return;
    }
    for (let i = 0; i < MAX_CHRONO_RUNES; i++) {
        const slot = S.chronoRunes[i];
        if (slot.active && slot.ownerIdx === ownerIdx) {
            clearChronoRuneSlot(slot);
        }
    }
}

function sweepOldenCombatStateIfPeace(): void {
    if (!IsServer()) {
        return;
    }
    const active = getGlobalBridge().__otCombatActive === true;
    if (active) {
        S.wasCombatActive = true;
        return;
    }
    if (!S.wasCombatActive) {
        return;
    }
    S.wasCombatActive = false;
    S.posHist = {};
    S.chronoIcd = {};
    S.faeSilAccum = {};
    S.faeSilLastAt = {};
    S.disdainVfxLastAt = {};
    if (S.chronoRunesInit) {
        for (let i = 0; i < MAX_CHRONO_RUNES; i++) {
            if (S.chronoRunes[i].active) {
                clearChronoRuneSlot(S.chronoRunes[i]);
            }
        }
    }
}

// ============================================================================
// 1. Worldwatcher Time Loop (`ot_u_06_chrono_time_loop`)
// ============================================================================

function recordEnemyPosSample(u: CDOTA_BaseNPC, now: number): void {
    const idx = uEntIdx(u);
    if (idx < 0) {
        return;
    }
    let rec = S.posHist[idx];
    if (rec === undefined) {
        rec = { xs: [0, 0, 0, 0, 0], ys: [0, 0, 0, 0, 0], ts: [0, 0, 0, 0, 0], head: 0, count: 0, lastSampleAt: -10 };
        S.posHist[idx] = rec;
    }
    if (now - rec.lastSampleAt < 0.48) {
        return;
    }
    const pos = u.GetAbsOrigin();
    rec.xs[rec.head] = pos.x;
    rec.ys[rec.head] = pos.y;
    rec.ts[rec.head] = now;
    rec.head = (rec.head + 1) % HIST_SLOTS;
    if (rec.count < HIST_SLOTS) {
        rec.count += 1;
    }
    rec.lastSampleAt = now;
}

function resolveRewindCoords(uIdx: number, now: number, lookbackSec: number): [boolean, number, number] {
    const rec = S.posHist[uIdx];
    if (rec === undefined || rec.count < 2) {
        return [false, 0, 0];
    }
    const targetT = now - lookbackSec;
    let bestSlot = -1;
    let bestErr = 9999;
    for (let i = 0; i < rec.count; i++) {
        const dt = now - rec.ts[i];
        if (dt < 0.5 || dt > 4.0) {
            continue;
        }
        const err = math.abs(rec.ts[i] - targetT);
        if (err < bestErr) {
            bestErr = err;
            bestSlot = i;
        }
    }
    if (bestSlot < 0) {
        return [false, 0, 0];
    }
    return [true, rec.xs[bestSlot], rec.ys[bestSlot]];
}

function showChronoRune(slot: ChronoRuneSlot, pos: Vector, now: number): void {
    destroyPfxSafe(slot.ringPfx, true);
    const fx = ParticleManager.CreateParticle(
        "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_chronosphere_no_sphere_v2.vpcf",
        ParticleAttachment.WORLDORIGIN,
        undefined,
    );
    ParticleManager.SetParticleControl(fx, 0, pos);
    ParticleManager.SetParticleControl(fx, 1, Vector(slot.radius, slot.radius, slot.radius));
    slot.ringPfx = fx;
    // Longer-lived traps need a fresh ground effect before the Arcana's ten-second cutoff.
    slot.refreshPfxAt = now + 8;
}

function plantChronoRune(
    caster: CDOTA_BaseNPC,
    ability: CDOTABaseAbility,
    pos: Vector,
    radius: number,
    dur: number,
    lookbackSec: number,
    icdSec: number,
    damage: number,
    rootDur: number,
): void {
    ensureChronoRunePool();
    const now = GameRules.GetGameTime();
    let chosen: ChronoRuneSlot | undefined;
    let oldestExp = 1e18;
    for (let i = 0; i < MAX_CHRONO_RUNES; i++) {
        const sl = S.chronoRunes[i];
        if (!sl.active || sl.expiresAt <= now) {
            if (sl.active) {
                clearChronoRuneSlot(sl);
            }
            chosen = sl;
            break;
        }
        if (sl.expiresAt < oldestExp) {
            oldestExp = sl.expiresAt;
            chosen = sl;
        }
    }
    if (chosen === undefined) {
        return;
    }
    if (chosen.active) {
        clearChronoRuneSlot(chosen);
    }
    const safePos = UnitEventHub.resolveAirSafeGroundPos(pos, caster, caster.GetAbsOrigin());
    chosen.active = true;
    chosen.ownerIdx = uEntIdx(caster);
    chosen.caster = caster;
    chosen.ability = ability;
    chosen.team = caster.GetTeamNumber();
    chosen.x = safePos.x;
    chosen.y = safePos.y;
    chosen.z = safePos.z;
    chosen.radius = radius;
    chosen.lookbackSec = lookbackSec;
    chosen.icdSec = icdSec;
    chosen.damage = damage;
    chosen.rootDur = rootDur;
    chosen.expiresAt = now + dur;
    showChronoRune(chosen, safePos, now);
    UnitEventHub.registerGroundZone("chrono_time_loop", chosen.team, safePos.x, safePos.y, radius, dur);
    UnitEventHub.playTintedFX(
        "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_time_dialate_v2.vpcf",
        ParticleAttachment.WORLDORIGIN,
        undefined,
        safePos,
        [95, 220, 255],
        radius,
    );
}

function stepChronoRuneSlot(slot: ChronoRuneSlot, now: number): void {
    const caster = slot.caster;
    if (
        !slot.active ||
        now >= slot.expiresAt ||
        caster === undefined ||
        caster.IsNull() ||
        !caster.IsAlive() ||
        !UnitEventHub.isUnitInActiveCombat(caster)
    ) {
        clearChronoRuneSlot(slot);
        return;
    }
    const center = Vector(slot.x, slot.y, slot.z);
    if (now >= slot.refreshPfxAt) showChronoRune(slot, center, now);
    const enemies = findUnitEnemies(caster, center, slot.radius);
    for (let i = 0; i < enemies.length; i++) {
        const v = enemies[i];
        if (
            v === undefined ||
            v.IsNull() ||
            !v.IsAlive() ||
            v.IsInvulnerable() ||
            v.IsMagicImmune() ||
            !UnitEventHub.isValidCombatTarget(v) ||
            hasEntFlag(v, UnitFlag.COSMETIC_PROP | UnitFlag.OMG_PROXY)
        ) {
            continue;
        }
        const vIdx = uEntIdx(v);
        if (vIdx < 0 || now < (S.chronoIcd[vIdx] ?? 0)) {
            continue;
        }
        const [hasHist, oldX, oldY] = resolveRewindCoords(vIdx, now, slot.lookbackSec);
        if (!hasHist) {
            continue;
        }
        const curPos = v.GetAbsOrigin();
        const rawDest = Vector(oldX, oldY, curPos.z);
        const safeDest = UnitEventHub.resolveAirSafeGroundPos(rawDest, v, curPos);
        S.chronoIcd[vIdx] = now + slot.icdSec;

        v.InterruptMotionControllers(true);
        v.Stop();

        UnitEventHub.playTintedFX(
            "particles/units/heroes/hero_disruptor/disruptor_glimpse_targetstart.vpcf",
            ParticleAttachment.WORLDORIGIN,
            undefined,
            curPos,
            [95, 220, 255],
            140,
        );
        const travelPfx = ParticleManager.CreateParticle(
            "particles/units/heroes/hero_disruptor/disruptor_glimpse_travel.vpcf",
            ParticleAttachment.WORLDORIGIN,
            undefined,
        );
        ParticleManager.SetParticleControl(travelPfx, 0, curPos);
        ParticleManager.SetParticleControl(travelPfx, 1, safeDest);
        ParticleManager.SetParticleControl(travelPfx, 2, Vector(0.25, 0, 0));
        ParticleManager.ReleaseParticleIndex(travelPfx);

        FindClearSpaceForUnit(v, safeDest, true);
        UnitEventHub.playTintedFX(
            "particles/units/heroes/hero_disruptor/disruptor_glimpse_targetend.vpcf",
            ParticleAttachment.WORLDORIGIN,
            undefined,
            safeDest,
            [95, 220, 255],
            160,
        );
        if (slot.ability !== undefined && !slot.ability.IsNull()) {
            UnitEventHub.dealSafeDamage(caster, v, slot.ability, slot.damage, DamageTypes.MAGICAL);
            if (!v.IsNull() && v.IsAlive()) {
                v.AddNewModifier(caster, slot.ability, "mod_ot_u_chrono_rewind_root", { duration: slot.rootDur });
            }
        }
        clearChronoRuneSlot(slot);
        return;
    }
}

@registerModifier(MOD_FILE, "modifier_ot_olden_chrono_sampler")
export class modifier_ot_olden_chrono_sampler extends UnitHiddenPassiveModifier {
    private nextSampleAt = 0;

    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.nextSampleAt = 0;
        this.StartIntervalThink(0.1);
    }

    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        sweepOldenCombatStateIfPeace();
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull() || !parent.IsAlive() || !UnitEventHub.isUnitInActiveCombat(parent)) {
            return;
        }
        const now = GameRules.GetGameTime();
        if (now >= this.nextSampleAt) {
            this.nextSampleAt = now + 0.5;
            const enemies = findUnitEnemies(parent, parent.GetAbsOrigin(), 2400);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e !== undefined && !e.IsNull() && e.IsAlive()) {
                    recordEnemyPosSample(e, now);
                }
            }
        }
        if (S.chronoRunesInit) {
            const pIdx = uEntIdx(parent);
            for (let i = 0; i < MAX_CHRONO_RUNES; i++) {
                const sl = S.chronoRunes[i];
                if (sl.active && sl.ownerIdx === pIdx) {
                    stepChronoRuneSlot(sl, now);
                }
            }
        }
    }

    OnDestroy(): void {
        if (IsServer()) {
            clearOwnerChronoRunes(uEntIdx(this.GetParent()));
        }
        super.OnDestroy();
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_chrono_rewind_root")
export class mod_ot_u_chrono_rewind_root extends BaseModifier {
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
        return "disruptor_glimpse";
    }
    GetEffectName(): string {
        return "particles/items3_fx/gleipnir_root.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (S.rootStates ??= { [ModifierState.ROOTED]: true });
    }
}

export class ot_u_06_chrono_time_loop extends BaseAbility {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_olden_chrono_sampler";
    }

    GetAOERadius(): number {
        return sv(this, "radius", 220);
    }

    OnSpellStart(): void {
        if (!IsServer()) {
            return;
        }
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull() || !UnitEventHub.isUnitInActiveCombat(caster)) {
            return;
        }
        const cpos = caster.GetAbsOrigin();
        const cursor = this.GetCursorPosition();
        const rad = sv(this, "radius", 220);
        const dur = sv(this, "rune_dur", 7.0);
        const lookback = sv(this, "lookback_sec", 2.5);
        const icd = sv(this, "icd", 8.0);
        const dmg = sv(this, "damage") * enemySpellLevelScale(caster);
        const rootDur = sv(this, "root_dur", 0.75);

        const dx = cursor.x - cpos.x;
        const dy = cursor.y - cpos.y;
        const rawLen = math.sqrt(dx * dx + dy * dy);
        const fwd = caster.GetForwardVector();
        const perpX = rawLen >= 1.0 ? -dy / rawLen : -fwd.y;
        const perpY = rawLen >= 1.0 ? dx / rawLen : fwd.x;
        const pt1 = Vector(cursor.x + perpX * 145, cursor.y + perpY * 145, cursor.z);
        const pt2 = Vector(cursor.x - perpX * 145, cursor.y - perpY * 145, cursor.z);

        plantChronoRune(caster, this, pt1, rad, dur, lookback, icd, dmg, rootDur);
        plantChronoRune(caster, this, pt2, rad, dur, lookback, icd, dmg, rootDur);
    }
}

// ============================================================================
// 2. Schism Bloated Arbitrator Switch Places (`ot_u_10_abyssal_swap`)
// ============================================================================

function tryFindAbyssalSwapPair(
    caster: CDOTA_BaseNPC,
    radius: number,
    lowHpRatio: number,
    minSwapDist: number,
): boolean {
    S.swapA = undefined;
    S.swapB = undefined;
    S.swapFallback = false;
    const cpos = caster.GetAbsOrigin();
    const allies = findUnitAllies(caster, cpos, radius);
    let rescueAlly: CDOTA_BaseNPC | undefined;
    let bestRescueScore = -1;

    for (let i = 0; i < allies.length; i++) {
        const a = allies[i];
        if (
            a === undefined ||
            a.IsNull() ||
            !a.IsAlive() ||
            a === caster ||
            a.IsBuilding() ||
            a.HasModifier("modifier_ot_edict_shatter_prop") ||
            a.HasModifier("mod_ot_u_abyssal_swap_tether")
        ) {
            continue;
        }
        const hpPct = a.GetHealth() / math.max(1, a.GetMaxHealth());
        if (hpPct < lowHpRatio) {
            const leaderBonus = hasEntFlag(a, UnitFlag.IS_ENEMY_LEADER) || a.IsAncient() ? 2.0 : a.GetMaxHealth() >= UNIT_COMBAT.swapLeaderHp ? 1.0 : 0.2;
            const score = leaderBonus + (1.0 - hpPct);
            if (score > bestRescueScore) {
                bestRescueScore = score;
                rescueAlly = a;
            }
        }
    }

    if (rescueAlly !== undefined) {
        const rPos = rescueAlly.GetAbsOrigin();
        const nearBruisers = findUnitAllies(caster, rPos, 1150);
        let bestBruiser: CDOTA_BaseNPC | undefined;
        let bestBruiserScore = -1;
        for (let i = 0; i < nearBruisers.length; i++) {
            const b = nearBruisers[i];
            if (
                b === undefined ||
                b.IsNull() ||
                !b.IsAlive() ||
                b === rescueAlly ||
                b === caster ||
                b.IsBuilding() ||
                b.HasModifier("modifier_ot_edict_shatter_prop") ||
                b.HasModifier("mod_ot_u_abyssal_swap_tether")
            ) {
                continue;
            }
            const hpPct = b.GetHealth() / math.max(1, b.GetMaxHealth());
            const d = dist2D(rPos, b.GetAbsOrigin());
            if (hpPct >= 0.55 && d > minSwapDist) {
                const meleeBonus = b.IsRangedAttacker() ? 0.0 : 1.0;
                const sc = meleeBonus + hpPct;
                if (sc > bestBruiserScore) {
                    bestBruiserScore = sc;
                    bestBruiser = b;
                }
            }
        }
        if (bestBruiser !== undefined) {
            S.swapA = rescueAlly;
            S.swapB = bestBruiser;
            S.swapFallback = false;
            return true;
        }
    }

    // Fallback: swap with an isolated player summon or escape a melee diver (> 300u swap + Pure pulse)
    const enemies = findUnitEnemies(caster, cpos, radius);
    let hasMeleeDiver = false;
    let isolatedSummon: CDOTA_BaseNPC | undefined;
    let farEnemy: CDOTA_BaseNPC | undefined;
    let farEnemyDist = 300;
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (
            e === undefined ||
            e.IsNull() ||
            !e.IsAlive() ||
            e.IsMagicImmune() ||
            e.IsInvulnerable() ||
            hasEntFlag(e, UnitFlag.COSMETIC_PROP | UnitFlag.OMG_PROXY)
        ) {
            continue;
        }
        const d = dist2D(cpos, e.GetAbsOrigin());
        if (d <= 325) {
            hasMeleeDiver = true;
        }
        if (!e.IsRealHero() && !hasEntFlag(e, UnitFlag.IS_COMMANDER) && d > 300 && isolatedSummon === undefined) {
            isolatedSummon = e;
        }
        if (d > farEnemyDist) {
            farEnemyDist = d;
            farEnemy = e;
        }
    }
    if (isolatedSummon !== undefined) {
        S.swapA = caster;
        S.swapB = isolatedSummon;
        S.swapFallback = true;
        return true;
    }
    if (hasMeleeDiver) {
        for (let i = 0; i < allies.length; i++) {
            const a = allies[i];
            if (
                a !== undefined &&
                !a.IsNull() &&
                a.IsAlive() &&
                a !== caster &&
                !a.IsBuilding() &&
                !a.HasModifier("modifier_ot_edict_shatter_prop") &&
                dist2D(cpos, a.GetAbsOrigin()) > 300
            ) {
                S.swapA = caster;
                S.swapB = a;
                S.swapFallback = true;
                return true;
            }
        }
        if (farEnemy !== undefined) {
            S.swapA = caster;
            S.swapB = farEnemy;
            S.swapFallback = true;
            return true;
        }
    }
    return false;
}

function executeAbyssalSwap(
    caster: CDOTA_BaseNPC,
    unitA: CDOTA_BaseNPC,
    unitB: CDOTA_BaseNPC,
    ab: CDOTABaseAbility | undefined,
    isFallback: boolean,
    shieldPct: number,
    pulseDmg: number,
    pulseRadius: number,
): void {
    if (
        caster.IsNull() ||
        !UnitEventHub.isUnitInActiveCombat(caster) ||
        unitA.IsNull() ||
        !unitA.IsAlive() ||
        unitB.IsNull() ||
        !unitB.IsAlive() ||
        unitA.IsInvulnerable() ||
        unitB.IsInvulnerable()
    ) {
        return;
    }
    const posA = unitA.GetAbsOrigin();
    const posB = unitB.GetAbsOrigin();
    unitA.InterruptMotionControllers(true);
    unitB.InterruptMotionControllers(true);
    const destA = UnitEventHub.displaceUnitAirSafe(unitA, posB, posA);
    const destB = UnitEventHub.displaceUnitAirSafe(unitB, posA, posB);

    const swapPfx = ParticleManager.CreateParticle(
        "particles/econ/items/vengeful/vengeful_arcana/vengeful_arcana_nether_swap_v2.vpcf",
        ParticleAttachment.WORLDORIGIN,
        undefined,
    );
    ParticleManager.SetParticleControl(swapPfx, 0, destA);
    ParticleManager.SetParticleControl(swapPfx, 1, destB);
    ParticleManager.ReleaseParticleIndex(swapPfx);
    UnitEventHub.playTintedFX(
        "particles/econ/items/vengeful/vengeful_arcana/vengeful_arcana_nether_swap_target_v2.vpcf",
        ParticleAttachment.ABSORIGIN_FOLLOW,
        unitA,
        destA,
        [210, 115, 255],
    );
    UnitEventHub.playTintedFX(
        "particles/econ/items/vengeful/vengeful_arcana/vengeful_arcana_nether_swap_target_v2.vpcf",
        ParticleAttachment.ABSORIGIN_FOLLOW,
        unitB,
        destB,
        [210, 115, 255],
    );

    if (!isFallback) {
        const sh = math.max(UNIT_COMBAT.swapMinimumShield, unitA.GetMaxHealth() * shieldPct * 0.01);
        UnitEventHub.addShield(unitA, sh, ab);
    } else if (ab !== undefined && !ab.IsNull() && pulseDmg > 0) {
        const hitsA = findUnitEnemies(caster, destA, pulseRadius);
        UnitEventHub.dealTierWeightedAoEDamage(caster, hitsA, ab, pulseDmg, DamageTypes.PURE, 6, 0.30);
        const hitsB = findUnitEnemies(caster, destB, pulseRadius);
        UnitEventHub.dealTierWeightedAoEDamage(caster, hitsB, ab, pulseDmg * 0.75, DamageTypes.PURE, 6, 0.30);
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_abyssal_swap_tether")
export class mod_ot_u_abyssal_swap_tether extends BaseModifier {
    suppressDestroyBurst = false;
    private isPrimary = false;
    private isFallback = false;
    private partnerIdx = -1;
    private shieldPct = 20;
    private pulseDmg = 0;
    private pulseRadius = 260;
    private tetherPfx?: ParticleID;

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
    GetTexture(): string {
        return "vengefulspirit_nether_swap";
    }

    OnCreated(params?: {
        primary?: number;
        fallback?: number;
        partner_idx?: number;
        shield_pct?: number;
        pulse_dmg?: number;
        pulse_radius?: number;
    }): void {
        if (!IsServer()) {
            return;
        }
        this.suppressDestroyBurst = false;
        this.isPrimary = (params?.primary ?? 0) === 1;
        this.isFallback = (params?.fallback ?? 0) === 1;
        this.partnerIdx = math.floor(params?.partner_idx ?? -1);
        this.shieldPct = params?.shield_pct ?? 20;
        this.pulseDmg = params?.pulse_dmg ?? 0;
        this.pulseRadius = params?.pulse_radius ?? 260;

        if (this.isPrimary && this.partnerIdx >= 0) {
            const partner = EntIndexToHScript(this.partnerIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
            const parent = this.GetParent();
            if (partner !== undefined && !partner.IsNull() && parent !== undefined && !parent.IsNull()) {
                const pfx = ParticleManager.CreateParticle(
                    "particles/econ/items/wisp/wisp_tether_ti7.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    parent,
                );
                setPfxControlEntHitloc(pfx, 0, parent);
                setPfxControlEntHitloc(pfx, 1, partner);
                ParticleManager.SetParticleControl(pfx, 15, Vector(210, 115, 255));
                ParticleManager.SetParticleControl(pfx, 16, Vector(1, 1, 1));
                this.tetherPfx = pfx;
            }
        }
    }

    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        this.tetherPfx = destroyPfxSafe(this.tetherPfx, false);
        if (!this.isPrimary || this.suppressDestroyBurst || this.partnerIdx < 0) {
            return;
        }
        const caster = this.GetCaster();
        const parent = this.GetParent();
        const partner = EntIndexToHScript(this.partnerIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
        if (
            caster !== undefined &&
            !caster.IsNull() &&
            parent !== undefined &&
            !parent.IsNull() &&
            partner !== undefined &&
            !partner.IsNull()
        ) {
            executeAbyssalSwap(
                caster,
                parent,
                partner,
                this.GetAbility(),
                this.isFallback,
                this.shieldPct,
                this.pulseDmg,
                this.pulseRadius,
            );
        }
    }
}

export class ot_u_10_abyssal_swap extends BaseAbility {
    OnSpellStart(): void {
        if (!IsServer()) {
            return;
        }
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull() || !UnitEventHub.isUnitInActiveCombat(caster)) {
            return;
        }
        const radius = sv(this, "radius", 850);
        const lowPct = sv(this, "low_hp_pct", 40) * 0.01;
        const minDist = sv(this, "min_swap_dist", 350);
        if (!tryFindAbyssalSwapPair(caster, radius, lowPct, minDist) || S.swapA === undefined || S.swapB === undefined) {
            this.EndCooldown();
            this.StartCooldown(2.5);
            return;
        }
        const unitA = S.swapA;
        const unitB = S.swapB;
        const isFallback = S.swapFallback;
        S.swapA = undefined;
        S.swapB = undefined;
        const dur = sv(this, "telegraph_sec", 0.4);
        const shieldPct = sv(this, "shield_pct", 20);
        const pulseDmg = sv(this, "pulse_dmg") * enemySpellLevelScale(caster);
        const pulseRadius = sv(this, "pulse_radius", 260);

        unitA.AddNewModifier(caster, this, "mod_ot_u_abyssal_swap_tether", {
            duration: dur,
            primary: 1,
            fallback: isFallback ? 1 : 0,
            partner_idx: uEntIdx(unitB),
            shield_pct: shieldPct,
            pulse_dmg: pulseDmg,
            pulse_radius: pulseRadius,
        });
        unitB.AddNewModifier(caster, this, "mod_ot_u_abyssal_swap_tether", {
            duration: dur,
            primary: 0,
        });
    }
}

// ============================================================================
// 3. Faerie Dragon Bubble of Silence (`ot_u_02_fae_silence_bubble`)
// ============================================================================

@registerModifier(MOD_FILE, "modifier_ot_olden_fae_silence_emitter")
export class modifier_ot_olden_fae_silence_emitter extends UnitHiddenPassiveModifier {
    private bubbleRadius = 260;
    private ringPfx?: ParticleID;

    private syncRingVfx(active: boolean, p: CDOTA_BaseNPC | undefined): void {
        if (!active) {
            if (this.ringPfx !== undefined) {
                this.ringPfx = destroyPfxSafe(this.ringPfx, true);
            }
            return;
        }
        if (this.ringPfx === undefined && p !== undefined && !p.IsNull()) {
            this.ringPfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_night_stalker/nightstalker_crippling_fear_aura.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            ParticleManager.SetParticleControl(this.ringPfx, 1, Vector(1, 1, 0));
            ParticleManager.SetParticleControl(this.ringPfx, 2, Vector(this.bubbleRadius, 1, 1));
        }
    }

    rebindHubSubscriptions(): void {
        if (!IsServer()) {
            return;
        }
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            UnitEventHub.subscribeTarget(p, "ON_DEATH", this, this.onOwnerDeath);
        }
    }

    private onOwnerDeath(): void {
        if (IsServer()) {
            this.ringPfx = destroyPfxSafe(this.ringPfx, true);
        }
    }

    OnCreated(): void {
        resolveModAbName(this);
        this.bubbleRadius = svMod(this, "bubble_radius", 260);
        if (IsServer()) {
            this.rebindHubSubscriptions();
        }
    }

    OnRefresh(): void {
        resolveModAbName(this);
        this.bubbleRadius = svMod(this, "bubble_radius", 260);
        if (IsServer() && this.ringPfx !== undefined) {
            ParticleManager.SetParticleControl(this.ringPfx, 2, Vector(this.bubbleRadius, 1, 1));
        }
    }

    DeclareFunctions(): ModifierFunction[] {
        return (S.faeEmitterFuncs ??= [ModifierFunction.ON_STATE_CHANGED]);
    }

    OnStateChanged(params: ModifierUnitEvent): void {
        if (!IsServer()) {
            return;
        }
        const p = this.GetParent();
        if (params.unit !== p) {
            return;
        }
        const active =
            p !== undefined &&
            !p.IsNull() &&
            p.IsAlive() &&
            !p.PassivesDisabled() &&
            UnitEventHub.isUnitInActiveCombat(p);
        this.syncRingVfx(active, p);
    }

    OnDestroy(): void {
        if (IsServer()) {
            UnitEventHub.unsubscribeMod(this.GetParent(), this);
            this.ringPfx = destroyPfxSafe(this.ringPfx, true);
        }
        super.OnDestroy();
    }

    IsAura(): boolean {
        if (!IsServer()) {
            return true;
        }
        const p = this.GetParent();
        const active =
            p !== undefined &&
            !p.IsNull() &&
            p.IsAlive() &&
            !p.PassivesDisabled() &&
            UnitEventHub.isUnitInActiveCombat(p);
        if (!active) {
            sweepOldenCombatStateIfPeace();
        }
        this.syncRingVfx(active, p);
        return active;
    }

    GetModifierAura(): string {
        return "mod_ot_u_fae_silence_debuff";
    }
    GetAuraRadius(): number {
        return this.bubbleRadius;
    }
    GetAuraDuration(): number {
        return 0.1;
    }
    GetAuraSearchTeam(): UnitTargetTeam {
        return UnitTargetTeam.ENEMY;
    }
    GetAuraSearchType(): UnitTargetType {
        return UnitTargetType.HERO + UnitTargetType.BASIC;
    }
    GetAuraEntityReject(ent: CDOTA_BaseNPC): boolean {
        if (!IsServer() || ent === undefined || ent.IsNull()) {
            return false;
        }
        return (
            isPeaceOrStandbyUnit(ent) ||
            ent.IsMagicImmune() ||
            ent.HasModifier("mod_ot_u_fae_silence_immune")
        );
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_fae_silence_debuff")
export class mod_ot_u_fae_silence_debuff extends BaseModifier {
    private maxSilSec = 2.0;
    private immuneDur = 5.0;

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
        return "puck_waning_rift";
    }
    GetEffectName(): string {
        return "particles/generic_gameplay/generic_silenced.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.OVERHEAD_FOLLOW;
    }

    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const ab = this.GetAbility();
        this.maxSilSec = sv(ab, "max_sil_sec", 2.0);
        this.immuneDur = sv(ab, "immune_dur", 5.0);
        const p = this.GetParent();
        const pIdx = uEntIdx(p);
        const now = GameRules.GetGameTime();
        if (pIdx >= 0 && now - (S.faeSilLastAt[pIdx] ?? -10) > 3.0) {
            S.faeSilAccum[pIdx] = 0;
        }
        this.StartIntervalThink(0.2);
    }

    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || !p.IsAlive()) {
            this.Destroy();
            return;
        }
        const pIdx = uEntIdx(p);
        if (pIdx < 0) {
            return;
        }
        const now = GameRules.GetGameTime();
        const nextAccum = (S.faeSilAccum[pIdx] ?? 0) + 0.2;
        S.faeSilAccum[pIdx] = nextAccum;
        S.faeSilLastAt[pIdx] = now;
        if (nextAccum >= this.maxSilSec) {
            S.faeSilAccum[pIdx] = 0;
            p.AddNewModifier(this.GetCaster(), this.GetAbility(), "mod_ot_u_fae_silence_immune", {
                duration: this.immuneDur,
            });
            this.Destroy();
        }
    }

    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (S.silStates ??= { [ModifierState.SILENCED]: true });
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_fae_silence_immune")
export class mod_ot_u_fae_silence_immune extends BaseModifier {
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
        return "puck_phase_shift";
    }
}

export class ot_u_02_fae_silence_bubble extends BaseAbility {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_olden_fae_silence_emitter";
    }

    GetAOERadius(): number {
        return sv(this, "bubble_radius", 260);
    }

    OnSpellStart(): void {
        if (!IsServer()) {
            return;
        }
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull() || !UnitEventHub.isUnitInActiveCombat(caster)) {
            return;
        }
        const cpos = caster.GetAbsOrigin();
        const blinkRange = sv(this, "blink_range", 550);
        const bubbleRad = sv(this, "bubble_radius", 260);
        const dmg = sv(this, "blink_dmg") * enemySpellLevelScale(caster);

        let aimPos = this.GetCursorPosition();
        const enemies = findUnitEnemies(caster, cpos, 850);
        let bestCaster: CDOTA_BaseNPC | undefined;
        let bestScore = -1;
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.HasModifier("mod_ot_u_fae_silence_immune")) {
                continue;
            }
            const score = (e.IsRealHero() ? 3.0 : 0.5) + (e.GetMaxMana() > 0 ? 1.5 : 0.0);
            if (score > bestScore) {
                bestScore = score;
                bestCaster = e;
            }
        }
        if (bestCaster !== undefined) {
            const tPos = bestCaster.GetAbsOrigin();
            const dx = cpos.x - tPos.x;
            const dy = cpos.y - tPos.y;
            const len = math.max(1.0, math.sqrt(dx * dx + dy * dy));
            aimPos = Vector(tPos.x + (dx / len) * 140, tPos.y + (dy / len) * 140, tPos.z);
        }

        const rx = aimPos.x - cpos.x;
        const ry = aimPos.y - cpos.y;
        const rLen = math.sqrt(rx * rx + ry * ry);
        if (rLen > blinkRange && rLen > 1.0) {
            const sc = blinkRange / rLen;
            aimPos = Vector(cpos.x + rx * sc, cpos.y + ry * sc, cpos.z);
        }

        UnitEventHub.playTintedFX(
            "particles/units/heroes/hero_puck/puck_illusory_orb_blink_out.vpcf",
            ParticleAttachment.WORLDORIGIN,
            undefined,
            cpos,
            [175, 110, 255],
        );
        const dest = UnitEventHub.displaceUnitAirSafe(caster, aimPos, cpos);
        UnitEventHub.playTintedFX(
            "particles/econ/items/puck/puck_fairy_wing/puck_waning_rift_fairy_wing.vpcf",
            ParticleAttachment.WORLDORIGIN,
            undefined,
            dest,
            [175, 110, 255],
            bubbleRad,
        );
        const hitEnemies = findUnitEnemies(caster, dest, bubbleRad);
        UnitEventHub.dealTierWeightedAoEDamage(caster, hitEnemies, this, dmg, DamageTypes.MAGICAL, 6, 0.30);
    }
}

// ============================================================================
// 4. Obsidian Dragon Disdain (`ot_u_07_obsidian_disdain_shell`)
// ============================================================================

@registerModifier(MOD_FILE, "modifier_ot_olden_obsidian_disdain")
export class modifier_ot_olden_obsidian_disdain extends BaseModifier {
    abName?: string;
    private nearDist = 325;
    private midDist = 650;
    private nearDr = 18;
    private midDr = 42;
    private farDr = 68;

    private syncCache(): void {
        resolveModAbName(this);
        this.nearDist = svMod(this, "near_dist", 325);
        this.midDist = svMod(this, "mid_dist", 650);
        this.nearDr = svMod(this, "near_dr_pct", 18);
        this.midDr = svMod(this, "mid_dr_pct", 42);
        this.farDr = svMod(this, "far_dr_pct", 68);
    }

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.MULTIPLE + ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    GetTexture(): string {
        return "obsidian_destroyer_equilibrium";
    }
    OnCreated(): void {
        this.syncCache();
        if (IsServer()) {
            setUnitDrBuffBit(this.GetParent(), UNIT_DR_BIT_OBSIDIAN_DISDAIN, true);
        }
    }
    OnRefresh(): void {
        this.syncCache();
        if (IsServer()) {
            setUnitDrBuffBit(this.GetParent(), UNIT_DR_BIT_OBSIDIAN_DISDAIN, true);
        }
    }
    OnDestroy(): void {
        if (IsServer()) {
            setUnitDrBuffBit(this.GetParent(), UNIT_DR_BIT_OBSIDIAN_DISDAIN, false);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (S.disdainFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
    }
    GetModifierIncomingDamage_Percentage(params: ModifierAttackEvent): number {
        if (!IsServer() || params === undefined || params.attacker === undefined || params.attacker.IsNull()) {
            return 0;
        }
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull() || parent.PassivesDisabled()) {
            return 0;
        }
        const d = dist2D(parent.GetAbsOrigin(), params.attacker.GetAbsOrigin());
        const rawDr = d <= this.nearDist ? this.nearDr : d <= this.midDist ? this.midDr : this.farDr;
        if (d > this.midDist) {
            const pIdx = uEntIdx(parent);
            const now = GameRules.GetGameTime();
            if (pIdx >= 0 && now - (S.disdainVfxLastAt[pIdx] ?? -10) >= 0.45) {
                S.disdainVfxLastAt[pIdx] = now;
                UnitEventHub.playTimedFX(
                    "particles/econ/items/nyx_assassin/nyx_ti9_immortal/nyx_ti9_carapace.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    parent,
                    parent.GetAbsOrigin(),
                    [157, 101, 255],
                    undefined,
                    0.35,
                );
            }
        }
        const isMagic = params.damage_type === DamageTypes.MAGICAL;
        return computeDagAdditiveDrPct(
            parent,
            UNIT_DR_BIT_OBSIDIAN_DISDAIN,
            math.min(68, rawDr),
            58,
            isMagic,
            MAX_COMBINED_ADDITIVE_DR_PCT,
            params.damage_type,
            params.inflictor,
        );
    }
}

export class ot_u_07_obsidian_disdain_shell extends BaseAbility {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_olden_obsidian_disdain";
    }
}

/** Registers the 4 active bespoke Olden Era `ot_u_*` ability classes after `UnitRuntimeAbility` bulk registration. */
export function registerOldenUnitAbilities(): void {
    registerAbilityClass("ot_u_06_chrono_time_loop", ot_u_06_chrono_time_loop);
    registerAbilityClass("ot_u_10_abyssal_swap", ot_u_10_abyssal_swap);
    registerAbilityClass("ot_u_02_fae_silence_bubble", ot_u_02_fae_silence_bubble);
    registerAbilityClass("ot_u_07_obsidian_disdain_shell", ot_u_07_obsidian_disdain_shell);
}
