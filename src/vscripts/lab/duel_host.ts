/**
 * Main Stamina Lab Duel Host (`@reloadable`).
 * Orchestrates PREP -> LIVE -> RESULT lifecycle, atomic RESETTING transaction,
 * bounded attack-record pool, deferred FIFO action queue, event-driven one-shot deadlines,
 * automatic orders, and dirty-coalesced `sl_state` NetTable publishing.
 */

import { createUnitDefense, commitDefenseChances, rollDefense } from "../core/defense_attributes";
import { CombatGuardEngine } from "../core/combat_guard";
import { CombatStaminaEngine, StaminaCallbacks } from "../core/combat_stamina";
import {
    peekDamageScope,
    registerLabRuntimeHooks,
    SlDamageScope,
    SlLabRuntimeHooks,
    uEntIdx,
    UnitStateSoA,
    withDamageScope,
} from "../core/unit_state_soa";
import { reloadable } from "../lib/tstl-utils";
import { flushDirtyStaminaDisplays } from "../modifiers/stamina_display";
import { computeDisplayStaminaValues, SL_DISPLAY_STATE_ENUM, SL_MODIFIER_NAMES } from "../shared/display_types";
import { SL_ARENA, SL_COMBAT, SL_DEFAULTS, SL_ENCOUNTERS, SL_PRESENTATION, SL_PRESETS, SL_UNIT_DISPLAY_NAMES } from "../shared/tuning_generated";
import { defaultFortressSettings, FieldEncounter, fieldPoint, freshProgress } from "./fields";
import { BladeExchange } from "./exchange";
import { CommanderBodyOverrides, SlActorManager } from "./actors";
import { handleLabDamageFilter, PendingOrdinaryImpactTrace, SlDamageFilterHost } from "./damage_filter";
import { handleLabControlEvent, SlDemoControlsHost } from "./demo_controls";
import { SlPresentationEngine } from "./presentation";

const DIRTY_SETTINGS = 1 << 0;
const DIRTY_DUEL = 1 << 1;
const DIRTY_P0 = 1 << 2;
const DIRTY_ENEMY = 1 << 3;
const DIRTY_SUMMARY = 1 << 4;
const DIRTY_ALL = DIRTY_SETTINGS | DIRTY_DUEL | DIRTY_P0 | DIRTY_ENEMY | DIRTY_SUMMARY;

const EPS = SL_COMBAT.stamina.epsilon;
const SCRIPTED_DAMAGE_FLAGS =
    DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL | DamageFlag.NO_REFLECTION;

const BANNER_TEXT: Record<string, string> = {
    sl_banner_rally_open: "回势开启",
    sl_banner_rally_cancel: "回势打断",
    sl_banner_rally_soft: "回势削弱",
    sl_banner_rally_resolve: "回势完成",
    sl_banner_break: "架势破防",
    sl_banner_reform: "架势重整",
    sl_banner_clash: "对刀",
    sl_banner_win_commander: SL_UNIT_DISPLAY_NAMES.commander + "胜",
    sl_banner_win_enemy: SL_UNIT_DISPLAY_NAMES.enemy + "胜",
};

interface SlLiveAttackRecord {
    epoch: number;
    serial: number;
    attackerSide: SlSide;
    defenderSide: SlSide;
    attackerEntIdx: number;
    targetEntIdx: number;
    record: number;
    retired: boolean;
    projectileReleased: boolean;
    resolved: boolean;
    modifierDeltaPct: number;
}

interface SlDeferredActionGroup {
    fieldAttacker?: CDOTA_BaseNPC;
    epoch: number;
    attackerSide: SlSide;
    defenderSide: SlSide;
    outcome: SlDefenseOutcome;
    guardChipAllowed: boolean;
    deflectDrainAllowed: boolean;
    attackerBarIdAtImpact: number;
    diagOnHitEnabledAtImpact: boolean;
}

interface ObservedRateTracker {
    impacts: number;
    firstAt: number;
    lastAt: number;
}

function makeEmptyTotals(): SlSideTotals {
    return {
        actualHpLost: 0,
        potentialHpOwed: 0,
        staminaAbsorbed: 0,
        staminaExtraErosion: 0,
        explicitDrains: 0,
        staminaRestored: 0,
        staminaGranted: 0,
        staminaStolenIn: 0,
        staminaStolenOut: 0,
        attackRecordsCreated: 0,
        attackImpacts: 0,
        naturalRolls: 0,
        forcedOutcomes: 0,
        normalHits: 0,
        guards: 0,
        deflects: 0,
        breaksTaken: 0,
        recoveriesOpened: 0,
        recoveriesFull: 0,
        recoveriesSoft: 0,
        recoveriesCancelled: 0,
        primaryCuesRendered: 0,
        cuesSuppressed: 0,
    };
}

function makeSideSettings(
    form: SlForm,
    attackDamage: number,
    requestedAttackSpeed: number,
    poolEnabled: boolean,
    guardPct: number,
    deflectPct: number,
    capPct: number,
): SlSideSettings {
    const nominalSpa = SL_COMBAT.units.baseAttackTime / (requestedAttackSpeed / 100);
    return {
        form,
        attackDamage,
        requestedAttackSpeed,
        effectiveAttackSpeed: requestedAttackSpeed,
        secondsPerAttack: nominalSpa,
        poolEnabled: poolEnabled ? 1 : 0,
        guardPct,
        deflectPct,
        chanceCapPct: capPct,
        chanceRemainingPct: math.max(0, capPct - (guardPct + deflectPct)),
        forcedNext: "",
        lockGuard: 0,
        diagOnHitEnabled: 0,
        calArmor: 0,
        calMagicResistPct: 0,
    };
}

function stateToDisplayEnum(state: SlStaminaState): number {
    if (state === "GUARDING") return SL_DISPLAY_STATE_ENUM.GUARDING;
    if (state === "RECOVERING") return SL_DISPLAY_STATE_ENUM.RECOVERING;
    if (state === "EXPOSED") return SL_DISPLAY_STATE_ENUM.EXPOSED;
    return SL_DISPLAY_STATE_ENUM.UNENROLLED;
}

function otherSide(side: SlSide): SlSide {
    return side === "commander" ? "enemy" : "commander";
}

@reloadable
export class StaminaLabDuelHost implements SlDamageFilterHost, SlDemoControlsHost {
    public readonly actors: SlActorManager = new SlActorManager();
    public readonly presentation: SlPresentationEngine = new SlPresentationEngine();
    private exchange = new BladeExchange(this);
    private fields = new FieldEncounter(this);
    private arenaSettings?: SlSettingsState;
    private pendingStage?: SlStage;
    public readonly guard: CombatGuardEngine = new CombatGuardEngine();
    private pendingActions: SlDeferredActionGroup[] = [];
    private spareActions: SlDeferredActionGroup[] = [];
    public stamina!: CombatStaminaEngine;

    private epoch = 1;
    private phase: SlPhase = "PREP";
    private booted = false;
    private bootScheduled = false;
    private filtersRegistered = false;
    private consoleCommandsRegistered = false;
    private pendingResetTarget: "prep" | "replay" = "prep";

    private impactSerialCounter = 0;
    private lastAcceptedRequestId = 0;
    private displayRevCounter = 0;

    private dirtyMask = 0;
    private flushScheduled = false;
    private deferredDrainScheduled = false;
    private issuingInternalOrder = false;

    private revByKey = { settings: 0, duel: 0, p0: 0, enemy: 0, summary: 0 };

    private settings!: SlSettingsState;
    private duel!: SlDuelState;
    private summary!: SlSummaryState;

    private liveRecordsByAttacker: Record<number, Record<number, SlLiveAttackRecord | undefined> | undefined> = {};
    private liveRecordCountBySide: Record<SlSide, number> = { commander: 0, enemy: 0 };
    private retiredRecordCount = 0;

    // Optional telemetry only. Every scripted packet carries its own nested scope.
    private annotations: Partial<Record<SlSide, PendingOrdinaryImpactTrace>> = {};

    private lastDisplaySentBySide: Record<
        SlSide,
        { current: number; max: number; stateEnum: number; barIndex: number } | undefined
    > = { commander: undefined, enemy: undefined };

    private singleAttackPending: Record<SlSide, boolean> = { commander: false, enemy: false };
    private deflectSlows: Partial<Record<SlSide, CDOTA_Buff>> = {};
    private stunDeadlineBySide: Record<SlSide, number> = { commander: 0, enemy: 0 };
    private silenceDeadlineBySide: Record<SlSide, number> = { commander: 0, enemy: 0 };
    private observedRate: Record<SlSide, ObservedRateTracker> = {
        commander: { impacts: 0, firstAt: 0, lastAt: 0 },
        enemy: { impacts: 0, firstAt: 0, lastAt: 0 },
    };

    private deadlineToken: Record<SlSide, number> = { commander: 0, enemy: 0 };
    private momentumToken: Record<SlSide, number> = { commander: 0, enemy: 0 };
    private dotToken: Record<SlSide, number> = { commander: 0, enemy: 0 };
    private singleStopToken: Record<SlSide, number> = { commander: 0, enemy: 0 };

    private gameEventListenerIds: EventListenerID[] = [];
    private controlListenerId: CustomGameEventListenerID | undefined;

    constructor() {
        this.stamina = new CombatStaminaEngine(this.buildStaminaCallbacks());
        this.initDefaultState();
    }

    public activate(): void {
        this.configureGameRulesAndMode();
        registerLabRuntimeHooks(this.buildRuntimeHooks());
        this.registerFiltersOnce();
        this.registerListeners();
        this.registerConsoleCommandsOnce();

        this.onGameStateChanged();
    }

    public onScriptReload(): void {
        this.exchange ??= new BladeExchange(this);
        this.fields ??= new FieldEncounter(this);
        this.settings.fortress ??= defaultFortressSettings("base");
        this.duel.stage ??= "arena";
        this.duel.field ??= freshProgress(this.duel.stage, this.settings.fortress);
        this.deflectSlows = {};
        registerLabRuntimeHooks(this.buildRuntimeHooks());
        this.registerFiltersOnce();
        this.registerListeners();
        this.registerConsoleCommandsOnce();
        this.beginResetTransaction("prep");
    }

    public getEpoch(): number {
        return this.epoch;
    }

    public getPhase(): SlPhase {
        return this.phase;
    }

    public getStage(): SlStage { return this.duel.stage; }

    public selectStage(stage: SlStage): void {
        if (stage === this.duel.stage) {
            this.sendCameraFrameEvent();
            return;
        }
        this.pendingStage = stage;
        this.beginResetTransaction("prep");
    }

    private cloneSettings(src: SlSettingsState): SlSettingsState {
        return {
            ...src,
            commander: { ...src.commander },
            enemy: { ...src.enemy },
            fortress: { ...src.fortress },
            rejection: src.rejection ? { ...src.rejection } : null,
        };
    }

    private applyFortressCommanderSettings(): void {
        const hp = SL_ENCOUNTERS.fortress.hero_presets;
        const isLate = this.settings.fortress.heroPower === "late";
        this.settings.commander.attackDamage = isLate ? hp.late_atk : hp.early_atk;
        this.settings.commander.requestedAttackSpeed = hp.attack_speed;
        this.settings.commander.poolEnabled = 1;
        this.settings.infiniteHp = 0;
    }

    private resolveCommanderMaxHp(stage: SlStage): number {
        if (stage === "fortress") {
            const hp = SL_ENCOUNTERS.fortress.hero_presets;
            return this.settings.fortress.heroPower === "late" ? hp.late_hp : hp.early_hp;
        }
        return SL_COMBAT.units.baseHp;
    }

    private resolveCommanderOverrides(stage: SlStage): CommanderBodyOverrides | undefined {
        if (stage !== "fortress") {
            return undefined;
        }
        const hp = SL_ENCOUNTERS.fortress.hero_presets;
        return {
            maxHp: this.resolveCommanderMaxHp(stage),
            bat: hp.bat,
            moveSpeed: hp.move_speed,
            facing: Vector(0.707, 0.707, 0),
        };
    }

    /** Commit only after native projectiles from the previous duel have retired. */
    private commitStage(): void {
        const target = this.pendingStage;
        if (!target) return;
        this.pendingStage = undefined;
        const prevStage = this.duel.stage;
        const preservedFortress = { ...this.settings.fortress };

        if (prevStage === "arena") {
            this.arenaSettings = this.cloneSettings(this.settings);
            this.settings = this.cloneSettings(this.settings);
        }

        if (target === "arena" && this.arenaSettings) {
            this.settings = this.cloneSettings(this.arenaSettings);
            this.settings.fortress = preservedFortress;
            this.settings.lastAcceptedRequestId = this.lastAcceptedRequestId;
            this.arenaSettings = undefined;
        } else if (target === "fortress") {
            const prevForm = prevStage === "fortress" ? this.settings.commander.form : "melee";
            this.loadPresetIntoSettings(SL_ENCOUNTERS.preset);
            this.settings.fortress = preservedFortress;
            this.settings.commander.form = prevForm;
            this.applyFortressCommanderSettings();
        } else if (target === "lair") {
            this.loadPresetIntoSettings(SL_ENCOUNTERS.preset);
            this.settings.fortress = preservedFortress;
        }

        this.duel.stage = target;
        print("[StaminaLab][stage] " + target + " #" + this.epoch);
    }

    public getFortressSettings(): SlFortressSettings {
        return this.settings.fortress;
    }

    public isVoiceEnabled(): boolean {
        return this.settings.voiceEnabled === 1;
    }

    public fieldChanged(): void {
        this.markDirty(DIRTY_DUEL);
    }

    public panCameraTo(pos: Vector, duration: number): void {
        this.sendCameraFrameEvent({ x: pos.x, y: pos.y, z: pos.z, duration });
    }

    public issueInternalOrder(fn: () => void): void {
        this.issuingInternalOrder = true;
        try {
            fn();
        } finally {
            this.issuingInternalOrder = false;
        }
    }

    public setFortressOptionInPrep(key: SlFortressOptionKey, value: number | string | undefined): void {
        if (this.phase !== "PREP" || this.duel.stage !== "fortress") return;
        const f = this.settings.fortress;
        if (key === "resetDefaults") {
            this.settings.fortress = defaultFortressSettings(f.difficulty);
        } else if (key === "difficulty" && (value === "base" || value === "mega")) {
            const diffCfg = SL_ENCOUNTERS.fortress[value];
            f.difficulty = value;
            f.ourHeartHp = diffCfg.our_heart_hp;
            f.enemyHeartHp = diffCfg.enemy_heart_hp;
            f.missPenalty = diffCfg.miss_penalty;
            f.fallbackWaveSec = diffCfg.fallback_wave_sec;
        } else if (key === "heroPower" && (value === "early" || value === "late")) {
            f.heroPower = value;
        } else if (typeof value === "number") {
            if (key === "streakT1") f.streakT1 = value;
            else if (key === "streakT2") f.streakT2 = value;
            else if (key === "streakT3") f.streakT3 = value;
            else if (key === "tierDmg1") f.tierDmg1 = value;
            else if (key === "tierDmg2") f.tierDmg2 = value;
            else if (key === "tierDmg3") f.tierDmg3 = value;
            else if (key === "ourHeartHp") f.ourHeartHp = value;
            else if (key === "enemyHeartHp") f.enemyHeartHp = value;
            else if (key === "missPenalty") f.missPenalty = value;
            else if (key === "fallbackWaveSec") f.fallbackWaveSec = value;
            else if (key === "cleanupAllyMult") f.cleanupAllyMult = value;
        }
        this.rebuildPrepArena(false);
        this.publishAllImmediate();
    }

    private startField(): void {
        const stage = this.duel.stage;
        if (stage === "arena") return;
        const cmd = this.actors.getActiveUnit("commander");
        if (!cmd || !cmd.IsAlive()) return;
        cmd.Stop();
        FindClearSpaceForUnit(cmd, fieldPoint(stage, SL_ARENA.stages[stage].commander), true);
        const now = GameRules.GetGameTime();
        this.phase = this.duel.phase = "LIVE";
        this.duel.duelStartTime = now;
        this.duel.duelEndTime = 0;
        this.settings.pendingResetRequired = 1;
        this.setIdleHold("commander", false);
        this.fields.start(now, this.settings.seed);
        this.publishAllImmediate();
    }

    public finishField(win: boolean, reason: string, at: number): void {
        if (this.phase !== "LIVE") return;
        this.phase = this.duel.phase = "RESULT";
        this.duel.duelEndTime = at;
        this.duel.winnerSide = win ? "commander" : "enemy";
        this.duel.endReason = reason;
        this.cancelAllTransientTimers();
        const cmd = this.stopFighter("commander");
        if (cmd) {
            ProjectileManager.ProjectileDodge(cmd);
            this.actors.clearTransientModifiers(cmd);
        }
        this.stamina.onFighterDeath("commander", at);
        this.forceSyncBothDisplayBars();
        this.publishAllImmediate();
        const f = this.duel.field;
        if (this.duel.stage === "fortress") {
            print(
                string.format(
                    "[StaminaLab][fortress] %s diff=%s power=%s time=%.2f wave=%d lh=%d deny=%d miss=%d bestStreak=%d ourHeart=%d/%d enemyHeart=%d/%d",
                    reason,
                    this.settings.fortress.difficulty,
                    this.settings.fortress.heroPower,
                    at - this.duel.duelStartTime,
                    f.wave,
                    f.lastHits,
                    f.denies,
                    f.misses,
                    f.bestStreak,
                    f.ourHeartHp,
                    f.ourHeartMaxHp,
                    f.enemyHeartHp,
                    f.enemyHeartMaxHp,
                ),
            );
        } else {
            print(
                string.format(
                    "[StaminaLab][%s] %s time=%.2f wave=%d kills=%d",
                    this.duel.stage,
                    reason,
                    at - this.duel.duelStartTime,
                    f.wave,
                    f.kills,
                ),
            );
        }
    }

    public isInfiniteHp(): boolean {
        return this.settings.infiniteHp === 1;
    }

    public getActiveUnit(side: SlSide): CDOTA_BaseNPC | undefined {
        return this.actors.getActiveUnit(side);
    }

    public getLastAcceptedRequestId(): number {
        return this.lastAcceptedRequestId;
    }

    public setLastAcceptedRequestId(requestId: number): void {
        this.lastAcceptedRequestId = requestId;
        this.settings.lastAcceptedRequestId = requestId;
        this.markDirty(DIRTY_SETTINGS);
    }

    public getSettings(): SlSettingsState {
        return this.settings;
    }

    public getTacticalCooldownReadyAt(): number {
        return this.duel.tacticalCooldownReadyAt;
    }

    public setTacticalCooldownReadyAt(readyAt: number): void {
        this.duel.tacticalCooldownReadyAt = readyAt;
        this.markDirty(DIRTY_DUEL);
    }

    public clearRejection(): void {
        if (this.settings.rejection !== null) {
            this.settings.rejection = null;
            this.markDirty(DIRTY_SETTINGS);
        }
    }

    public recordRejection(requestId: number, op: string, code: string, message: string): void {
        this.settings.rejection = {
            requestId,
            op,
            code,
            message,
            gameTime: GameRules.GetGameTime(),
        };
        this.markDirty(DIRTY_SETTINGS);
        this.flushDirtyNetTables();
    }

    public handleHandshake(): void {
        if (!this.booted) return;
        this.forceSyncBothDisplayBars();
        this.publishAllImmediate();
        this.actors.selectCommanderForPlayer(false);
    }

    public nextImpactSerial(): number {
        this.impactSerialCounter += 1;
        return this.impactSerialCounter;
    }

    public settleDueDeadlines(now: number): void {
        this.stamina.settleAllDue(now);
    }

    public consumePendingOrdinaryTrace(attacker: SlSide, defender: SlSide): PendingOrdinaryImpactTrace | undefined {
        // The ordinary property and filter execute on a synchronous native hit. Drop
        // unmatched labels at record retirement. Never use these labels for mitigation.
        const label = this.annotations[attacker];
        this.annotations[attacker] = undefined;
        return label?.defenderSide === defender ? label : undefined;
    }

    public recordUnknownSource(
        attackerSide: SlSide | undefined,
        victimSide: SlSide | undefined,
        damage: number,
        inflictorIdx: EntityIndex | undefined,
        now: number,
    ): void {
        this.summary.unknownSourceCount += 1;
        let inflictorName = "none";
        if (inflictorIdx !== undefined) {
            const ent = EntIndexToHScript(inflictorIdx) as CDOTABaseAbility | undefined;
            if (ent !== undefined && !ent.IsNull()) {
                inflictorName = ent.GetAbilityName();
            }
        }
        print(
            "[StaminaLab][WARN] Rejected unknown damage source: inflictor=" +
                inflictorName +
                " dmg=" +
                tostring(damage) +
                " at=" +
                tostring(now),
        );
        if (attackerSide !== undefined && victimSide !== undefined) {
            this.summary.lastImpact = {
                serial: this.nextImpactSerial(),
                gameTime: now,
                attackerSide,
                defenderSide: victimSide,
                origin: "unknown",
                outcome: "normal",
                forced: 0,
                rawDamage: damage,
                postDefenseDamage: damage,
                filterInputDamage: 0,
                staminaBlocked: 0,
                staminaExtraErosion: 0,
                staminaSpent: 0,
                hpOwed: 0,
                actualHpLost: 0,
                hpCarryAfter: this.stamina.getFighter(victimSide).hpCarry,
                staminaAfter: this.stamina.getFighter(victimSide).current,
                barBroken: 0,
                recoveryOpened: 0,
                note: "rejected_unknown:" + inflictorName,
            };
        }
        this.markDirty(DIRTY_SUMMARY);
    }

    public recordFilterTotalsAndTrace(
        victimSide: SlSide,
        hpLost: number,
        hpOwed: number,
        blocked: number,
        extraErosion: number,
        trace: SlLastImpactTrace,
    ): void {
        const totals = this.summary[victimSide];
        totals.actualHpLost += hpLost;
        totals.potentialHpOwed += hpOwed;
        totals.staminaAbsorbed += blocked;
        totals.staminaExtraErosion += extraErosion;
        this.summary.lastImpact = trace;
        if (trace.origin === "ordinary_attack" && trace.outcome === "normal" &&
            this.settings[trace.attackerSide].form === "melee" && !trace.barBroken) {
            const target = this.getActiveUnit(victimSide);
            const source = this.getActiveUnit(trace.attackerSide);
            if (target && source) this.presentation.hit(victimSide, target, source, trace.gameTime);
        }
        this.markDirty(DIRTY_SUMMARY | (victimSide === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
    }

    // ---- SlDemoControlsHost implementation ----

    public applyPresetInPrep(preset: SlPresetId): void {
        this.loadPresetIntoSettings(preset);
        this.rebuildPrepArena(false);
        this.publishAllImmediate();
    }

    public previewWalkInPrep(): void {
        if (this.phase !== "PREP") return;
        const commander = this.actors.getActiveUnit("commander");
        const enemy = this.actors.getActiveUnit("enemy");
        if (!commander || !enemy || !commander.IsAlive() || !enemy.IsAlive()) return;

        // Mirror one lap on each side using the court's spawn spacing, with room for both hulls.
        const west = this.actors.getAnchorPos("west");
        const east = this.actors.getAnchorPos("east");
        const court = SL_ARENA.court;
        const margin = math.max(commander.GetHullRadius(), enemy.GetHullRadius());
        const span = math.min(
            (east.x - west.x) / 2,
            west.x - court.minX - margin, court.maxX - east.x - margin,
            court.maxY - math.max(west.y, east.y) - margin,
        );
        if (span <= 0) return;

        // The first move replaces any previous path. The last leg returns facing the opponent.
        // Activating a form, starting combat or rebuilding PREP stops and reanchors both units.
        const lap = (unit: CDOTA_BaseNPC, home: Vector, offset: number) => {
            const id = unit.entindex();
            const move = (x: number, y: number, queue: boolean) => ExecuteOrderFromTable({
                UnitIndex: id, OrderType: UnitOrder.MOVE_TO_POSITION, Position: Vector(x, y, home.z), Queue: queue,
            });
            move(home.x, home.y + span, false);
            move(home.x + offset, home.y + span, true);
            move(home.x + offset, home.y, true);
            move(home.x, home.y, true);
        };
        this.issuingInternalOrder = true;
        try {
            lap(commander, west, -span);
            lap(enemy, east, span);
        } finally {
            this.issuingInternalOrder = false;
        }
    }

    // Only the adapter maps the two lab slots to stable stream keys. The proc engine accepts any unit.
    private bindDefense(side: SlSide, unit: CDOTA_BaseNPC): void {
        const salt = side === "commander" ? SL_COMBAT.rng.commanderStreamSalt : SL_COMBAT.rng.enemyStreamSalt;
        UnitStateSoA.defenseByEnt[unit.entindex()] = createUnitDefense(this.settings[side], this.settings.seed, salt);
    }

    public startDuel(): void {
        if (this.phase !== "PREP") {
            return;
        }
        if (this.duel.stage !== "arena") {
            this.startField();
            return;
        }
        this.ensureBootedInPrep(false);
        const now = GameRules.GetGameTime();

        this.cancelAllTransientTimers();
        this.clearRecordMaps();
        this.annotations = {};
        this.singleAttackPending.commander = false;
        this.singleAttackPending.enemy = false;
        this.deflectSlows = {};
        this.stunDeadlineBySide.commander = 0;
        this.stunDeadlineBySide.enemy = 0;
        this.silenceDeadlineBySide.commander = 0;
        this.silenceDeadlineBySide.enemy = 0;
        this.resetObservedRates();
        this.resetSummary();

        this.stamina.resetDuel(
            this.epoch,
            now,
            {
                enrolled: this.settings.commander.poolEnabled === 1,
                maxHp: SL_COMBAT.units.baseHp,
                baseCapacityPct: this.settings.staminaBasePct,
            },
            {
                enrolled: this.settings.enemy.poolEnabled === 1,
                maxHp: SL_COMBAT.units.baseHp,
                baseCapacityPct: this.settings.staminaBasePct,
            },
        );
        this.guard.resetDuel();
        this.presentation.resetForDuel(this.actors.getAllLiveUnits());

        const pair = this.actors.activatePair(
            this.settings.commander.form,
            this.settings.enemy.form,
            this.settings.commander,
            this.settings.enemy,
            this.nextDisplayRev(),
        );
        this.bindDefense("commander", pair.commander);
        this.bindDefense("enemy", pair.enemy);
        this.refreshSideStats("commander");
        this.refreshSideStats("enemy");

        this.phase = "LIVE";
        this.exchange.start(pair.commander, pair.enemy);
        this.settings.pendingResetRequired = 1;
        this.duel.phase = "LIVE";
        this.duel.duelStartTime = now;
        this.duel.duelEndTime = 0;
        this.duel.winnerSide = "";
        this.duel.endReason = "";
        this.duel.bannerCode = "";
        this.duel.bannerText = "";
        this.duel.bannerTime = 0;
        this.duel.tacticalCooldownReadyAt = 0;
        this.duel.capacityExhaustedReason = "";
        this.duel.commanderEntIndex = uEntIdx(pair.commander);
        this.duel.enemyEntIndex = uEntIdx(pair.enemy);

        this.forceSyncBothDisplayBars();

        if (this.settings.calibrationHold === 1) {
            this.setIdleHold("commander", true);
            this.setIdleHold("enemy", true);
        } else {
            this.setIdleHold("enemy", false);
            this.issueAutoAttack("enemy");
            this.setIdleHold("commander", false);
            this.issueAutoAttack("commander");
        }

        this.publishAllImmediate();
    }

    public beginResetTransaction(target: "prep" | "replay"): void {
        // §6.4 #1: Close admission & increment epoch BEFORE cancelling work
        const wasLive = this.phase === "LIVE";
        this.phase = "RESETTING";
        if (this.duel.stage !== "arena") this.fields.stop(true);
        else if (wasLive) this.logDuelEnd(target);
        this.pendingResetTarget = target;
        this.epoch += 1;
        this.duel.phase = "RESETTING";
        this.duel.epoch = this.epoch;
        this.settings.epoch = this.epoch;

        this.cancelAllTransientTimers();
        this.annotations = {};
        this.singleAttackPending.commander = false;
        this.singleAttackPending.enemy = false;

        // §6.4 #2: Stop both bodies, disjoint native projectiles, retire live attack records
        const cmd = this.actors.getActiveUnit("commander");
        const ene = this.actors.getActiveUnit("enemy");
        if (cmd !== undefined) {
            cmd.Stop();
            cmd.SetIdleAcquire(false);
            ProjectileManager.ProjectileDodge(cmd);
        }
        if (ene !== undefined) {
            ene.Stop();
            ene.SetIdleAcquire(false);
            ProjectileManager.ProjectileDodge(ene);
        }
        this.retireAllLiveRecords();

        // §6.4 #3: Clear state particles & sounds first
        this.presentation.resetForDuel(this.actors.getAllLiveUnits());
        this.guard.clearClashHistory();
        this.publishAllImmediate();

        if (this.retiredRecordCount === 0) {
            this.completeResetTransaction();
            return;
        }

        // Remain closed until native impacts are retired. A time delay cannot
        // distinguish a pending engine projectile from a new swing on the reused body.
    }

    public setSelectedSide(side: SlSide): void {
        if (this.settings.selectedSide === side) {
            return;
        }
        this.settings.selectedSide = side;
        this.markDirty(DIRTY_SETTINGS);
    }

    public setFormInPrep(side: SlSide, form: SlForm): void {
        if (this.settings[side].form === form) {
            return;
        }
        this.settings[side].form = form;
        this.rebuildPrepArena(false);
        this.publishAllImmediate();
    }

    public setAttackSpeed(side: SlSide, speed: number): void {
        this.settings[side].requestedAttackSpeed = speed;
        this.refreshSideStats(side);
        this.markDirty(DIRTY_SETTINGS | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
    }

    public setAttackDamage(side: SlSide, dmg: number): void {
        this.settings[side].attackDamage = dmg;
        this.refreshSideStats(side);
        this.markDirty(DIRTY_SETTINGS | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
    }

    public setStaminaBasePctInPrep(pct: number): void {
        this.settings.staminaBasePct = pct;
        this.rebuildPrepArena(false);
        this.publishAllImmediate();
    }

    public setPoolEnabledInPrep(side: SlSide, enabled: 0 | 1): void {
        this.settings[side].poolEnabled = enabled;
        this.rebuildPrepArena(false);
        this.publishAllImmediate();
    }

    public setInfiniteHp(enabled: 0 | 1): void {
        if (this.settings.infiniteHp === enabled) {
            return;
        }
        this.settings.infiniteHp = enabled;
        // §2.3: Clear carry on infinite-HP mode change
        this.stamina.clearAllHpCarry();
        this.markDirty(DIRTY_SETTINGS | DIRTY_P0 | DIRTY_ENEMY);
    }

    public setSeedInPrep(seed: number): void {
        this.settings.seed = seed;
        // The next deployment initializes each independent stream with this seed.
        this.markDirty(DIRTY_SETTINGS);
    }

    public setChance(side: SlSide, key: SlChanceKey, value: number): void {
        const s = this.settings[side];
        if (key === "guard") s.guardPct = value;
        else s.deflectPct = value;
        this.commitChances(side);
    }

    public resetBornChances(side: SlSide): void {
        const born =
            side === "commander" ? SL_COMBAT.defense.commanderBorn : SL_COMBAT.defense.enemyBorn;
        const s = this.settings[side];
        s.guardPct = born.guardPct;
        s.deflectPct = born.deflectPct;
        this.commitChances(side);
    }

    private commitChances(side: SlSide): void {
        const s = this.settings[side];
        const attributes = UnitStateSoA.defenseByEnt[uEntIdx(this.actors.getActiveUnit(side))];
        if (attributes) commitDefenseChances(attributes, s);
        s.chanceRemainingPct = s.chanceCapPct - s.guardPct - s.deflectPct;
        this.markDirty(DIRTY_SETTINGS);
    }

    public armForcedDefense(side: SlSide, mode: SlForcedDefenseMode): void {
        this.settings[side].forcedNext = mode;
        this.markDirty(DIRTY_SETTINGS);
    }

    public setLockGuard(side: SlSide, enabled: 0 | 1): void {
        this.settings[side].lockGuard = enabled;
        this.markDirty(DIRTY_SETTINGS);
    }

    public issueSingleAttack(attackerSide: SlSide): string | undefined {
        if (this.phase !== "LIVE" || this.settings.calibrationHold !== 1) return "sl_rej_invalid_phase";
        const attacker = this.actors.getActiveUnit(attackerSide);
        const target = this.actors.getActiveUnit(otherSide(attackerSide));
        if (attacker === undefined || target === undefined || !attacker.IsAlive() || !target.IsAlive()) {
            return "sl_rej_invalid_phase";
        }
        if (
            attacker.IsStunned() ||
            attacker.IsHexed() ||
            attacker.IsNightmared() ||
            attacker.IsDisarmed()
        ) {
            return "sl_rej_cannot_attack";
        }
        this.singleAttackPending[attackerSide] = true;
        this.setIdleHold(attackerSide, false);
        this.issueAttackOrder(attacker, target);
        return undefined;
    }

    public resumeAutoDuel(): void {
        this.settings.calibrationHold = 0;
        this.singleAttackPending.commander = false;
        this.singleAttackPending.enemy = false;
        this.singleStopToken.commander += 1;
        this.singleStopToken.enemy += 1;
        this.setIdleHold("commander", false);
        this.setIdleHold("enemy", false);
        this.issueAutoAttack("commander");
        this.issueAutoAttack("enemy");
        this.markDirty(DIRTY_SETTINGS);
    }

    public executeTacticalAction(action: SlTacticalActionId, now: number): void {
        this.settleDueDeadlines(now);
        if (this.phase !== "LIVE") {
            return;
        }
        if (action === "interrupt") {
            this.applyControlDebuff("enemy", "commander", "stun", SL_COMBAT.tactical.stunDurationSec, now);
            return;
        }
        if (action === "suppress") {
            this.applyControlDebuff("enemy", "commander", "silence", SL_COMBAT.tactical.silenceDurationSec, now);
            return;
        }
        this.emitScopedDamage(
            "commander",
            "enemy",
            SL_COMBAT.tactical.spellDamage,
            DamageTypes.MAGICAL,
            "tactical_spell",
            1.0,
            true,
        );
    }

    public executeDiagAction(side: SlSide, action: SlDiagActionId, now: number): string | undefined {
        this.settleDueDeadlines(now);
        if (this.phase !== "LIVE") {
            return "sl_rej_invalid_phase";
        }
        const opponent = otherSide(side);
        if (action === "direct_magic") {
            this.emitScopedDamage(opponent, side, SL_COMBAT.diagnostics.directMagicDamage, DamageTypes.MAGICAL, "diag_magic", 1.0, true);
            return undefined;
        }
        if (action === "tagged_physical") {
            this.emitScopedDamage(opponent, side, SL_COMBAT.diagnostics.taggedPhysicalDamage, DamageTypes.PHYSICAL, "diag_physical", 1.0, false);
            return undefined;
        }
        if (action === "dot_sequence") {
            this.startDotSequence(opponent, side);
            return undefined;
        }
        if (action === "grant_universal" || action === "grant_physical" || action === "grant_magical") {
            const f = this.stamina.getFighter(side);
            if (!f.enrolled) return "sl_rej_unenrolled";
            if (f.state !== "GUARDING" && f.state !== "RECOVERING") return "sl_rej_exposed";
            const shieldType: SlShieldType =
                action === "grant_universal" ? "universal" : action === "grant_physical" ? "physical" : "magical";
            const req = f.capacity * (SL_COMBAT.diagnostics.shieldGrantPct / 100);
            const res = this.stamina.grant(side, req, shieldType, now);
            if (!res.accepted) return res.rejectCode ?? "sl_rej_exposed";
            this.summary[side].staminaGranted += res.actualGranted;
            this.markDirty(DIRTY_SUMMARY | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            return undefined;
        }
        if (action === "steal_stamina") {
            const donor = this.stamina.getFighter(opponent);
            const receiver = this.stamina.getFighter(side);
            if (!donor.enrolled || !receiver.enrolled) return "sl_rej_unenrolled";
            if ((donor.state !== "GUARDING" && donor.state !== "RECOVERING") || (receiver.state !== "GUARDING" && receiver.state !== "RECOVERING")) {
                return "sl_rej_exposed";
            }
            const req = donor.capacity * (SL_COMBAT.diagnostics.shieldStealPct / 100);
            const res = this.stamina.transfer(opponent, side, req, now);
            if (!res.accepted) return res.rejectCode ?? "sl_rej_invalid_range";
            this.summary[opponent].staminaStolenOut += res.moved;
            this.summary[side].staminaStolenIn += res.moved;
            this.markDirty(DIRTY_SUMMARY | DIRTY_P0 | DIRTY_ENEMY);
            return undefined;
        }
        return this.executeValidatedFullDrain(side, now);
    }

    public setDiagOnHit(side: SlSide, enabled: 0 | 1): void {
        this.settings[side].diagOnHitEnabled = enabled;
        this.markDirty(DIRTY_SETTINGS);
    }

    public executeCalProbe(side: SlSide, probe: SlCalProbeId, now: number): string | undefined {
        this.settleDueDeadlines(now);
        const opponent = otherSide(side);
        if (probe === "mr_20") {
            this.settings[side].calMagicResistPct = SL_COMBAT.diagnostics.magicResProbePct;
            this.refreshSideStats(side);
            this.markDirty(DIRTY_SETTINGS | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            return undefined;
        }
        if (probe === "mr_0") {
            this.settings[side].calMagicResistPct = 0;
            this.refreshSideStats(side);
            this.markDirty(DIRTY_SETTINGS | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            return undefined;
        }
        if (probe === "armor_10") {
            this.settings[side].calArmor = SL_COMBAT.diagnostics.armorProbeValue;
            this.refreshSideStats(side);
            this.markDirty(DIRTY_SETTINGS | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            return undefined;
        }
        if (probe === "armor_0") {
            this.settings[side].calArmor = 0;
            this.refreshSideStats(side);
            this.markDirty(DIRTY_SETTINGS | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            return undefined;
        }
        if (probe === "rem_10") {
            const res = this.stamina.setCalibrationBalance(side, SL_COMBAT.diagnostics.balanceRemPoints, now);
            return res.ok ? undefined : res.rejectCode ?? "sl_rej_not_fresh_bar";
        }
        if (probe === "exact_half") {
            const f = this.stamina.getFighter(side);
            if (!f.enrolled) return "sl_rej_unenrolled";
            const halfTarget = f.capacity * (SL_COMBAT.diagnostics.balanceHalfPct / 100);
            const res = this.stamina.setCalibrationBalance(side, halfTarget, now);
            return res.ok ? undefined : res.rejectCode ?? "sl_rej_not_fresh_bar";
        }
        if (probe === "drain_10") {
            const f = this.stamina.getFighter(side);
            if (!f.enrolled) return "sl_rej_unenrolled";
            if (f.state !== "GUARDING" && f.state !== "RECOVERING") return "sl_rej_exposed";
            const res = this.stamina.drain(side, SL_COMBAT.diagnostics.drainSmallPoints, now);
            this.summary[side].explicitDrains += res.actualDrained;
            this.markDirty(DIRTY_SUMMARY | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            return undefined;
        }
        if (probe === "drain_all") {
            return this.executeValidatedFullDrain(side, now);
        }
        if (probe === "magic_100") {
            this.emitScopedDamage(opponent, side, SL_COMBAT.diagnostics.directMagicDamage, DamageTypes.MAGICAL, "cal_magic", 1.0, true);
            return undefined;
        }
        if (probe === "scale_1_5") {
            this.emitScopedDamage(
                opponent,
                side,
                SL_COMBAT.diagnostics.scaleProbeDamage,
                DamageTypes.MAGICAL,
                "cal_scaled_magic",
                SL_COMBAT.diagnostics.scaleProbeMultiplier,
                true,
            );
            return undefined;
        }
        if (probe === "phys_supplement") {
            this.emitScopedDamage(opponent, side, SL_COMBAT.diagnostics.taggedPhysicalDamage, DamageTypes.PHYSICAL, "cal_physical", 1.0, false);
            return undefined;
        }
        if (probe === "cal_stun") {
            this.applyControlDebuff(side, opponent, "stun", SL_COMBAT.tactical.stunDurationSec, now);
            return undefined;
        }
        this.applyControlDebuff(side, opponent, "silence", SL_COMBAT.tactical.silenceDurationSec, now);
        return undefined;
    }

    public setReducedEffects(enabled: 0 | 1): void {
        this.settings.reducedEffects = enabled;
        this.presentation.setOptions(enabled === 1, this.settings.voiceEnabled === 1);
        this.markDirty(DIRTY_SETTINGS);
    }

    public setVoiceEnabled(enabled: 0 | 1): void {
        this.settings.voiceEnabled = enabled;
        this.presentation.setOptions(this.settings.reducedEffects === 1, enabled === 1);
        this.markDirty(DIRTY_SETTINGS);
    }

    // ---- Internal lifecycle, hooks, combat & NetTable publishing ----

    private initDefaultState(): void {
        const opening = SL_PRESETS[SL_DEFAULTS.openingPreset];
        this.settings = {
            epoch: this.epoch,
            rev: 0,
            lastAcceptedRequestId: 0,
            preset: opening.id,
            selectedSide: SL_DEFAULTS.selectedSide,
            staminaBasePct: opening.staminaBasePct,
            infiniteHp: opening.infiniteHp ? 1 : 0,
            seed: SL_COMBAT.rng.defaultSeed,
            calibrationHold: opening.calibrationHold ? 1 : 0,
            reducedEffects: SL_PRESENTATION.defaults.reducedEffects ? 1 : 0,
            voiceEnabled: SL_PRESENTATION.defaults.voiceEnabled ? 1 : 0,
            pendingResetRequired: 0,
            commander: makeSideSettings(
                opening.commanderForm,
                opening.commanderAttackDamage,
                opening.commanderAttackSpeed,
                opening.commanderPoolEnabled,
                opening.commanderGuardPct,
                opening.commanderDeflectPct,
                SL_COMBAT.defense.commanderTotalChanceCapPct,
            ),
            enemy: makeSideSettings(
                opening.enemyForm,
                opening.enemyAttackDamage,
                opening.enemyAttackSpeed,
                opening.enemyPoolEnabled,
                opening.enemyGuardPct,
                opening.enemyDeflectPct,
                SL_COMBAT.defense.enemyTotalChanceCapPct,
            ),
            fortress: defaultFortressSettings("base"),
            rejection: null,
        };
        this.duel = {
            stage: "arena",
            field: freshProgress("arena", this.settings.fortress),
            epoch: this.epoch,
            rev: 0,
            phase: "PREP",
            gameTime: 0,
            duelStartTime: 0,
            duelEndTime: 0,
            winnerSide: "",
            endReason: "",
            bannerCode: "",
            bannerText: "",
            bannerTime: 0,
            tacticalCooldownReadyAt: 0,
            tacticalCooldownDuration: SL_COMBAT.tactical.sharedCooldownSec,
            capacityExhaustedReason: "",
            commanderEntIndex: -1,
            enemyEntIndex: -1,
        };
        this.summary = {
            epoch: this.epoch,
            rev: 0,
            clashMatches: 0,
            clashVisualsRendered: 0,
            clashAudioPlayed: 0,
            unknownSourceCount: 0,
            lastImpact: null,
            lastClash: null,
            commander: makeEmptyTotals(),
            enemy: makeEmptyTotals(),
        };
        this.presentation.setOptions(
            this.settings.reducedEffects === 1,
            this.settings.voiceEnabled === 1,
        );
    }

    private loadPresetIntoSettings(presetId: SlPresetId): void {
        const p = SL_PRESETS[presetId];
        this.settings.preset = p.id;
        this.settings.staminaBasePct = p.staminaBasePct;
        this.settings.infiniteHp = p.infiniteHp ? 1 : 0;
        this.settings.calibrationHold = p.calibrationHold ? 1 : 0;
        this.settings.commander = makeSideSettings(
            p.commanderForm,
            p.commanderAttackDamage,
            p.commanderAttackSpeed,
            p.commanderPoolEnabled,
            p.commanderGuardPct,
            p.commanderDeflectPct,
            SL_COMBAT.defense.commanderTotalChanceCapPct,
        );
        this.settings.enemy = makeSideSettings(
            p.enemyForm,
            p.enemyAttackDamage,
            p.enemyAttackSpeed,
            p.enemyPoolEnabled,
            p.enemyGuardPct,
            p.enemyDeflectPct,
            SL_COMBAT.defense.enemyTotalChanceCapPct,
        );
    }

    private configureGameRulesAndMode(): void {
        const mode = GameRules.GetGameModeEntity();
        GameRules.SetCustomGameTeamMaxPlayers(DotaTeam.GOODGUYS, 1);
        GameRules.SetCustomGameTeamMaxPlayers(DotaTeam.BADGUYS, 0);
        GameRules.EnableCustomGameSetupAutoLaunch(true);
        GameRules.SetCustomGameSetupAutoLaunchDelay(0.2);
        GameRules.SetHeroSelectionTime(0);
        GameRules.SetPreGameTime(0.35);
        GameRules.SetStrategyTime(0);
        GameRules.SetShowcaseTime(0);
        GameRules.SetPostGameTime(60);
        GameRules.SetStartingGold(0);
        GameRules.SetGoldPerTick(0);
        GameRules.SetHeroRespawnEnabled(false);
        GameRules.SetSameHeroSelectionEnabled(true);
        GameRules.SetCreepSpawningEnabled(false);
        GameRules.SetTimeOfDay(0.5);

        mode.SetCustomGameForceHero(SL_ARENA.ownershipHero);
        mode.SetMaximumAttackSpeed(SL_COMBAT.attackSpeed.maxTotal);
        mode.SetMinimumAttackSpeed(SL_COMBAT.attackSpeed.engineFloor);
        mode.SetCameraDistanceOverride(SL_ARENA.cameraDistanceOverride);
        mode.SetFogOfWarDisabled(true);
        mode.SetUnseenFogOfWarEnabled(false);
        mode.SetDaynightCycleDisabled(true);
        mode.SetBuybackEnabled(false);
        mode.SetLoseGoldOnDeath(false);
        mode.SetGoldSoundDisabled(true);
        mode.SetFreeCourierModeEnabled(false);
        mode.SetGiveFreeTPOnDeath(false);
        mode.SetNeutralStashEnabled(false);
        mode.SetStashPurchasingDisabled(true);
        mode.SetCanSellAnywhere(false);
        mode.SetRecommendedItemsDisabled(true);
        mode.SetStickyItemDisabled(true);
        mode.SetInnateMeleeDamageBlockAmount(0);
        mode.SetInnateMeleeDamageBlockPercent(0);
        mode.SetInnateMeleeDamageBlockPerLevelAmount(0);
        mode.SetUseDefaultDOTARuneSpawnLogic(false);
        mode.SetKillingSpreeAnnouncerDisabled(true);
        mode.SetDeathOverlayDisabled(true);
        mode.SetDeathTipsDisabled(true);
        mode.SetPauseEnabled(true);
    }

    private registerFiltersOnce(): void {
        const mode = GameRules.GetGameModeEntity();
        if (this.filtersRegistered) {
            mode.ClearDamageFilter();
            mode.ClearExecuteOrderFilter();
        }
        mode.SetDamageFilter((ev) => this.duel.stage === "arena"
            ? handleLabDamageFilter(this, ev) : this.filterFieldDamage(ev), this);
        mode.SetExecuteOrderFilter((ev) => this.onExecuteOrderFilter(ev), this);
        if (!this.filtersRegistered) {
            mode.SetModifyGoldFilter(() => false, this);
            mode.SetModifyExperienceFilter(() => false, this);
            this.filtersRegistered = true;
        }
    }

    private registerListeners(): void {
        for (let i = 0; i < this.gameEventListenerIds.length; i++) {
            StopListeningToGameEvent(this.gameEventListenerIds[i]);
        }
        this.gameEventListenerIds = [];
        if (this.controlListenerId !== undefined) {
            CustomGameEventManager.UnregisterListener(this.controlListenerId);
            this.controlListenerId = undefined;
        }

        this.gameEventListenerIds.push(
            ListenToGameEvent("game_rules_state_change", () => this.onGameStateChanged(), undefined),
            ListenToGameEvent("npc_spawned", (ev) => this.onNpcSpawned(ev), undefined),
            ListenToGameEvent("entity_killed", (ev) => this.onEntityKilled(ev), undefined),
            ListenToGameEvent("player_connect_full", () => this.onPlayerReconnected(), undefined),
            ListenToGameEvent("player_reconnected", () => this.onPlayerReconnected(), undefined),
        );
        this.controlListenerId = CustomGameEventManager.RegisterListener("sl_control", (_idx, ev) => {
            if (!this.booted) return;
            handleLabControlEvent(this, ev as unknown as SlControlPayload & { PlayerID?: PlayerID });
        });
    }

    private onGameStateChanged(): void {
        if (this.booted || this.bootScheduled || GameRules.State_Get() !== GameState.GAME_IN_PROGRESS) return;
        // Keep Dota's initial hero assignment and native camera transition
        // clear of custom unit creation, selection overrides and HUD focus.
        this.bootScheduled = true;
        GameRules.GetGameModeEntity().SetContextThink("SlDeployAfterSpawn", () => {
            this.bootScheduled = false;
            if (this.booted || GameRules.State_Get() !== GameState.GAME_IN_PROGRESS) return undefined;
            const hero = PlayerResource.GetSelectedHeroEntity(0);
            if (hero && !hero.IsNull()) {
                this.actors.resolveAnchors();
                this.actors.bindAndParkOwnershipHero(hero);
            }
            this.ensureBootedInPrep(true);
            print("[StaminaLab][stage] arena ready");
            return undefined;
        }, 0.3);
    }

    private sendCameraFrameEvent(payload: SlCameraFramePayload = {}): void {
        const player = PlayerResource.GetPlayer(0);
        if (player === undefined || player.IsNull()) {
            return;
        }
        CustomGameEventManager.Send_ServerToPlayer<SlCameraFramePayload>(
            player,
            "sl_camera_frame",
            payload,
        );
    }

    private onNpcSpawned(ev: NpcSpawnedEvent): void {
        if (!this.booted) return;
        const ent = EntIndexToHScript(ev.entindex) as CDOTA_BaseNPC | undefined;
        if (ent === undefined || ent.IsNull()) {
            return;
        }
        if (
            ent.IsRealHero() &&
            string.sub(ent.GetUnitName(), 1, 7) !== "npc_sl_" &&
            !this.actors.isKnownLabBody(ent)
        ) {
            this.actors.resolveAnchors();
            this.actors.bindAndParkOwnershipHero(ent);
            this.actors.selectCommanderForPlayer(true);
        }
    }

    private onPlayerReconnected(): void {
        if (!this.booted) return;
        // §6.4 #4: Reconnect resends state & reacquires Commander WITHOUT restarting the duel
        this.forceSyncBothDisplayBars();
        this.publishAllImmediate();
        this.actors.selectCommanderForPlayer(false);
    }

    private onEntityKilled(ev: EntityKilledEvent): void {
        if (this.phase !== "LIVE") {
            return;
        }
        if (this.duel.stage !== "arena") {
            this.fields.killed(ev.entindex_killed, ev.entindex_attacker, ev.entindex_inflictor);
            return;
        }
        const killedSide = UnitStateSoA.sideByEnt[ev.entindex_killed];
        if (killedSide === undefined || UnitStateSoA.isDuelist[ev.entindex_killed] !== true) {
            return;
        }
        const active = this.actors.getActiveUnit(killedSide);
        if (active === undefined || active.entindex() !== ev.entindex_killed) {
            return;
        }
        this.finishDuelByDeath(killedSide);
    }

    private ensureBootedInPrep(snapCamera: boolean): void {
        if (this.booted) {
            return;
        }
        this.booted = true;
        this.actors.resolveAnchors();
        this.rebuildPrepArena(snapCamera);
        this.publishAllImmediate();
    }

    private rebuildPrepArena(snapCamera: boolean): void {
        const now = GameRules.GetGameTime();
        const stage = this.duel.stage;
        if (stage === "fortress") {
            this.applyFortressCommanderSettings();
        }
        this.duel.field = freshProgress(stage, this.settings.fortress);
        this.phase = "PREP";
        this.duel.phase = "PREP";
        this.duel.duelStartTime = this.duel.duelEndTime = 0;
        this.duel.winnerSide = "";
        this.duel.endReason = "";
        this.duel.bannerCode = "";
        this.duel.bannerText = "";
        this.duel.bannerTime = 0;
        this.duel.tacticalCooldownReadyAt = 0;
        this.duel.capacityExhaustedReason = "";
        this.settings.pendingResetRequired = 0;

        this.cancelAllTransientTimers();
        this.clearRecordMaps();
        this.annotations = {};
        this.resetObservedRates();
        this.resetSummary();
        this.deflectSlows = {};
        this.stunDeadlineBySide.commander = 0;
        this.stunDeadlineBySide.enemy = 0;
        this.silenceDeadlineBySide.commander = 0;
        this.silenceDeadlineBySide.enemy = 0;

        const commanderMaxHp = this.resolveCommanderMaxHp(stage);
        this.stamina.resetDuel(
            this.epoch,
            now,
            {
                enrolled: this.settings.commander.poolEnabled === 1,
                maxHp: commanderMaxHp,
                baseCapacityPct: this.settings.staminaBasePct,
            },
            {
                enrolled: stage === "arena" && this.settings.enemy.poolEnabled === 1,
                maxHp: SL_COMBAT.units.baseHp,
                baseCapacityPct: this.settings.staminaBasePct,
            },
        );
        this.guard.resetDuel();
        this.presentation.resetForDuel(this.actors.getAllLiveUnits());

        if (stage !== "arena") {
            const at = fieldPoint(stage, SL_ARENA.stages[stage].commander);
            const cmd = this.actors.deployCommander(
                this.settings.commander,
                at,
                this.nextDisplayRev(),
                this.resolveCommanderOverrides(stage),
            );
            this.bindDefense("commander", cmd);
            this.duel.commanderEntIndex = uEntIdx(cmd);
            this.duel.enemyEntIndex = -1;
            this.refreshSideStats("commander");
            this.syncSideDisplayBar("commander", true);
            this.fields.prepare(stage, cmd, this.duel.field);
            this.actors.selectCommanderForPlayer(snapCamera);
            return;
        }
        const pair = this.actors.activatePair(
            this.settings.commander.form,
            this.settings.enemy.form,
            this.settings.commander,
            this.settings.enemy,
            this.nextDisplayRev(),
        );
        this.bindDefense("commander", pair.commander);
        this.bindDefense("enemy", pair.enemy);
        this.duel.commanderEntIndex = uEntIdx(pair.commander);
        this.duel.enemyEntIndex = uEntIdx(pair.enemy);

        this.refreshSideStats("commander");
        this.refreshSideStats("enemy");
        this.forceSyncBothDisplayBars();
        this.actors.selectCommanderForPlayer(snapCamera);
    }

    private completeResetTransaction(): void {
        this.clearRecordMaps();
        this.commitStage();

        // §5.1: Restore calibration defenses to 0, clear forced outcomes & lockGuard on reset
        this.settings.commander.calArmor = 0;
        this.settings.commander.calMagicResistPct = 0;
        this.settings.commander.forcedNext = "";
        this.settings.commander.lockGuard = 0;
        this.settings.enemy.calArmor = 0;
        this.settings.enemy.calMagicResistPct = 0;
        this.settings.enemy.forcedNext = "";
        this.settings.enemy.lockGuard = 0;
        this.settings.calibrationHold = this.settings.preset === "calibration" ? 1 : 0;

        this.rebuildPrepArena(false);
        if (this.pendingResetTarget === "replay") {
            this.startDuel();
        } else {
            this.publishAllImmediate();
        }
    }

    private stopFighter(side: SlSide): CDOTA_BaseNPC | undefined {
        this.singleAttackPending[side] = false;
        const unit = this.actors.getActiveUnit(side);
        if (unit !== undefined) {
            unit.Stop();
            unit.SetIdleAcquire(false);
        }
        this.presentation.clearSideSustained(side, unit);
        return unit;
    }

    private finishDuelByDeath(killedSide: SlSide): void {
        const now = GameRules.GetGameTime();
        const winner = otherSide(killedSide);

        // §6.4: Block further damage/orders BEFORE callbacks can re-enter
        this.phase = "RESULT";
        this.cancelAllTransientTimers();
        this.stamina.onFighterDeath(killedSide, now);
        this.stamina.onFighterDeath(winner, now);
        this.guard.clearClashHistory();
        // RESULT freezes the final published snapshot. Retire temporary slow badges with the effects.
        this.deflectSlows = {};
        this.updateSpeedSnapshot("commander");
        this.updateSpeedSnapshot("enemy");

        const cmd = this.stopFighter("commander");
        const ene = this.stopFighter("enemy");

        this.duel.phase = "RESULT";
        this.duel.duelEndTime = now;
        this.duel.winnerSide = winner;
        this.duel.endReason = "death";
        this.presentation.playVictory(winner, this.actors.getActiveUnit(winner), killedSide === "commander" ? cmd : ene);
        this.logDuelEnd("death");
        this.setBanner(
            winner === "commander" ? "sl_banner_win_commander" : "sl_banner_win_enemy",
            now,
        );
        this.forceSyncBothDisplayBars();
        this.publishAllImmediate();
    }

    private abortCapacityExhausted(reason: string): void {
        const now = GameRules.GetGameTime();
        print("[StaminaLab][ERROR] Capacity exhausted: " + reason);
        this.phase = "RESULT";
        this.cancelAllTransientTimers();
        this.stopFighter("commander");
        this.stopFighter("enemy");
        this.duel.phase = "RESULT";
        this.duel.duelEndTime = now;
        this.duel.winnerSide = "";
        this.duel.endReason = "capacity_exhausted";
        this.duel.capacityExhaustedReason = reason;
        this.publishAllImmediate();
    }

    private onExecuteOrderFilter(event: ExecuteOrderFilterEvent): boolean {
        if (this.issuingInternalOrder) {
            return true;
        }
        // Only a ground move for the current Commander is player-controlled in PREP.
        // A right-click replaces its preview path and cannot queue orders for combat.
        if (event.issuer_player_id_const === 0) {
            if (this.duel.stage === "arena") {
                if (this.phase !== "PREP" || event.order_type !== UnitOrder.MOVE_TO_POSITION) return false;
            } else if (this.phase !== "PREP" && this.phase !== "LIVE") return false;
            const commander = this.actors.getActiveUnit("commander");
            if (!commander || !commander.IsAlive()) return false;
            const id = commander.entindex();
            if (UnitStateSoA.isParked[id] || !event.units) return false;
            let selected = false;
            for (const [, idx] of pairs(event.units)) {
                if (idx !== id) return false;
                selected = true;
            }
            if (!selected) return false;
            if (this.duel.stage !== "arena") return this.fields.allowOrder(event);
            const court = SL_ARENA.court;
            const margin = commander.GetHullRadius();
            const { position_x: x, position_y: y } = event;
            if (!(typeof x === "number" && typeof y === "number" &&
                  x >= court.minX + margin && x <= court.maxX - margin &&
                  y >= court.minY + margin && y <= court.maxY - margin)) return false;
            event.position_z = SL_ARENA.floorZ;
            event.queue = 0;
            return true;
        }
        for (const [, uIdx] of pairs(event.units)) {
            if (this.actors.isParkedHero(uIdx) || UnitStateSoA.isParked[uIdx] === true) {
                return false;
            }
        }
        return true;
    }

    private buildRuntimeHooks(): SlLabRuntimeHooks {
        return {
            onAttackRecord: (attacker, target, record, noAttackCooldown) => {
                this.handleAttackRecord(attacker, target, record, noAttackCooldown);
            },
            onAttackReleased: (attacker, record) => {
                this.handleAttackReleased(attacker, record);
            },
            onAttackRecordDestroy: (attacker, record) => {
                this.handleAttackRecordDestroy(attacker, record);
            },
            onDeflectSlowRemoved: (unit, dyingMod) => {
                const side = UnitStateSoA.sideByEnt[uEntIdx(unit)];
                if (side === undefined || this.deflectSlows[side] !== dyingMod) return;
                this.deflectSlows[side] = undefined;
                this.presentation.clearSlow(side);
                this.updateSpeedSnapshot(side);
                if (this.phase === "LIVE") this.markDirty(side === "commander" ? DIRTY_P0 : DIRTY_ENEMY);
            },
            onMomentumRemoved: (unit, dyingMod) => {
                this.handleMomentumRemoved(unit, dyingMod);
            },
            onDefenderIncomingDamagePct: (
                defender,
                attacker,
                record,
                damageCategory,
                damage,
                originalDamage,
                damageFlags,
            ) => {
                return this.handleDefenderIncomingDamagePct(
                    defender,
                    attacker,
                    record,
                    damageCategory,
                    damage,
                    originalDamage,
                    damageFlags,
                );
            },
            onControlApplied: (target, kind, sourceName) => {
                this.handleControlApplied(target, kind, sourceName);
            },
            onControlEnded: (target, kind) => {
                this.handleControlEnded(target, kind);
            },
            onStateChanged: (target) => {
                this.handleStateChanged(target);
            },
            getUnitAttackSpeedDelta: (entIdx) => {
                const side = UnitStateSoA.sideByEnt[entIdx];
                if (side === undefined) {
                    return 0;
                }
                return this.settings[side].requestedAttackSpeed - 100; // Native base speed at zero attributes.
            },
            getUnitCalibrationArmor: (entIdx) => {
                const side = UnitStateSoA.sideByEnt[entIdx];
                return side !== undefined ? this.settings[side].calArmor : 0;
            },
            getUnitCalibrationMagicResPct: (entIdx) => {
                const side = UnitStateSoA.sideByEnt[entIdx];
                return side !== undefined ? this.settings[side].calMagicResistPct : 0;
            },
            getMomentumStatusResistPct: (entIdx) => {
                const side = UnitStateSoA.sideByEnt[entIdx];
                return side !== undefined ? this.guard.getStatusResistPct(side, GameRules.GetGameTime()) : 0;
            },
            isUnitIdleHold: (entIdx) => UnitStateSoA.idleHold[entIdx] === true,
            onFortressBoltHit: (target, location, extraData) => {
                this.fields.onBoltHit(target, location, extraData);
            },
        };
    }

    private buildStaminaCallbacks(): StaminaCallbacks {
        return {
            scaleBreakDuration: (side, baseDurationSec, now) => this.guard.scaleControlDuration(side, baseDurationSec, now),
            onBreak: (side, deadline, now) => {
                this.guard.clearClashHistory();
                this.deadlineToken[side] += 1;
                if (this.settings[side].forcedNext !== "") {
                    this.settings[side].forcedNext = "";
                    this.markDirty(DIRTY_SETTINGS);
                }
                this.summary[side].breaksTaken += 1;
                if (this.settings.calibrationHold === 1) {
                    print(string.format("[StaminaLab][break] %s start=%.3f duration=%.3f deadline=%.3f",
                        side, now, deadline - now, deadline));
                }
                const unit = this.actors.getActiveUnit(side);
                if (unit !== undefined && unit.IsAlive()) {
                    unit.RemoveModifierByName(SL_MODIFIER_NAMES.recovery);
                    const duration = deadline - now;
                    const expMod = unit.AddNewModifier(unit, undefined, SL_MODIFIER_NAMES.exposed, { duration });
                    if (expMod !== undefined && !expMod.IsNull()) {
                        // Override native debuff scaling. The bar deadline already includes Momentum.
                        expMod.SetDuration(duration, true);
                    }
                    this.presentation.playBreak(side, unit, now);
                }
                this.setBanner("sl_banner_break", now);
                this.markDirty(DIRTY_SUMMARY | DIRTY_DUEL | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            },
            onRecoveryOpened: (side, _barIndex, deadline, now) => {
                this.summary[side].recoveriesOpened += 1;
                const f = this.stamina.getFighter(side);
                const unit = this.actors.getActiveUnit(side);
                // If already hard-CC'd on entry, CombatStaminaEngine leaves state GUARDING and immediately calls onRecoveryCancelled
                if (f.state === "RECOVERING" && unit !== undefined && unit.IsAlive()) {
                    const recDur = math.max(0.05, deadline - now);
                    const recMod = unit.AddNewModifier(unit, undefined, SL_MODIFIER_NAMES.recovery, {
                        duration: recDur,
                    });
                    if (recMod !== undefined && !recMod.IsNull()) {
                        recMod.SetDuration(recDur, true);
                    }
                    this.presentation.startRally(side, unit, deadline - now, f.recoverySoftInterrupted);
                    this.setBanner("sl_banner_rally_open", now);
                }
                this.markDirty(DIRTY_SUMMARY | DIRTY_DUEL | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            },
            onRecoverySoft: (side, now) => {
                const unit = this.actors.getActiveUnit(side);
                if (unit !== undefined && unit.IsAlive()) {
                    this.presentation.updateRallySoft(side, unit);
                }
                this.setBanner("sl_banner_rally_soft", now);
                this.markDirty(DIRTY_DUEL | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            },
            onRecoveryCancelled: (side, reason, now) => {
                const unit = this.actors.getActiveUnit(side);
                if (unit !== undefined) {
                    unit.RemoveModifierByName(SL_MODIFIER_NAMES.recovery);
                }
                if (reason === "hard_cc" || reason === "break") {
                    this.summary[side].recoveriesCancelled += 1;
                }
                if (reason === "hard_cc") {
                    this.presentation.endRally(side, unit, "cancel");
                    this.setBanner("sl_banner_rally_cancel", now);
                } else {
                    this.presentation.endRally(side, unit, "silent");
                }
                this.markDirty(DIRTY_SUMMARY | DIRTY_DUEL | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            },
            onRecoveryResolved: (side, gained, wasSoft, now) => {
                const unit = this.actors.getActiveUnit(side);
                if (unit !== undefined) {
                    unit.RemoveModifierByName(SL_MODIFIER_NAMES.recovery);
                }
                this.summary[side].staminaRestored += gained;
                if (wasSoft) {
                    this.summary[side].recoveriesSoft += 1;
                } else {
                    this.summary[side].recoveriesFull += 1;
                }
                const restored = gained > 0 && unit !== undefined && !unit.IsNull() && unit.IsAlive();
                this.presentation.endRally(side, unit, restored ? "resolve" : "silent");
                if (restored) this.setBanner("sl_banner_rally_resolve", now);
                this.markDirty(DIRTY_SUMMARY | DIRTY_DUEL | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            },
            onRefill: (side, _newBarIndex, newCapacity, now) => {
                if (this.settings.calibrationHold === 1) {
                    print(string.format("[StaminaLab][refill] %s time=%.3f capacity=%.1f", side, now, newCapacity));
                }
                const unit = this.actors.getActiveUnit(side);
                if (unit !== undefined && unit.IsAlive()) {
                    unit.RemoveModifierByName(SL_MODIFIER_NAMES.exposed);
                    this.presentation.playReform(side, unit);
                }
                this.setBanner("sl_banner_reform", now);
                this.markDirty(DIRTY_DUEL | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
            },
            onStateDirty: (side, forceImmediate) => {
                this.syncSideDisplayBar(side, forceImmediate);
                this.markDirty(side === "commander" ? DIRTY_P0 : DIRTY_ENEMY);
            },
            scheduleDeadline: (side, epoch, deadlineSec) => {
                this.scheduleStaminaDeadline(side, epoch, deadlineSec);
            },
            getExistingControlFlags: (side, now) => {
                const unit = this.actors.getActiveUnit(side);
                if (unit === undefined || !unit.IsAlive()) {
                    return { hard: false, soft: false };
                }
                const hard = this.stunDeadlineBySide[side] > now || unit.IsStunned() || unit.IsHexed() || unit.IsNightmared();
                const soft =
                    unit.IsSilenced() || unit.IsRooted() || unit.IsDisarmed() || unit.IsMuted();
                return { hard, soft };
            },
        };
    }

    private handleAttackRecord(
        attacker: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC,
        record: number,
        noAttackCooldown: boolean,
    ): void {
        if (this.phase !== "LIVE" || noAttackCooldown) {
            return;
        }
        const attIdx = uEntIdx(attacker);
        const tgtIdx = uEntIdx(target);
        const attSide = UnitStateSoA.sideByEnt[attIdx];
        const tgtSide = UnitStateSoA.sideByEnt[tgtIdx];
        if (
            attSide === undefined ||
            tgtSide === undefined ||
            attSide === tgtSide ||
            UnitStateSoA.isDuelist[attIdx] !== true ||
            UnitStateSoA.isDuelist[tgtIdx] !== true ||
            UnitStateSoA.isParked[attIdx] === true ||
            UnitStateSoA.isParked[tgtIdx] === true
        ) {
            return;
        }
        let map = this.liveRecordsByAttacker[attIdx];
        if (map && map[record] !== undefined) return;
        if (this.liveRecordCountBySide[attSide] >= SL_COMBAT.pools.maxLiveRecordsPerSide) {
            this.abortCapacityExhausted("attack_record_pool_exhausted:" + attSide);
            return;
        }

        if (map === undefined) {
            map = {};
            this.liveRecordsByAttacker[attIdx] = map;
        }
        this.liveRecordCountBySide[attSide] += 1;
        map[record] = {
            epoch: this.epoch,
            serial: this.nextImpactSerial(),
            attackerSide: attSide,
            defenderSide: tgtSide,
            attackerEntIdx: attIdx,
            targetEntIdx: tgtIdx,
            record,
            retired: false,
            projectileReleased: false,
            resolved: false,
            modifierDeltaPct: 0,
        };
        this.exchange.open(attSide, record, attacker, target);
        this.summary[attSide].attackRecordsCreated += 1;
        this.markDirty(DIRTY_SUMMARY);
    }

    private handleAttackReleased(attacker: CDOTA_BaseNPC, record: number): void {
        if (this.phase !== "LIVE") {
            return;
        }
        const rec = this.liveRecordsByAttacker[uEntIdx(attacker)]?.[record];
        if (!rec || rec.epoch !== this.epoch || rec.retired) return;
        const attSide = rec.attackerSide;
        rec.projectileReleased = this.settings[attSide].form === "ranged";
        this.exchange.retire(attSide, record);
        if (!this.singleAttackPending[attSide]) {
            return;
        }
        // Single-attack calibration mode (§4.1): stop follow-up swings at release while keeping the released record live
        this.singleAttackPending[attSide] = false;
        this.singleStopToken[attSide] += 1;
        const stopTok = this.singleStopToken[attSide];
        const expectedEpoch = this.epoch;
        GameRules.GetGameModeEntity().SetContextThink(
            "SlSingleStop_" + attSide,
            () => {
                if (
                    this.phase === "LIVE" &&
                    this.epoch === expectedEpoch &&
                    this.settings.calibrationHold === 1 &&
                    this.singleStopToken[attSide] === stopTok
                ) {
                    this.setIdleHold(attSide, true);
                }
                return undefined;
            },
            0.0,
        );
    }

    private hasOtherLiveModifier(unit: CDOTA_BaseNPC, modName: string, dyingMod: CDOTA_Buff): boolean {
        if (unit.IsNull()) {
            return false;
        }
        const mods = unit.FindAllModifiersByName(modName);
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m !== undefined && !m.IsNull() && m !== dyingMod) {
                return true;
            }
        }
        return false;
    }

    private handleMomentumRemoved(unit: CDOTA_BaseNPC, dyingMod: CDOTA_Buff): void {
        const side = UnitStateSoA.sideByEnt[uEntIdx(unit)];
        if (side === undefined || this.actors.getActiveUnit(side) !== unit) {
            return;
        }
        if (this.hasOtherLiveModifier(unit, SL_MODIFIER_NAMES.momentum, dyingMod)) {
            return;
        }
        this.guard.clearMomentum(side);
        this.momentumToken[side] += 1;
        if (this.phase === "LIVE") {
            this.markDirty(side === "commander" ? DIRTY_P0 : DIRTY_ENEMY);
        }
    }

    private handleAttackRecordDestroy(attacker: CDOTA_BaseNPC, record: number): void {
        const attIdx = uEntIdx(attacker);
        const map = this.liveRecordsByAttacker[attIdx];
        if (map === undefined) {
            return;
        }
        const rec = map[record];
        if (rec === undefined) {
            return;
        }
        map[record] = undefined;
        this.exchange.retire(rec.attackerSide, record);
        if (this.annotations[rec.attackerSide]?.record === record) this.annotations[rec.attackerSide] = undefined;
        if (rec.retired) {
            if (this.retiredRecordCount > 0) {
                this.retiredRecordCount -= 1;
            }
            if (this.phase === "RESETTING" && this.retiredRecordCount === 0) {
                const expected = this.epoch;
                GameRules.GetGameModeEntity().SetContextThink("SlResetComplete", () => {
                    if (this.phase === "RESETTING" && expected === this.epoch) this.completeResetTransaction();
                    return undefined;
                }, 0);
            }
            return;
        }
        if (this.liveRecordCountBySide[rec.attackerSide] > 0) {
            this.liveRecordCountBySide[rec.attackerSide] -= 1;
        }
    }

    /** A field foe has no Stamina. Its hits still use the Commander's native
     * defense chances and the same damage split, recovery and break deadlines. */
    private filterFieldDamage(event: DamageFilterEvent): boolean {
        if (this.phase !== "LIVE" || !(event.damage > 0 && event.damage < math.huge)) return false;
        if (this.duel.stage === "fortress" && this.fields.isEnding()) return false;
        const now = GameRules.GetGameTime();
        if (this.duel.stage === "lair" && now >= this.duel.duelStartTime + this.duel.field.duration) return false;

        const commander = this.duel.commanderEntIndex;
        const source = event.entindex_attacker_const;
        const target = event.entindex_victim_const;
        const targetActor = UnitStateSoA.field[target];
        const sourceActor = UnitStateSoA.field[source];

        if (targetActor?.building === "heart") return false;
        if (this.duel.stage === "fortress" && targetActor?.building === "tower") return false;

        if (this.duel.stage === "fortress") {
            if (source === commander) {
                if (!targetActor || targetActor.dead || targetActor.building) return false;
                if (targetActor.creepSide === "ally" && this.fields.getAliveEnemyCreeps() === 0) {
                    event.damage *= this.settings.fortress.cleanupAllyMult;
                }
                return true;
            }
            if (sourceActor && targetActor && !targetActor.dead && !targetActor.building) {
                const srcTeam = sourceActor.unit.IsNull()
                    ? sourceActor.wing === "radiant"
                        ? DotaTeam.GOODGUYS
                        : DotaTeam.BADGUYS
                    : sourceActor.unit.GetTeamNumber();
                const tgtTeam = targetActor.unit.IsNull()
                    ? targetActor.wing === "radiant"
                        ? DotaTeam.GOODGUYS
                        : DotaTeam.BADGUYS
                    : targetActor.unit.GetTeamNumber();
                if (srcTeam === tgtTeam) return false;
                if (sourceActor.creepRole === "ranged") {
                    const diffCfg = SL_ENCOUNTERS.fortress[this.settings.fortress.difficulty];
                    event.damage *= diffCfg.ranged_pierce_mult;
                } else if (
                    sourceActor.building === "tower" &&
                    sourceActor.wing === "dire" &&
                    targetActor.creepSide === "ally"
                ) {
                    event.damage *= SL_ENCOUNTERS.fortress.push_reaper_ally_mult;
                }
                return true;
            }
            if (target === commander && sourceActor) {
                const srcTeam = sourceActor.unit.IsNull()
                    ? sourceActor.wing === "radiant"
                        ? DotaTeam.GOODGUYS
                        : DotaTeam.BADGUYS
                    : sourceActor.unit.GetTeamNumber();
                if (srcTeam === DotaTeam.GOODGUYS) return false;
            } else {
                return false;
            }
        } else {
            if (source === commander) {
                return targetActor !== undefined && !targetActor.dead;
            }
            if (target !== commander || !sourceActor) return false;
        }

        this.settleDueDeadlines(now);
        if (this.stamina.getFighter("commander").state === "EXPOSED") {
            event.damage *= SL_COMBAT.recovery.exposureDamageMultiplier;
        }
        const split = this.stamina.splitDamage("commander", event.damage, 0, now);
        const hp = this.stamina.applyHpCarry("commander", split.hpOwed, false);
        event.damage = hp.actualIntHp;
        return !hp.suppressEngineDamage;
    }

    private defendFieldHit(defender: CDOTA_BaseNPC, attacker: CDOTA_BaseNPC, record: number): number {
        if (attacker.GetTeamNumber() === defender.GetTeamNumber()) return 0;
        if (this.duel.stage === "fortress" && this.fields.isEnding()) return -100;
        const id = attacker.entindex();
        const actor = UnitStateSoA.field[id];
        const attrs = UnitStateSoA.defenseByEnt[defender.entindex()];
        if (!actor || !attrs || actor.unit !== attacker || record < 0) return 0;
        if (actor.record === record) return actor.delta;
        const now = GameRules.GetGameTime();
        if (this.duel.stage === "lair" && now >= this.duel.duelStartTime + this.duel.field.duration) return -100;
        this.settleDueDeadlines(now);
        // An unshielded attacker never needs a drain cooldown or a clash history entry.
        const outcome = this.stamina.canRollDefense("commander", now) ? rollDefense(attrs) : "normal";
        actor.record = record;
        actor.delta = outcome === "guard" ? SL_COMBAT.defense.guardModifierDeltaPct
            : outcome === "deflect" ? SL_COMBAT.defense.deflectModifierDeltaPct : 0;
        if (outcome !== "normal") {
            this.presentation.playDefenseCue("commander", defender, attacker, outcome, now);
            this.pendingActions.push({
                fieldAttacker: attacker, epoch: this.epoch, attackerSide: "enemy", defenderSide: "commander",
                outcome, guardChipAllowed: false, deflectDrainAllowed: false,
                attackerBarIdAtImpact: 0, diagOnHitEnabledAtImpact: false,
            });
            this.scheduleDeferredDrain();
        }
        return actor.delta;
    }

    private handleDefenderIncomingDamagePct(
        defender: CDOTA_BaseNPC,
        attacker: CDOTA_BaseNPC,
        record: number,
        damageCategory: number,
        damage: number,
        originalDamage: number,
        damageFlags: number,
    ): number {
        // Synthetic / scoped damage (spells and supplements) NEVER rolls defense (§2.1, §6.2 #2)
        if (peekDamageScope() !== undefined) {
            return 0;
        }
        if (this.duel.stage !== "arena") {
            return this.phase === "LIVE" && damageCategory === DamageCategory.ATTACK &&
                (damageFlags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) === 0 && (damage > 0 || originalDamage > 0)
                ? this.defendFieldHit(defender, attacker, record) : 0;
        }
        const attIdx = uEntIdx(attacker);
        const defIdx = uEntIdx(defender);
        const map = this.liveRecordsByAttacker[attIdx];
        const rec = map !== undefined && record >= 0 ? map[record] : undefined;

        // Protect against retired / stale-epoch native swings even if owner still exists (§6.2 #2)
        if (rec !== undefined && (rec.retired || rec.epoch !== this.epoch)) {
            return -100;
        }
        if (this.phase !== "LIVE") {
            return rec !== undefined ? -100 : 0;
        }
        if (damageCategory === DamageCategory.ATTACK && rec === undefined) {
            const attSide = UnitStateSoA.sideByEnt[attIdx];
            const defSide = UnitStateSoA.sideByEnt[defIdx];
            if (
                attSide !== undefined &&
                defSide !== undefined &&
                attSide !== defSide &&
                UnitStateSoA.isDuelist[attIdx] === true &&
                UnitStateSoA.isDuelist[defIdx] === true &&
                this.actors.getActiveUnit(attSide) === attacker &&
                this.actors.getActiveUnit(defSide) === defender
            ) {
                print(
                    "[StaminaLab][WARN] Missing attack record on ordinary attack! record=" +
                        tostring(record) +
                        " attacker=" +
                        tostring(attIdx) +
                        " defender=" +
                        tostring(defIdx),
                );
                this.summary.unknownSourceCount += 1;
                this.markDirty(DIRTY_SUMMARY);
                // Closed arena. Unmatched native packets cannot leak into a later duel.
                return -100;
            }
            return 0;
        }
        if (
            rec === undefined ||
            damageCategory !== DamageCategory.ATTACK ||
            rec.targetEntIdx !== defIdx ||
            (damageFlags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0 ||
            (damage <= 0 && originalDamage <= 0)
        ) {
            return 0;
        }

        // Repeat property queries on the same record return cached percentage without rerolling
        if (rec.resolved) {
            return rec.modifierDeltaPct;
        }

        const now = GameRules.GetGameTime();
        this.settleDueDeadlines(now);
        if (this.phase !== "LIVE" || !defender.IsAlive()) {
            return -100;
        }

        const defSide = rec.defenderSide;
        const attSide = rec.attackerSide;
        const defSettings = this.settings[defSide];
        const canRoll = this.stamina.canRollDefense(defSide, now);

        const attributes = UnitStateSoA.defenseByEnt[defIdx];
        if (!attributes) {
            this.abortCapacityExhausted("defense_snapshot_missing");
            return -100;
        }
        const calibration = this.settings.preset === "calibration";
        const calibrationOutcome = !calibration ? "" : defSettings.forcedNext !== ""
            ? defSettings.forcedNext : defSettings.lockGuard === 1 ? "guard" : "";
        const roll = this.guard.resolveDefenseRoll({
            epoch: this.epoch,
            serial: rec.serial,
            defender: defSide,
            attacker: attSide,
            attackerId: attIdx,
            now,
            canRoll,
            attributes,
            calibrationOutcome,
        });
        if (calibration && canRoll && defSettings.forcedNext !== "") {
            defSettings.forcedNext = "";
            this.markDirty(DIRTY_SETTINGS);
        }

        rec.resolved = true;
        rec.modifierDeltaPct = roll.modifierDeltaPct;
        const rawDamage = originalDamage > 0 ? originalDamage : damage;

        this.recordOrdinaryImpactMetrics(attSide, defSide, roll, now);
        this.presentDefenseAndClash(defSide, defender, attacker, roll, now);

        if (roll.modifierDeltaPct <= -100) {
            const fDef = this.stamina.getFighter(defSide);
            this.summary.lastImpact = {
                serial: rec.serial,
                gameTime: now,
                attackerSide: attSide,
                defenderSide: defSide,
                origin: "ordinary_attack",
                outcome: roll.outcome,
                forced: roll.forced ? 1 : 0,
                rawDamage,
                postDefenseDamage: 0,
                filterInputDamage: 0,
                staminaBlocked: 0,
                staminaExtraErosion: 0,
                staminaSpent: 0,
                hpOwed: 0,
                actualHpLost: 0,
                hpCarryAfter: fDef.hpCarry,
                staminaAfter: fDef.current,
                barBroken: 0,
                recoveryOpened: 0,
                note: "negated",
            };
        } else {
            this.annotations[attSide] = {
                record,
                attackerSide: attSide,
                defenderSide: defSide,
                serial: rec.serial,
                outcome: roll.outcome,
                forced: roll.forced ? 1 : 0,
                rawDamage,
            };
        }

        const diagOnHit = this.settings[attSide].diagOnHitEnabled === 1;
        if (roll.outcome !== "normal" || diagOnHit) {
            if (this.pendingActions.length >= SL_COMBAT.pools.maxQueuedActionGroups) {
                this.abortCapacityExhausted("deferred_action_queue_exhausted");
                return -100;
            }
            this.pendingActions.push({
                epoch: this.epoch,
                attackerSide: attSide,
                defenderSide: defSide,
                outcome: roll.outcome,
                guardChipAllowed: roll.guardChipAllowed,
                deflectDrainAllowed: roll.deflectDrainAllowed,
                attackerBarIdAtImpact: this.stamina.getFighter(attSide).barId,
                diagOnHitEnabledAtImpact: diagOnHit,
            });
            this.scheduleDeferredDrain();
        }

        this.markDirty(DIRTY_SUMMARY | DIRTY_P0 | DIRTY_ENEMY);
        return rec.modifierDeltaPct;
    }

    private recordOrdinaryImpactMetrics(
        attSide: SlSide,
        defSide: SlSide,
        roll: ReturnType<CombatGuardEngine["resolveDefenseRoll"]>,
        now: number,
    ): void {
        const attTotals = this.summary[attSide];
        const defTotals = this.summary[defSide];
        attTotals.attackImpacts += 1;

        const obs = this.observedRate[attSide];
        if (obs.impacts === 0) {
            obs.firstAt = now;
        }
        obs.impacts += 1;
        obs.lastAt = now;

        if (roll.naturalRollUsed) defTotals.naturalRolls += 1;
        if (roll.forced) defTotals.forcedOutcomes += 1;

        if (roll.outcome === "normal") defTotals.normalHits += 1;
        else if (roll.outcome === "guard") defTotals.guards += 1;
        else defTotals.deflects += 1;
    }

    private presentDefenseAndClash(
        defSide: SlSide,
        defender: CDOTA_BaseNPC,
        attacker: CDOTA_BaseNPC,
        roll: ReturnType<CombatGuardEngine["resolveDefenseRoll"]>,
        now: number,
    ): void {
        if (roll.outcome !== "normal") {
            const cue = this.presentation.playDefenseCue(defSide, defender, attacker, roll.outcome, now);
            if (cue.rendered) this.summary[defSide].primaryCuesRendered += 1;
            if (cue.suppressed) this.summary[defSide].cuesSuppressed += 1;
        }
        if (roll.clashTrace !== null) {
            if (roll.clashMatched) {
                this.summary.clashMatches += 1;
                const clashPres = this.presentation.playClashAccent(defSide, defender, attacker, now);
                roll.clashTrace.visualRendered = clashPres.visualRendered ? 1 : 0;
                roll.clashTrace.audioPlayed = clashPres.audioPlayed ? 1 : 0;
                roll.clashTrace.reason = clashPres.reason;
                if (clashPres.visualRendered) {
                    this.summary.clashVisualsRendered += 1;
                    this.setBanner("sl_banner_clash", now);
                }
                if (clashPres.audioPlayed) {
                    this.summary.clashAudioPlayed += 1;
                }
            }
            this.summary.lastClash = roll.clashTrace;
        }
    }

    private scheduleDeferredDrain(): void {
        if (this.deferredDrainScheduled) {
            return;
        }
        this.deferredDrainScheduled = true;
        const expectedEpoch = this.epoch;
        GameRules.GetGameModeEntity().SetContextThink(
            "SlDeferredDrain",
            () => {
                this.deferredDrainScheduled = false;
                if (this.phase === "LIVE" && this.epoch === expectedEpoch) {
                    this.drainDeferredQueue();
                }
                return undefined;
            },
            0.0,
        );
    }

    private drainDeferredQueue(): void {
        // Reentrant hits append to the other buffer and resolve on the next frame.
        const groups = this.pendingActions;
        this.pendingActions = this.spareActions;
        this.spareActions = groups;
        try {
            for (let i = 0; i < groups.length && this.phase === "LIVE"; i++) {
                this.executeDeferredGroup(groups[i]);
            }
        } finally {
            groups.length = 0;
        }
    }

    private executeDeferredGroup(group: SlDeferredActionGroup): void {
        if (this.phase !== "LIVE" || group.epoch !== this.epoch) {
            return;
        }
        const attacker = group.fieldAttacker ?? this.actors.getActiveUnit(group.attackerSide);
        const defender = this.actors.getActiveUnit(group.defenderSide);
        if (attacker === undefined || attacker.IsNull() || defender === undefined || !attacker.IsAlive() || !defender.IsAlive()) {
            return;
        }
        const now = GameRules.GetGameTime();
        this.settleDueDeadlines(now);
        if (this.phase !== "LIVE" || !attacker.IsAlive() || !defender.IsAlive()) {
            return;
        }

        if (group.outcome === "guard") {
            const mom = this.guard.addMomentumStack(group.defenderSide, now);
            if (mom.stacks > 0) {
                const mod = defender.AddNewModifier(defender, undefined, SL_MODIFIER_NAMES.momentum, {
                    duration: SL_COMBAT.momentum.durationSec,
                });
                if (mod !== undefined && !mod.IsNull()) {
                    mod.SetDuration(SL_COMBAT.momentum.durationSec, true);
                    mod.SetStackCount(mom.stacks);
                }
                this.scheduleMomentumExpiry(group.defenderSide, this.epoch, mom.deadlineTime);
            }

            if (group.guardChipAllowed) {
                const attState = this.stamina.getFighter(group.attackerSide);
                if (attState.enrolled && attState.barId === group.attackerBarIdAtImpact) {
                    const chipAmt = attState.capacity * (SL_COMBAT.defense.guardChipPct / 100);
                    const chipRes = this.stamina.drain(
                        group.attackerSide,
                        chipAmt,
                        now,
                        group.attackerBarIdAtImpact,
                    );
                    this.summary[group.attackerSide].explicitDrains += chipRes.actualDrained;
                }
            }
        } else if (group.outcome === "deflect") {
            if (group.fieldAttacker) {
                if (SL_COMBAT.defense.deflectSlowPct > 0 && SL_COMBAT.defense.deflectSlowDurationSec > 0) {
                    attacker.AddNewModifier(defender, undefined, SL_MODIFIER_NAMES.deflectSlow, {
                        duration: SL_COMBAT.defense.deflectSlowDurationSec,
                    });
                }
                return;
            }
            this.applyDeflectSlow(group.attackerSide, attacker, defender, now);
            if (group.deflectDrainAllowed) {
                const attState = this.stamina.getFighter(group.attackerSide);
                if (attState.enrolled && attState.barId === group.attackerBarIdAtImpact) {
                    const drainAmt = attState.capacity * (SL_COMBAT.defense.deflectDrainPct / 100);
                    const drainRes = this.stamina.drain(
                        group.attackerSide,
                        drainAmt,
                        now,
                        group.attackerBarIdAtImpact,
                    );
                    this.summary[group.attackerSide].explicitDrains += drainRes.actualDrained;
                }
            }
        }

        // An independent on-hit spell still applies after a fully negated swing.
        if (
            group.diagOnHitEnabledAtImpact &&
            this.phase === "LIVE" &&
            attacker.IsAlive() &&
            defender.IsAlive()
        ) {
            this.emitScopedDamage(
                group.attackerSide,
                group.defenderSide,
                SL_COMBAT.diagnostics.onHitMagicDamage,
                DamageTypes.MAGICAL,
                "diag_on_hit",
                1.0,
                true,
            );
        }

        if (!group.fieldAttacker) this.markDirty(DIRTY_SUMMARY | DIRTY_P0 | DIRTY_ENEMY);
    }

    private emitScopedDamage(
        attackerSide: SlSide,
        victimSide: SlSide,
        damage: number,
        damageType: DamageTypes,
        origin: SlDamageOrigin,
        sourceScale: number,
        playSpellFx: boolean,
    ): void {
        if (this.phase !== "LIVE") {
            return;
        }
        const attacker = this.actors.getActiveUnit(attackerSide);
        const victim = this.actors.getActiveUnit(victimSide);
        if (attacker === undefined || victim === undefined || !victim.IsAlive()) {
            return;
        }
        const ability = this.actors.getAbility(attackerSide, "scriptedDamage");
        const serial = this.nextImpactSerial();

        const scope: SlDamageScope = {
            rawDamage: damage,
            origin,
            epoch: this.epoch,
            attackerEntIdx: uEntIdx(attacker),
            victimEntIdx: uEntIdx(victim),
            inflictorName: SL_COMBAT.abilities.scriptedDamage,
            damageFlags: SCRIPTED_DAMAGE_FLAGS,
            serial,
            sourceScale,
        };
        if (playSpellFx) {
            this.presentation.playSpellHit(victim, attacker);
        }
        withDamageScope(scope, () => {
            ApplyDamage({
                victim,
                attacker,
                damage,
                damage_type: damageType,
                damage_flags: SCRIPTED_DAMAGE_FLAGS,
                ability,
            });
        });
    }

    private startDotSequence(attackerSide: SlSide, victimSide: SlSide): void {
        // Max one finite DoT sequence per target; restarting supersedes prior token
        this.dotToken[victimSide] += 1;
        const tok = this.dotToken[victimSide];
        const expectedEpoch = this.epoch;
        const totalPulses = SL_COMBAT.diagnostics.dotPulseCount;
        const interval = SL_COMBAT.diagnostics.dotPulseIntervalSec;
        const pulseDamage = SL_COMBAT.diagnostics.dotPulseDamage;

        // Pulse 1 fires immediately on activation (§4)
        this.emitScopedDamage(attackerSide, victimSide, pulseDamage, DamageTypes.MAGICAL, "diag_dot", 1.0, true);
        if (totalPulses <= 1) {
            return;
        }

        let remaining = totalPulses - 1;
        GameRules.GetGameModeEntity().SetContextThink(
            "SlDot_" + victimSide,
            () => {
                if (this.phase !== "LIVE" || this.epoch !== expectedEpoch || this.dotToken[victimSide] !== tok) {
                    return undefined;
                }
                const victim = this.actors.getActiveUnit(victimSide);
                if (victim === undefined || !victim.IsAlive()) {
                    return undefined;
                }
                this.emitScopedDamage(attackerSide, victimSide, pulseDamage, DamageTypes.MAGICAL, "diag_dot", 1.0, true);
                remaining -= 1;
                return remaining > 0 ? interval : undefined;
            },
            interval,
        );
    }

    private applyDeflectSlow(side: SlSide, attacker: CDOTA_BaseNPC, defender: CDOTA_BaseNPC, now: number): void {
        const tuning = SL_COMBAT.defense;
        if (tuning.deflectSlowPct <= 0) return;
        const duration = this.guard.scaleControlDuration(side, tuning.deflectSlowDurationSec, now);
        if (duration <= EPS) return;

        const active = this.deflectSlows[side];
        if (active && !active.IsNull()) {
            // Refresh a single native timer. Already launched projectiles can land in a burst.
            if (active.GetRemainingTime() < duration) active.SetDuration(duration, true);
            return;
        }
        const slow = attacker.AddNewModifier(defender, undefined, SL_MODIFIER_NAMES.deflectSlow, { duration });
        if (!slow || slow.IsNull()) return;
        slow.SetDuration(duration, true); // Momentum has already been applied once.
        this.deflectSlows[side] = slow;
        this.presentation.showSlow(side, attacker);
        this.updateSpeedSnapshot(side);
        if (this.settings.calibrationHold === 1) {
            print(string.format("[StaminaLab][deflect] %s requested=%d interval=%.4f idealMove=%.2f move=%.2f duration=%.3f",
                side, this.settings[side].requestedAttackSpeed, attacker.GetSecondsPerAttack(false),
                attacker.GetIdealSpeed(), attacker.GetMoveSpeedModifier(SL_COMBAT.units.moveSpeed, false), duration));
        }
    }

    private applyControlDebuff(
        targetSide: SlSide,
        casterSide: SlSide,
        kind: "stun" | "silence",
        baseDuration: number,
        now: number,
    ): void {
        const target = this.actors.getActiveUnit(targetSide);
        const caster = this.actors.getActiveUnit(casterSide);
        if (target === undefined || !target.IsAlive()) {
            return;
        }
        const scaledDur = this.guard.scaleControlDuration(targetSide, baseDuration, now);
        if (scaledDur <= EPS) {
            return;
        }
        // A shorter calibration probe must not shorten an existing control effect.
        const deadlines = kind === "stun" ? this.stunDeadlineBySide : this.silenceDeadlineBySide;
        const deadline = now + scaledDur;
        if (deadline <= deadlines[targetSide]) return;
        const controlAb = this.actors.getAbility(casterSide, "control");
        const modName = kind === "stun" ? SL_MODIFIER_NAMES.stun : SL_MODIFIER_NAMES.silence;
        const ccMod = target.AddNewModifier(caster ?? target, controlAb, modName, { duration: scaledDur });
        if (ccMod !== undefined && !ccMod.IsNull()) {
            // Overwrite any native duration scaling. Momentum was applied once above.
            ccMod.SetDuration(scaledDur, true);
            deadlines[targetSide] = deadline;
            this.markDirty(targetSide === "commander" ? DIRTY_P0 : DIRTY_ENEMY);
        }
    }

    private handleControlApplied(target: CDOTA_BaseNPC, kind: "hard" | "soft", sourceName: string): void {
        const side = UnitStateSoA.sideByEnt[uEntIdx(target)];
        if (side === undefined || this.phase !== "LIVE") {
            return;
        }
        const now = GameRules.GetGameTime();
        this.stamina.observeControl(side, kind, now);
        const visKind = sourceName === SL_MODIFIER_NAMES.stun ? "stun" : "silence";
        this.presentation.setControlVisual(side, target, visKind, true);
        this.markDirty(side === "commander" ? DIRTY_P0 : DIRTY_ENEMY);
    }

    private handleControlEnded(target: CDOTA_BaseNPC, kind: "hard" | "soft"): void {
        const side = UnitStateSoA.sideByEnt[uEntIdx(target)];
        if (side === undefined || this.actors.getActiveUnit(side) !== target) {
            return;
        }
        if (kind === "hard") {
            this.stunDeadlineBySide[side] = 0;
            this.presentation.setControlVisual(side, target, "stun", false);
            if (this.phase === "LIVE" && target.IsAlive() && this.settings.calibrationHold === 0) {
                this.issueAutoAttack(side);
            }
        } else {
            this.silenceDeadlineBySide[side] = 0;
            this.presentation.setControlVisual(side, target, "silence", false);
        }
        this.markDirty(side === "commander" ? DIRTY_P0 : DIRTY_ENEMY);
    }

    private handleStateChanged(target: CDOTA_BaseNPC): void {
        if (this.phase !== "LIVE" || target.IsNull() || !target.IsAlive()) {
            return;
        }
        const side = UnitStateSoA.sideByEnt[uEntIdx(target)];
        if (side === undefined) {
            return;
        }
        const now = GameRules.GetGameTime();
        if (target.IsStunned() || target.IsHexed() || target.IsNightmared()) {
            this.stamina.observeControl(side, "hard", now);
        } else if (target.IsSilenced() || target.IsRooted() || target.IsDisarmed() || target.IsMuted()) {
            this.stamina.observeControl(side, "soft", now);
        }
    }

    private executeValidatedFullDrain(side: SlSide, now: number): string | undefined {
        const f = this.stamina.getFighter(side);
        if (!f.enrolled) return "sl_rej_unenrolled";
        if (f.state !== "GUARDING" && f.state !== "RECOVERING") return "sl_rej_exposed";
        const res = this.stamina.drain(side, f.current, now);
        this.summary[side].explicitDrains += res.actualDrained;
        this.markDirty(DIRTY_SUMMARY | (side === "commander" ? DIRTY_P0 : DIRTY_ENEMY));
        return undefined;
    }

    private scheduleStaminaDeadline(side: SlSide, epoch: number, deadlineSec: number): void {
        this.deadlineToken[side] += 1;
        const tok = this.deadlineToken[side];
        const delay = math.max(0.0, deadlineSec - GameRules.GetGameTime());
        GameRules.GetGameModeEntity().SetContextThink(
            "SlDeadline_" + side,
            () => {
                if (this.phase !== "LIVE" || this.epoch !== epoch || this.deadlineToken[side] !== tok) {
                    return undefined;
                }
                const now = GameRules.GetGameTime();
                if (now < deadlineSec - EPS) {
                    return math.max(0.01, deadlineSec - now);
                }
                this.stamina.settleDue(side, now);
                this.flushDirtyNetTables();
                return undefined;
            },
            delay,
        );
    }

    private scheduleMomentumExpiry(side: SlSide, epoch: number, deadlineSec: number): void {
        this.momentumToken[side] += 1;
        const tok = this.momentumToken[side];
        const delay = math.max(0.0, deadlineSec - GameRules.GetGameTime());
        GameRules.GetGameModeEntity().SetContextThink(
            "SlMomentum_" + side,
            () => {
                if (this.phase !== "LIVE" || this.epoch !== epoch || this.momentumToken[side] !== tok) {
                    return undefined;
                }
                const now = GameRules.GetGameTime();
                if (now < deadlineSec - EPS) {
                    return math.max(0.01, deadlineSec - now);
                }
                this.guard.getMomentumStacks(side, now);
                this.markDirty(side === "commander" ? DIRTY_P0 : DIRTY_ENEMY);
                return undefined;
            },
            delay,
        );
    }

    private cancelAllTransientTimers(): void {
        this.exchange.cancel();
        this.pendingActions = [];
        this.spareActions = [];
        this.deferredDrainScheduled = false;
        GameRules.GetGameModeEntity().SetContextThink("SlDeferredDrain", undefined, -1);
        this.deadlineToken.commander += 1;
        this.deadlineToken.enemy += 1;
        this.momentumToken.commander += 1;
        this.momentumToken.enemy += 1;
        this.dotToken.commander += 1;
        this.dotToken.enemy += 1;
        this.singleStopToken.commander += 1;
        this.singleStopToken.enemy += 1;
    }

    private setIdleHold(side: SlSide, hold: boolean): void {
        const unit = this.actors.getActiveUnit(side);
        if (unit === undefined) {
            return;
        }
        UnitStateSoA.idleHold[uEntIdx(unit)] = hold;
        unit.SetIdleAcquire(false);
        if (hold) {
            unit.Stop();
        }
    }

    private issueAutoAttack(side: SlSide): void {
        const attacker = this.actors.getActiveUnit(side);
        const target = this.actors.getActiveUnit(otherSide(side));
        if (attacker === undefined || target === undefined || !attacker.IsAlive() || !target.IsAlive()) {
            return;
        }
        this.issueAttackOrder(attacker, target);
    }

    private issueAttackOrder(attacker: CDOTA_BaseNPC, target: CDOTA_BaseNPC): void {
        this.issuingInternalOrder = true;
        try {
            ExecuteOrderFromTable({
                UnitIndex: attacker.entindex(),
                OrderType: UnitOrder.ATTACK_TARGET,
                TargetIndex: target.entindex(),
                Queue: false,
            });
        } finally {
            this.issuingInternalOrder = false;
        }
    }

    private refreshSideStats(side: SlSide): void {
        this.actors.applySideStats(side, this.settings[side]);
        this.updateSpeedSnapshot(side);
    }

    // Only the requested speed is permanent. Rebuild the display and swing timing on
    // transitions so refreshing or purging a slow cannot repeatedly scale the same value.
    private updateSpeedSnapshot(side: SlSide): void {
        const setting = this.settings[side];
        const factor = this.deflectSlows[side] ? SL_COMBAT.defense.deflectSpeedMultiplier : 1;
        setting.effectiveAttackSpeed = math.max(SL_COMBAT.attackSpeed.engineFloor, setting.requestedAttackSpeed * factor);
        const bat =
            this.duel.stage === "fortress" && side === "commander"
                ? SL_ENCOUNTERS.fortress.hero_presets.bat
                : SL_COMBAT.units.baseAttackTime;
        setting.secondsPerAttack = (bat * 100) / setting.effectiveAttackSpeed;
    }

    private retireAllLiveRecords(): void {
        this.retiredRecordCount = 0;
        this.liveRecordCountBySide.commander = 0;
        this.liveRecordCountBySide.enemy = 0;
        for (const [, map] of pairs(this.liveRecordsByAttacker)) {
            if (map === undefined) continue;
            for (const [, rec] of pairs(map)) {
                // Stop() has already cancelled melee and all pre-release windups. Only an
                // actual ranged release can still deliver damage to a reused unit.
                if (rec !== undefined && rec.projectileReleased && !rec.resolved) {
                    rec.retired = true;
                    this.retiredRecordCount += 1;
                }
            }
        }
    }

    private clearRecordMaps(): void {
        this.liveRecordsByAttacker = {};
        this.liveRecordCountBySide.commander = 0;
        this.liveRecordCountBySide.enemy = 0;
        this.retiredRecordCount = 0;
    }

    private resetObservedRates(): void {
        this.observedRate.commander = { impacts: 0, firstAt: 0, lastAt: 0 };
        this.observedRate.enemy = { impacts: 0, firstAt: 0, lastAt: 0 };
    }

    private observedAttackRate(side: SlSide): number {
        const obs = this.observedRate[side];
        const elapsed = obs.lastAt - obs.firstAt;
        return obs.impacts >= 2 && elapsed > 0 ? (obs.impacts - 1) / elapsed : 0;
    }

    /** One end-of-round record. Reads event totals only, even when both units swing at max speed. */
    private logDuelEnd(reason: string): void {
        const stats = (side: SlSide) => {
            const s = this.summary[side];
            return string.format(
                "%s impacts=%d aps=%.2f rolls=%d forced=%d guard=%d deflect=%d breaks=%d",
                side, s.attackImpacts, this.observedAttackRate(side), s.naturalRolls, s.forcedOutcomes, s.guards,
                s.deflects, s.breaksTaken,
            );
        };
        print(string.format("[StaminaLab][round] %s #%d %s seed=%d | %s | %s | unknown=%d clashes=%d visuals=%d audio=%d",
            this.settings.preset, this.epoch, reason, this.settings.seed, stats("commander"), stats("enemy"),
            this.summary.unknownSourceCount, this.summary.clashMatches, this.summary.clashVisualsRendered,
            this.summary.clashAudioPlayed));
    }

    private resetSummary(): void {
        this.summary.epoch = this.epoch;
        this.summary.clashMatches = 0;
        this.summary.clashVisualsRendered = 0;
        this.summary.clashAudioPlayed = 0;
        this.summary.unknownSourceCount = 0;
        this.summary.lastImpact = null;
        this.summary.lastClash = null;
        this.summary.commander = makeEmptyTotals();
        this.summary.enemy = makeEmptyTotals();
    }

    private setBanner(code: string, now: number): void {
        this.duel.bannerCode = code;
        this.duel.bannerText = BANNER_TEXT[code] ?? code;
        this.duel.bannerTime = now;
    }

    private nextDisplayRev(): number {
        this.displayRevCounter += 1;
        return this.displayRevCounter;
    }

    private syncSideDisplayBar(side: SlSide, forceNow: boolean): void {
        const f = this.stamina.getFighter(side);
        const unit = this.actors.getActiveUnit(side);
        const stateEnum = stateToDisplayEnum(f.state);
        const active =
            stateEnum === SL_DISPLAY_STATE_ENUM.GUARDING ||
            stateEnum === SL_DISPLAY_STATE_ENUM.RECOVERING;
        const rounded = computeDisplayStaminaValues(f.current, f.capacity, active);
        const prev = this.lastDisplaySentBySide[side];
        if (
            !forceNow &&
            prev !== undefined &&
            prev.current === rounded.current &&
            prev.max === rounded.max &&
            prev.stateEnum === stateEnum &&
            prev.barIndex === f.barIndex
        ) {
            return;
        }
        this.lastDisplaySentBySide[side] = {
            current: rounded.current,
            max: rounded.max,
            stateEnum,
            barIndex: f.barIndex,
        };
        this.actors.syncDisplayOnUnit(
            unit,
            f.current,
            f.capacity,
            stateEnum,
            f.barIndex,
            this.nextDisplayRev(),
            forceNow,
        );
    }

    private forceSyncBothDisplayBars(): void {
        this.syncSideDisplayBar("commander", true);
        this.syncSideDisplayBar("enemy", true);
    }

    private markDirty(bits: number): void {
        // The two field modes have no duel cards or report. Keep native
        // Stamina display flushes, but skip per-hit hidden HUD snapshots.
        if (this.duel.stage !== "arena") bits &= DIRTY_DUEL | DIRTY_SETTINGS;
        this.dirtyMask |= bits;
        if (!this.flushScheduled) {
            this.flushScheduled = true;
            GameRules.GetGameModeEntity().SetContextThink(
                "SlNetFlush",
                () => {
                    this.flushScheduled = false;
                    this.flushDirtyNetTables();
                    return undefined;
                },
                0.0,
            );
        }
    }

    private publishAllImmediate(): void {
        this.dirtyMask |= DIRTY_ALL;
        this.flushDirtyNetTables();
    }

    private flushDirtyNetTables(): void {
        flushDirtyStaminaDisplays();
        const mask = this.dirtyMask;
        if (mask === 0) {
            return;
        }
        this.dirtyMask = 0;
        const now = GameRules.GetGameTime();

        if ((mask & DIRTY_SETTINGS) !== 0) {
            this.revByKey.settings += 1;
            this.settings.epoch = this.epoch;
            this.settings.rev = this.revByKey.settings;
            CustomNetTables.SetTableValue("sl_state", "settings", this.settings);
        }
        if ((mask & DIRTY_DUEL) !== 0) {
            this.revByKey.duel += 1;
            this.duel.epoch = this.epoch;
            this.duel.rev = this.revByKey.duel;
            this.duel.gameTime = now;
            CustomNetTables.SetTableValue("sl_state", "duel", this.duel);
        }
        if ((mask & DIRTY_P0) !== 0) {
            this.revByKey.p0 += 1;
            CustomNetTables.SetTableValue(
                "sl_state",
                "p0",
                this.buildFighterSnapshot("commander", this.revByKey.p0, now),
            );
        }
        if ((mask & DIRTY_ENEMY) !== 0) {
            this.revByKey.enemy += 1;
            CustomNetTables.SetTableValue(
                "sl_state",
                "enemy",
                this.buildFighterSnapshot("enemy", this.revByKey.enemy, now),
            );
        }
        if ((mask & DIRTY_SUMMARY) !== 0) {
            this.revByKey.summary += 1;
            this.summary.epoch = this.epoch;
            this.summary.rev = this.revByKey.summary;
            CustomNetTables.SetTableValue("sl_state", "summary", this.summary);
        }
    }

    private buildFighterSnapshot(side: SlSide, rev: number, now: number): SlFighterState {
        const f = this.stamina.getFighter(side);
        const s = this.settings[side];
        const unit = this.actors.getActiveUnit(side);
        const obsRate = this.observedAttackRate(side);

        return {
            epoch: this.epoch,
            rev,
            side,
            name: side === "commander" ? SL_UNIT_DISPLAY_NAMES.commander : SL_UNIT_DISPLAY_NAMES.enemy,
            form: s.form,
            entIndex: unit !== undefined ? uEntIdx(unit) : -1,
            alive: unit !== undefined && unit.IsAlive() ? 1 : 0,
            hp: unit !== undefined ? math.max(0, math.floor(unit.GetHealth())) : 0,
            maxHp: f.maxHpSnapshot,
            hpCarry: f.hpCarry,
            enrolled: f.enrolled ? 1 : 0,
            staminaState: f.state,
            staminaCurrent: f.current,
            staminaCapacity: f.capacity,
            capacityPct: f.enrolled ? SL_COMBAT.stamina.barCapacityFactors[f.barIndex] * 100 : 0,
            recoveryAttemptUsed: f.recoveryAttemptUsed ? 1 : 0,
            recoverySoftInterrupted: f.recoverySoftInterrupted ? 1 : 0,
            stateStartTime: f.stateStartTime,
            stateDeadlineTime: f.stateDeadlineTime,
            momentumStacks: this.guard.getMomentumStacks(side, now),
            momentumDeadlineTime: this.guard.getMomentumDeadline(side, now),
            slowed: this.deflectSlows[side] ? 1 : 0,
            stunDeadlineTime: this.stunDeadlineBySide[side] > now ? this.stunDeadlineBySide[side] : 0,
            silenceDeadlineTime: this.silenceDeadlineBySide[side] > now ? this.silenceDeadlineBySide[side] : 0,
            statusResistPct: this.guard.getStatusResistPct(side, now),
            effectiveAttackSpeed: s.effectiveAttackSpeed,
            secondsPerAttack: s.secondsPerAttack,
            observedAttacksPerSec: obsRate,
            calArmor: s.calArmor,
            calMagicResistPct: s.calMagicResistPct,
        };
    }

    private registerConsoleCommandsOnce(): void {
        if (this.consoleCommandsRegistered) {
            return;
        }
        this.consoleCommandsRegistered = true;
        const flags = 0 as ConVarFlags;

        Convars.RegisterCommand(
            "sl_cmd",
            (_cmdName: string, ...args: string[]) => {
                this.handleConsoleCmd(args);
            },
            "Stamina Lab control command: sl_cmd <op> [side] [key] [value]",
            flags,
        );
        Convars.RegisterCommand(
            "sl_dump",
            () => {
                this.handleConsoleDump();
            },
            "Stamina Lab single-line JSON live engine truth dump",
            flags,
        );
        Convars.RegisterCommand(
            "sl_ui",
            (_cmdName: string, ...args: string[]) => {
                this.handleConsoleUiInspect(args);
            },
            "Stamina Lab read-only HUD drawer inspection: sl_ui <open|close|match|defense|diag|report>",
            flags,
        );
    }

    private parseConsoleScalar(raw: string | undefined): number | string | undefined {
        if (raw === undefined || raw === "-") {
            return undefined;
        }
        if (raw === "clear" || raw === "none" || raw === '""') {
            return "";
        }
        const n = tonumber(raw);
        if (n !== undefined) {
            return n;
        }
        return raw;
    }

    private handleConsoleCmd(args: string[]): void {
        const opRaw = args[0];
        if (opRaw === undefined || opRaw === "") {
            print('[SL_CMD] {"ok":false,"error":"missing_op"}');
            return;
        }
        const op = opRaw as SlControlOp;
        const a1 = args[1];
        const a2 = args[2];
        const a3 = args[3];

        const payload: SlControlPayload & { PlayerID: PlayerID } = {
            PlayerID: 0,
            epoch: this.epoch,
            requestId: this.lastAcceptedRequestId + 1,
            op,
        };

        if (a3 !== undefined) {
            if (a1 === "commander" || a1 === "enemy") {
                payload.side = a1;
            }
            if (a2 !== undefined && a2 !== "-") {
                payload.key = a2;
            }
            const v = this.parseConsoleScalar(a3);
            if (v !== undefined) {
                payload.value = v;
            }
        } else if (a2 !== undefined) {
            if (a1 === "commander" || a1 === "enemy") {
                payload.side = a1;
                if (op === "diag_action" || op === "cal_probe") {
                    payload.key = a2;
                    payload.value = a2;
                } else {
                    const v = this.parseConsoleScalar(a2);
                    if (v !== undefined) {
                        payload.value = v;
                    }
                }
            } else {
                if (a1 !== "-") {
                    payload.key = a1;
                }
                const v = this.parseConsoleScalar(a2);
                if (v !== undefined) {
                    payload.value = v;
                }
            }
        } else if (a1 !== undefined) {
            if (op === "select_preset" || op === "tactical_action" || op === "set_fortress_option") {
                payload.key = a1;
                payload.value = a1;
            } else if (op === "set_selected_side" || op === "reset_born_chances" || op === "single_attack") {
                if (a1 === "commander" || a1 === "enemy") {
                    payload.side = a1;
                    payload.value = a1;
                }
            } else {
                const v = this.parseConsoleScalar(a1);
                if (v !== undefined) {
                    payload.value = v;
                }
            }
        }

        handleLabControlEvent(this, payload);
        this.flushDirtyNetTables();

        const rej = this.settings.rejection;
        const ok = rej === null || rej.requestId !== payload.requestId;
        print(
            "[SL_CMD] " +
                json.encode({
                    ok,
                    op,
                    reqId: payload.requestId,
                    epoch: this.epoch,
                    phase: this.phase,
                    preset: this.settings.preset,
                    rejection: rej,
                }),
        );
    }

    private buildUnitDump(side: SlSide, now: number): Record<string, unknown> {
        const unit = this.actors.getActiveUnit(side);
        const snap = this.buildFighterSnapshot(side, this.revByKey[side === "commander" ? "p0" : "enemy"], now);
        if (unit === undefined || unit.IsNull()) {
            return { entIdx: -1, alive: false, stamina: snap };
        }
        const pos = unit.GetAbsOrigin();
        const mods = unit.FindAllModifiers();
        const modList: Array<{ name: string; stacks: number; remaining: number }> = [];
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m !== undefined && !m.IsNull()) {
                modList.push({
                    name: m.GetName(),
                    stacks: m.GetStackCount(),
                    remaining: m.GetRemainingTime(),
                });
            }
        }
        let mres = this.settings[side].calMagicResistPct / 100;
        const [mrOk, mrVal] = pcall(() =>
            (
                unit as unknown as {
                    Script_GetMagicalArmorValue: (ignoreBase: boolean, inflictor?: object) => number;
                }
            ).Script_GetMagicalArmorValue(false, undefined),
        );
        if (mrOk && typeof mrVal === "number" && mrVal === mrVal) {
            mres = mrVal;
        }
        return {
            entIdx: uEntIdx(unit),
            alive: unit.IsAlive(),
            hp: unit.GetHealth(),
            maxHp: unit.GetMaxHealth(),
            pos: [pos.x, pos.y, pos.z],
            armor: unit.GetPhysicalArmorValue(false),
            mres,
            spa: unit.GetSecondsPerAttack(false),
            moveSpeed: unit.GetIdealSpeed(),
            modifiers: modList,
            stamina: snap,
        };
    }

    private handleConsoleDump(): void {
        const now = GameRules.GetGameTime();
        const payload = {
            epoch: this.epoch,
            stage: this.duel.stage,
            field: this.duel.field,
            phase: this.phase,
            gameTime: now,
            paused: GameRules.IsGamePaused(),
            preset: this.settings.preset,
            infiniteHp: this.settings.infiniteHp,
            commander: this.buildUnitDump("commander", now),
            enemy: this.buildUnitDump("enemy", now),
            lastImpact: this.summary.lastImpact,
            lastClash: this.summary.lastClash,
            summary: this.summary,
            clashMatches: this.summary.clashMatches,
            unknownSourceCount: this.summary.unknownSourceCount,
            rejection: this.settings.rejection,
        };
        print("[SL_DUMP] " + json.encode(payload));
    }

    private handleConsoleUiInspect(args: string[]): void {
        const arg = args[0];
        const payload: { open?: 0 | 1; tab?: "match" | "defense" | "diag" | "report" } = {};
        if (arg === "open") {
            payload.open = 1;
        } else if (arg === "close") {
            payload.open = 0;
        } else if (arg === "match" || arg === "defense" || arg === "diag" || arg === "report") {
            payload.open = 1;
            payload.tab = arg;
        } else {
            print('[SL_UI] {"ok":false,"error":"usage: sl_ui <open|close|match|defense|diag|report>"}');
            return;
        }

        const player = PlayerResource.GetPlayer(0);
        if (player === undefined || player.IsNull()) {
            print('[SL_UI] {"ok":false,"error":"player_0_unavailable"}');
            return;
        }
        CustomGameEventManager.Send_ServerToPlayer<{
            open?: 0 | 1;
            tab?: "match" | "defense" | "diag" | "report";
        }>(player, "sl_ui_inspect", payload);
        print("[SL_UI] " + json.encode({ ok: true, open: payload.open, tab: payload.tab }));
    }
}
