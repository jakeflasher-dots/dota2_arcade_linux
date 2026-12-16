/**
 * Server-side presentation engine for Stamina Lab.
 * Owns directional particle placement, fast-path Clash budgets, sustained handle tracking,
 * audio priority, voice cooldowns, and non-RNG sound variant cycling.
 */

import { reloadable } from "../lib/tstl-utils";
import { SL_PRESENTATION } from "../shared/tuning_generated";

type SustainedSlotKey =
    | "rally"
    | "rallyCosmetic"
    | "exposed_badge"
    | "wound"
    | "slow"
    | "stun_overhead"
    | "silence_overhead";

type SoundGroupKey = keyof typeof SL_PRESENTATION.sounds;

interface ContactTransform {
    origin: Vector;
    forward: Vector;
    attackerChest: Vector;
}

export interface DefenseCueResult {
    rendered: boolean;
    suppressed: boolean;
}

export interface ClashPresentationResult {
    visualRendered: boolean;
    audioPlayed: boolean;
    reason: string;
}

const SUSTAINED_KEYS: readonly SustainedSlotKey[] = [
    "rally",
    "rallyCosmetic",
    "exposed_badge",
    "wound",
    "slow",
    "stun_overhead",
    "silence_overhead",
];

const ALL_SIDES: readonly SlSide[] = ["commander", "enemy"];

@reloadable
export class SlPresentationEngine {
    private reducedEffects: boolean = SL_PRESENTATION.defaults.reducedEffects;
    private voiceEnabled: boolean = SL_PRESENTATION.defaults.voiceEnabled;

    private sustained: Record<SlSide, Record<SustainedSlotKey, ParticleID | undefined>> = {
        commander: {
            rally: undefined,
            rallyCosmetic: undefined,
            exposed_badge: undefined,
            wound: undefined,
            slow: undefined,
            stun_overhead: undefined,
            silence_overhead: undefined,
        },
        enemy: {
            rally: undefined,
            rallyCosmetic: undefined,
            exposed_badge: undefined,
            wound: undefined,
            slow: undefined,
            stun_overhead: undefined,
            silence_overhead: undefined,
        },
    };

    private activeRallySound: Record<SlSide, string | undefined> = {
        commander: undefined,
        enemy: undefined,
    };

    private lastGuardCueAt: Record<SlSide, number> = { commander: -100, enemy: -100 };
    private lastDeflectCueAt: Record<SlSide, number> = { commander: -100, enemy: -100 };
    private lastBreakAt: Record<SlSide, number> = { commander: -100, enemy: -100 };
    private lastVoiceAt: Record<SlSide, number> = { commander: -100, enemy: -100 };

    private lastWideAt = -100;
    private lastWideKind: "guard" | "deflect" | "break" = "guard";
    private lastClashVisualAt = -100;
    private lastClashAudioAt = -100;

    private lastAudioFrame: Record<SlSide, number> = { commander: -1, enemy: -1 };
    private lastAudioPriority: Record<SlSide, number> = { commander: -1, enemy: -1 };

    /** Non-RNG variant cycling cursors — completely isolated from gameplay SeededRng streams. */
    private soundCursor: Record<string, number | undefined> = {};

    private courtEmitter?: CDOTA_BaseNPC;
    private victory?: ParticleID;
    private readonly lastHit = { commander: -100, enemy: -100 };
    private readonly lastSwing = { commander: -100, enemy: -100 };
    private readonly lastReaction = { commander: -100, enemy: -100 };

    public startCourt(emitter: CDOTA_BaseNPC): void {
        this.stopCourt();
        this.courtEmitter = emitter;
        EmitSoundOn(SL_PRESENTATION.sounds.court[0], emitter);
    }

    public stopCourt(): void {
        const unit = this.courtEmitter;
        if (unit && !unit.IsNull()) StopSoundOn(SL_PRESENTATION.sounds.court[0], unit);
        this.courtEmitter = undefined;
    }

    public drawBlade(actor: CDOTA_BaseNPC, target: CDOTA_BaseNPC): void {
        const tf = this.computeContactTransform(actor, target);
        if (this.reducedEffects) return;
        const pos = actor.GetAbsOrigin();
        const hand = Vector(pos.x - tf.forward.x * 32, pos.y - tf.forward.y * 32, tf.origin.z + 24);
        this.spawnDirectionalOneShot(SL_PRESENTATION.particles.read, hand, tf.forward);
        EmitSoundOn(this.nextSoundEvent("read"), actor);
    }

    public swing(side: SlSide, actor: CDOTA_BaseNPC, target: CDOTA_BaseNPC, now: number): void {
        if (now - this.lastSwing[side] < SL_PRESENTATION.budgets.windupMinGapSec) return;
        this.lastSwing[side] = now;
        if (!this.reducedEffects) {
            const tf = this.computeContactTransform(actor, target);
            this.spawnDirectionalOneShot(SL_PRESENTATION.particles.windup, tf.origin, tf.forward);
        }
        EmitSoundOn(this.nextSoundEvent("windup"), actor);
    }

    public step(actor: CDOTA_BaseNPC, opponent: CDOTA_BaseNPC): void {
        if (!this.reducedEffects) {
            this.spawnDirectionalOneShot(SL_PRESENTATION.particles.step, actor.GetAbsOrigin(),
                this.computeContactTransform(actor, opponent).forward);
        }
        EmitSoundOn(this.nextSoundEvent("step"), actor);
    }

    public hit(side: SlSide, target: CDOTA_BaseNPC, source: CDOTA_BaseNPC, now: number): void {
        const cfg = SL_PRESENTATION.budgets;
        if (now - this.lastHit[side] < cfg.hitMinGapSec || now - this.lastBreakAt[side] < cfg.breakSuppressWindowSec) return;
        this.lastHit[side] = now;
        if (!this.reducedEffects) {
            const tf = this.computeContactTransform(target, source);
            this.spawnDirectionalOneShot(SL_PRESENTATION.particles.hit, tf.origin, tf.forward);
        }
        EmitSoundOn(this.nextSoundEvent("hit"), target);
        this.reaction(side, target, now);
    }

    private reaction(side: SlSide, unit: CDOTA_BaseNPC, now: number): void {
        const gap = SL_PRESENTATION.budgets.gestureMinGapSec;
        if (gap <= 0 || this.reducedEffects || now - this.lastReaction[side] < gap ||
            unit.IsChanneling() || unit.IsStunned() || unit.IsAttacking()) return;
        this.lastReaction[side] = now;
        unit.StartGestureWithPlaybackRate(GameActivity.DOTA_FLINCH, 1.4);
    }

    public setOptions(reducedEffects: boolean, voiceEnabled: boolean): void {
        if (reducedEffects && !this.reducedEffects) {
            for (const side of ALL_SIDES) this.destroySustainedSlot(side, "rallyCosmetic", true);
        }
        this.reducedEffects = reducedEffects;
        this.voiceEnabled = voiceEnabled;
    }

    public resetForDuel(units: readonly (CDOTA_BaseNPC | undefined)[]): void {
        if (this.victory !== undefined) {
            ParticleManager.DestroyParticle(this.victory, true);
            ParticleManager.ReleaseParticleIndex(this.victory);
            this.victory = undefined;
        }
        for (let i = 0; i < ALL_SIDES.length; i++) {
            const side = ALL_SIDES[i];
            this.destroyAllSustainedForSide(side, true);
            const activeSound = this.activeRallySound[side];
            if (activeSound !== undefined) {
                for (let u = 0; u < units.length; u++) {
                    const ent = units[u];
                    if (ent !== undefined && !ent.IsNull()) {
                        StopSoundOn(activeSound, ent);
                    }
                }
                this.activeRallySound[side] = undefined;
            }
            this.lastSwing[side] = this.lastHit[side] = this.lastReaction[side] = -100;
            this.lastGuardCueAt[side] = -100;
            this.lastDeflectCueAt[side] = -100;
            this.lastBreakAt[side] = -100;
            this.lastVoiceAt[side] = -100;
            this.lastAudioFrame[side] = -1;
            this.lastAudioPriority[side] = -1;
        }
        this.soundCursor = {};
        this.lastWideAt = -100;
        this.lastWideKind = "guard";
        this.lastClashVisualAt = -100;
        this.lastClashAudioAt = -100;
    }

    public clearSideSustained(side: SlSide, unit: CDOTA_BaseNPC | undefined): void {
        this.destroyAllSustainedForSide(side, true);
        const activeSound = this.activeRallySound[side];
        if (activeSound !== undefined && unit !== undefined && !unit.IsNull()) {
            StopSoundOn(activeSound, unit);
        }
        this.activeRallySound[side] = undefined;
    }

    // Thin out only the big outer silhouette. A compact contact survives a busy
    // exchange, and an incoming perfect deflect can still take over from a guard.
    // Repeats never extend this interval and never affect audio, clashes or rolls.
    private defenseParticle(kind: "guard" | "deflect", now: number): string {
        const fx = SL_PRESENTATION.particles;
        if (this.reducedEffects) return kind === "guard" ? fx.guard_reduced : fx.deflect_reduced;
        if (now - this.lastWideAt < SL_PRESENTATION.budgets.wideAccentGapSec &&
            !(kind === "deflect" && this.lastWideKind === "guard")) {
            return kind === "guard" ? fx.guard_repeat : fx.deflect_repeat;
        }
        this.lastWideAt = now;
        this.lastWideKind = kind;
        return kind === "guard" ? fx.guard : fx.deflect;
    }

    public playDefenseCue(
        defenderSide: SlSide,
        defender: CDOTA_BaseNPC,
        attacker: CDOTA_BaseNPC | undefined,
        outcome: SlDefenseOutcome,
        now: number,
    ): DefenseCueResult {
        if (outcome === "normal" || defender.IsNull()) {
            return { rendered: false, suppressed: false };
        }
        const budgets = SL_PRESENTATION.budgets;
        if (now - this.lastBreakAt[defenderSide] <= budgets.breakSuppressWindowSec) {
            return { rendered: false, suppressed: true };
        }

        const guard = outcome === "guard";
        const last = guard ? this.lastGuardCueAt : this.lastDeflectCueAt;
        const minimumGap = guard ? budgets.guardMinGapSec : budgets.deflectMinGapSec;
        if (now - last[defenderSide] < minimumGap) {
            return { rendered: false, suppressed: true };
        }
        last[defenderSide] = now;
        if (guard) this.reaction(defenderSide, defender, now);

        const tf = this.computeContactTransform(defender, attacker);
        this.spawnDirectionalOneShot(
            this.defenseParticle(outcome, now),
            tf.origin,
            tf.forward,
            guard ? undefined : tf.attackerChest,
            Vector(tf.forward.x, 1.0, this.reducedEffects ? 1.0 : 0.0),
        );
        this.emitPrioritizedSound(defenderSide, defender, outcome, SL_PRESENTATION.audioPriority[outcome]);
        return { rendered: true, suppressed: false };
    }

    public playClashAccent(
        newestDefenderSide: SlSide,
        defender: CDOTA_BaseNPC,
        attacker: CDOTA_BaseNPC | undefined,
        now: number,
    ): ClashPresentationResult {
        if (defender.IsNull()) {
            return { visualRendered: false, audioPlayed: false, reason: "invalid_unit" };
        }
        const budgets = SL_PRESENTATION.budgets;
        const breakSuppress =
            now - this.lastBreakAt.commander <= budgets.breakSuppressWindowSec ||
            now - this.lastBreakAt.enemy <= budgets.breakSuppressWindowSec;

        let visualRendered = false;
        let audioPlayed = false;
        let reason = "rendered";

        if (breakSuppress) {
            reason = "suppressed_by_break";
        } else if (now - this.lastClashVisualAt >= budgets.clashVisualMinGapSec) {
            this.lastClashVisualAt = now;
            const tf = this.computeContactTransform(defender, attacker);
            const clashOrigin = tf.origin;
            const skew =
                newestDefenderSide === "commander"
                    ? SL_PRESENTATION.placement.clashSkewCommander
                    : SL_PRESENTATION.placement.clashSkewEnemy;
            // Alternate slight horizontal skew vector around contact based on latest defender side
            const perpX = -tf.forward.y * skew;
            const perpY = tf.forward.x * skew;
            const skewedForward = this.horizontalForward(
                Vector(tf.forward.x + perpX * 0.25, tf.forward.y + perpY * 0.25, 0),
            );
            const path = this.reducedEffects
                ? SL_PRESENTATION.particles.clash_snap_reduced
                : SL_PRESENTATION.particles.clash_snap;
            this.spawnDirectionalOneShot(
                path,
                clashOrigin,
                skewedForward,
                undefined,
                Vector(skew, 1.0, this.reducedEffects ? 1.0 : 0.0),
            );
            visualRendered = true;
        } else {
            reason = "visual_throttled";
        }

        if (!breakSuppress && now - this.lastClashAudioAt >= budgets.clashAudioMinGapSec) {
            this.lastClashAudioAt = now;
            audioPlayed = this.emitPrioritizedSound(
                newestDefenderSide,
                defender,
                "clash_tick",
                SL_PRESENTATION.audioPriority.clashTick,
            );
            if (!audioPlayed) reason = "audio_priority";
        } else if (visualRendered && !audioPlayed) {
            reason = "audio_throttled";
        }

        return { visualRendered, audioPlayed, reason };
    }

    private playRallyCosmetic(side: SlSide, unit: CDOTA_BaseNPC, stage: "opening" | "restore"): void {
        // TI10 creates its rings and model sparks at the recipient (CP1).
        // Fall 2022 also uses the caster (CP0) and its feet (CP2). This is
        // self-recovery, so all of them follow the same fighter.
        const follow = ParticleAttachment.ABSORIGIN_FOLLOW;
        const fx = ParticleManager.CreateParticle(SL_PRESENTATION.rallyCosmetics[stage], follow, unit);
        const origin = unit.GetAbsOrigin();
        ParticleManager.SetParticleControlEnt(fx, 1, unit, follow, "", origin, true);
        if (stage === "restore") ParticleManager.SetParticleControlEnt(fx, 2, unit, follow, "", origin, true);
        this.sustained[side].rallyCosmetic = fx;
    }

    private clearRally(side: SlSide, unit: CDOTA_BaseNPC | undefined, immediate: boolean): void {
        this.destroySustainedSlot(side, "rally", immediate);
        this.destroySustainedSlot(side, "rallyCosmetic", true);
        this.stopRallySound(side, unit);
    }

    public startRally(side: SlSide, unit: CDOTA_BaseNPC, duration: number, softened: boolean): void {
        if (unit.IsNull()) return;
        this.clearRally(side, unit, true);
        const path = this.reducedEffects
            ? SL_PRESENTATION.particles.rally_reduced
            : SL_PRESENTATION.particles.rally;
        const p = ParticleManager.CreateParticle(path, ParticleAttachment.ABSORIGIN_FOLLOW, unit);
        ParticleManager.SetParticleControl(p, SL_PRESENTATION.cpLayout.paramsCp, Vector(duration, 0, 0));
        this.sustained[side].rally = p;
        if (!this.reducedEffects && !softened) this.playRallyCosmetic(side, unit, "opening");

        const soundName = this.nextSoundEvent("rally_start");
        this.activeRallySound[side] = soundName;
        EmitSoundOn(soundName, unit);
    }

    public updateRallySoft(side: SlSide, unit: CDOTA_BaseNPC): void {
        this.destroySustainedSlot(side, "rallyCosmetic", true);
        if (unit.IsNull()) {
            return;
        }
        // Soft control can land late. A static dimmed ring must not restart the shrinking telegraph.
        if (this.sustained[side].rally !== undefined) {
            this.destroySustainedSlot(side, "rally", true);
            const dimmed = ParticleManager.CreateParticle(
                SL_PRESENTATION.particles.rally_dim,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                unit,
            );
            this.sustained[side].rally = dimmed;
        }
        const pos = unit.GetAbsOrigin();
        const p = ParticleManager.CreateParticle(
            SL_PRESENTATION.particles.rally_soft,
            ParticleAttachment.WORLDORIGIN,
            undefined,
        );
        ParticleManager.SetParticleControl(p, SL_PRESENTATION.cpLayout.originAndForwardCp, pos);
        ParticleManager.ReleaseParticleIndex(p);
        this.emitPrioritizedSound(
            side,
            unit,
            "rally_soft",
            SL_PRESENTATION.audioPriority.rallyOutcome,
        );
    }

    public endRally(
        side: SlSide,
        unit: CDOTA_BaseNPC | undefined,
        result: "resolve" | "cancel" | "silent",
    ): void {
        this.clearRally(side, unit, result === "silent");
        if (unit === undefined || unit.IsNull() || result === "silent") {
            return;
        }
        if (result === "resolve" && !this.reducedEffects) {
            this.playRallyCosmetic(side, unit, "restore");
        } else {
            const path = result === "cancel" ? SL_PRESENTATION.particles.rally_cancel : SL_PRESENTATION.particles.rally_resolve;
            const p = ParticleManager.CreateParticle(path, ParticleAttachment.WORLDORIGIN, undefined);
            ParticleManager.SetParticleControl(p, SL_PRESENTATION.cpLayout.originAndForwardCp, unit.GetAbsOrigin());
            ParticleManager.ReleaseParticleIndex(p);
        }
        this.emitPrioritizedSound(
            side,
            unit,
            result === "cancel" ? "rally_cancel" : "rally_resolve",
            SL_PRESENTATION.audioPriority.rallyOutcome,
        );
    }

    public playBreak(side: SlSide, unit: CDOTA_BaseNPC, now: number): void {
        this.clearRally(side, unit, true);
        this.destroySustainedSlot(side, "exposed_badge", true);
        this.destroySustainedSlot(side, "wound", true);
        if (unit.IsNull()) return;
        const pos = unit.GetAbsOrigin();
        const facing = this.horizontalForward(unit.GetForwardVector());
        this.lastWideAt = this.lastBreakAt[side] = now;
        this.lastWideKind = "break";
        // Full break owns the animated red cut as one finite child at this contact.
        this.spawnDirectionalOneShot(
            this.reducedEffects ? SL_PRESENTATION.particles.break_reduced : SL_PRESENTATION.particles.break,
            Vector(pos.x, pos.y, pos.z + SL_PRESENTATION.placement.chestHeightOffset),
            facing,
        );
        if (!this.reducedEffects) {
            this.sustained[side].wound = ParticleManager.CreateParticle(
                SL_PRESENTATION.particles.wound, ParticleAttachment.ABSORIGIN_FOLLOW, unit,
            );
        }
        this.sustained[side].exposed_badge = ParticleManager.CreateParticle(
            SL_PRESENTATION.particles.exposed_badge,
            ParticleAttachment.OVERHEAD_FOLLOW,
            unit,
        );
        this.emitPrioritizedSound(side, unit, "break", SL_PRESENTATION.audioPriority.break);
        this.tryEmitBreakVoice(side, unit, now);
    }

    /** Leave one small stain on the stone, even if the body is removed during its death animation. */
    public playVictory(side: SlSide, winner: CDOTA_BaseNPC | undefined, fallen: CDOTA_BaseNPC | undefined): void {
        if (!winner || winner.IsNull() || !winner.IsAlive()) return;
        if (!this.reducedEffects && fallen && !fallen.IsNull()) {
            this.victory = ParticleManager.CreateParticle(
                SL_PRESENTATION.particles.victory, ParticleAttachment.WORLDORIGIN, undefined,
            );
            ParticleManager.SetParticleControl(this.victory, SL_PRESENTATION.cpLayout.originAndForwardCp, fallen.GetAbsOrigin());
        }
        this.emitPrioritizedSound(side, winner, "finale", SL_PRESENTATION.audioPriority.finale);
    }

    public playReform(side: SlSide, unit: CDOTA_BaseNPC): void {
        this.destroySustainedSlot(side, "wound", true);
        this.destroySustainedSlot(side, "exposed_badge", true);
        if (unit.IsNull()) {
            return;
        }
        const unitPos = unit.GetAbsOrigin();
        const origin = Vector(
            unitPos.x,
            unitPos.y,
            unitPos.z + SL_PRESENTATION.placement.chestHeightOffset,
        );
        const fwd = this.horizontalForward(unit.GetForwardVector());
        this.spawnDirectionalOneShot(
            SL_PRESENTATION.particles.reform,
            origin,
            fwd,
            undefined,
            Vector(1.0, 1.0, this.reducedEffects ? 1.0 : 0.0),
        );
        this.emitPrioritizedSound(
            side,
            unit,
            "reform",
            SL_PRESENTATION.audioPriority.rallyOutcome,
        );
    }

    public playSpellHit(target: CDOTA_BaseNPC, attacker: CDOTA_BaseNPC | undefined): void {
        if (target.IsNull()) {
            return;
        }
        const tf = this.computeContactTransform(target, attacker);
        this.spawnDirectionalOneShot(
            SL_PRESENTATION.particles.spell_hit,
            tf.origin,
            tf.forward,
            undefined,
            Vector(1.0, 1.0, this.reducedEffects ? 1.0 : 0.0),
        );
        const soundName = this.nextSoundEvent("spell_hit");
        EmitSoundOn(soundName, target);
    }

    public showSlow(side: SlSide, unit: CDOTA_BaseNPC): void {
        if (this.sustained[side].slow !== undefined) return;
        const spray = ParticleManager.CreateParticle(
            SL_PRESENTATION.particles.slow, ParticleAttachment.ABSORIGIN_FOLLOW, unit,
        );
        // Set only the initial spray angle. The effect runs at the same rate even at rest.
        const reverse = unit.GetForwardVector().x < 0;
        ParticleManager.SetParticleControl(spray, SL_PRESENTATION.cpLayout.paramsCp, Vector(reverse ? 1 : 0, 0, 0));
        this.sustained[side].slow = spray;
    }

    public clearSlow(side: SlSide): void {
        this.destroySustainedSlot(side, "slow", true);
    }

    public setControlVisual(
        side: SlSide,
        unit: CDOTA_BaseNPC | undefined,
        kind: "stun" | "silence",
        active: boolean,
    ): void {
        const slot: SustainedSlotKey = kind === "stun" ? "stun_overhead" : "silence_overhead";
        // A refresh extends the existing glyph and keeps rapid deflects from replaying the stun sound.
        if (active && this.sustained[side][slot] !== undefined) return;
        this.destroySustainedSlot(side, slot, true);
        if (!active || unit === undefined || unit.IsNull()) {
            return;
        }
        const path =
            kind === "stun"
                ? SL_PRESENTATION.particles.stun_overhead
                : SL_PRESENTATION.particles.silence_overhead;
        const p = ParticleManager.CreateParticle(path, ParticleAttachment.OVERHEAD_FOLLOW, unit);
        this.sustained[side][slot] = p;
        const soundKey: SoundGroupKey = kind === "stun" ? "stun" : "silence";
        EmitSoundOn(this.nextSoundEvent(soundKey), unit);
    }

    private computeContactTransform(
        defender: CDOTA_BaseNPC,
        attacker: CDOTA_BaseNPC | undefined,
    ): ContactTransform {
        const defPos = defender.GetAbsOrigin();
        const chestZ = SL_PRESENTATION.placement.chestHeightOffset;
        let fwd = this.horizontalForward(defender.GetForwardVector());
        let attackerChest = Vector(defPos.x + fwd.x * 80, defPos.y + fwd.y * 80, defPos.z + chestZ);

        if (attacker !== undefined && !attacker.IsNull()) {
            const attPos = attacker.GetAbsOrigin();
            attackerChest = Vector(attPos.x, attPos.y, attPos.z + chestZ);
            const dx = attPos.x - defPos.x;
            const dy = attPos.y - defPos.y;
            const distSq = dx * dx + dy * dy;
            if (distSq > 0.0001) {
                const invDist = 1 / math.sqrt(distSq);
                fwd = Vector(dx * invDist, dy * invDist, 0);
            }
        }

        const gapX = attackerChest.x - defPos.x;
        const gapY = attackerChest.y - defPos.y;
        const offset = math.min(SL_PRESENTATION.placement.impactForwardOffset,
            math.sqrt(gapX * gapX + gapY * gapY) * SL_PRESENTATION.placement.maxOffsetRadiusRatio * 0.5);
        const origin = Vector(
            defPos.x + fwd.x * offset,
            defPos.y + fwd.y * offset,
            defPos.z + chestZ,
        );
        return { origin, forward: fwd, attackerChest };
    }

    private horizontalForward(v: Vector): Vector {
        const lenSq = v.x * v.x + v.y * v.y;
        if (lenSq <= 0.0001) {
            return Vector(1, 0, 0);
        }
        const inv = 1 / math.sqrt(lenSq);
        return Vector(v.x * inv, v.y * inv, 0);
    }

    private spawnDirectionalOneShot(
        particlePath: string,
        origin: Vector,
        forward: Vector,
        endpoint?: Vector,
        params?: Vector,
    ): void {
        const p = ParticleManager.CreateParticle(
            particlePath,
            ParticleAttachment.WORLDORIGIN,
            undefined,
        );
        ParticleManager.SetParticleControlTransformForward(
            p,
            SL_PRESENTATION.cpLayout.originAndForwardCp,
            origin,
            forward,
        );
        if (endpoint !== undefined) {
            ParticleManager.SetParticleControl(p, SL_PRESENTATION.cpLayout.endpointCp, endpoint);
        }
        if (params !== undefined) {
            ParticleManager.SetParticleControl(p, SL_PRESENTATION.cpLayout.paramsCp, params);
        }
        ParticleManager.ReleaseParticleIndex(p);
    }

    private destroySustainedSlot(side: SlSide, slot: SustainedSlotKey, immediate: boolean): void {
        const handle = this.sustained[side][slot];
        if (handle !== undefined) {
            ParticleManager.DestroyParticle(handle, immediate);
            ParticleManager.ReleaseParticleIndex(handle);
            this.sustained[side][slot] = undefined;
        }
    }

    private destroyAllSustainedForSide(side: SlSide, immediate: boolean): void {
        for (let i = 0; i < SUSTAINED_KEYS.length; i++) {
            this.destroySustainedSlot(side, SUSTAINED_KEYS[i], immediate);
        }
    }

    private stopRallySound(side: SlSide, unit: CDOTA_BaseNPC | undefined): void {
        const activeSound = this.activeRallySound[side];
        if (activeSound !== undefined) {
            if (unit !== undefined && !unit.IsNull()) {
                StopSoundOn(activeSound, unit);
            }
            this.activeRallySound[side] = undefined;
        }
    }

    private nextSoundEvent(key: SoundGroupKey): string {
        const list = SL_PRESENTATION.sounds[key];
        const prev = this.soundCursor[key] ?? 0;
        const idx = prev % list.length;
        this.soundCursor[key] = (idx + 1) % list.length;
        return list[idx];
    }

    private emitPrioritizedSound(
        side: SlSide,
        unit: CDOTA_BaseNPC,
        key: SoundGroupKey,
        priority: number,
    ): boolean {
        const frame = GetFrameCount();
        if (this.lastAudioFrame[side] === frame && priority < this.lastAudioPriority[side]) {
            return false;
        }
        this.lastAudioFrame[side] = frame;
        this.lastAudioPriority[side] = priority;
        EmitSoundOn(this.nextSoundEvent(key), unit);
        return true;
    }

    private tryEmitBreakVoice(
        side: SlSide,
        unit: CDOTA_BaseNPC,
        now: number,
    ): void {
        if (!this.voiceEnabled) {
            return;
        }
        if (now - this.lastVoiceAt[side] < SL_PRESENTATION.budgets.voiceMinGapSec) {
            return;
        }
        this.lastVoiceAt[side] = now;
        const clips = SL_PRESENTATION.sounds.voice_break;
        EmitSoundOn(clips[side === "commander" ? 0 : 1], unit);
    }
}
