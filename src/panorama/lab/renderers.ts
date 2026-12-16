import { SL_UI_BOUNDS as B, SL_UI_STRINGS as T } from "../generated/lab_ui_generated";
import { SlDom, setText, setBtnText, setVisible, setEnabled, setClass } from "./dom";
import { renderFighter, renderTotals } from "./duel";
import { enterStage, renderField } from "./stages";
import { frameStage } from "./camera";
import { initDrawer, renderDrawer, renderFortressDrawer, renderReport, updateSpeed, updateProbes } from "./drawer";
import { PHASE, translated } from "./format";
import {
    getLastSelectedCommanderEnt, getSelectedSide, isBootGenCurrent, isInitialCameraFramed,
    markInitialCameraFramed, scheduleGuarded, setLastSelectedCommanderEnt, SlDirtyKey, state,
} from "./state";

export function initStaticLabels(dom: SlDom): void {
    setText(dom.title, T.sl_title);
    setBtnText(dom.replay, T.sl_btn_replay);
    setBtnText(dom.walk, T.sl_btn_walk);
    setBtnText(dom.settings, T.sl_btn_settings);
    for (const card of [dom.commander, dom.enemy]) {
        setText(card.vulnerability, T.sl_ui_vulnerability);
        const x = card === dom.enemy ? 100 - B.recoveryThresholdPct : B.recoveryThresholdPct;
        card.threshold.style.x = x + "%";
    }
    initDrawer(dom);
}

function renderHeader(dom: SlDom): void {
    const duel = state.duel!, s = state.settings!;
    const preset = dom.presets.find(p => p.id === s.preset);
    const prep = duel.phase === "PREP", result = duel.phase === "RESULT";
    const ready = duel.phase !== "RESETTING";
    const showInspector = s.preset === "calibration";
    setText(dom.phase, PHASE[duel.phase]);
    setText(dom.preset, preset?.name ?? "");
    setClass(dom.root, "SlCalibration", showInspector);
    setVisible(dom.start, prep);
    setVisible(dom.replay, !prep);
    setVisible(dom.walk, prep);
    setVisible(dom.reset, !prep);
    setEnabled(dom.start, prep);
    setEnabled(dom.replay, ready);
    setEnabled(dom.reset, ready && !prep);
    setVisible(dom.intro, !state.drawerOpen && (prep || result));
    if (prep) {
        setText(dom.introTitle, preset?.name ?? "");
        setText(dom.introLine, preset?.subtitle ?? "");
        setText(dom.introHint, showInspector ? T.sl_ui_calibration
            : s.infiniteHp ? T.sl_ui_infinite_hint : T.sl_ui_passive);
    }
    if (result) {
        const winner = duel.winnerSide === "commander" ? T.sl_banner_win_commander :
            duel.winnerSide === "enemy" ? T.sl_banner_win_enemy : T.sl_phase_result;
        const length = Math.max(0, duel.duelEndTime - duel.duelStartTime).toFixed(1);
        setText(dom.introTitle, winner);
        setText(dom.introLine, "交锋 " + length + " 秒     对刀 " + (state.summary?.clashMatches ?? 0) + " 次");
        const c = state.summary?.commander, e = state.summary?.enemy;
        const guards = (c?.guards ?? 0) + (e?.guards ?? 0);
        const deflects = (c?.deflects ?? 0) + (e?.deflects ?? 0);
        setText(dom.introHint, T.sl_outcome_guard + " " + guards + "     " + T.sl_ui_perfect + " " + deflects);
    }
}

// One hide operation for each new transient. There is no background refresh.
let bannerEpoch = -1;
let bannerTime = -1;
let bannerCode = "";
let lastRejection = -1;
let hideBanner: ScheduleID | undefined;
let hideRejection: ScheduleID | undefined;

function renderNotices(dom: SlDom): void {
    const d = state.duel!, rejection = state.settings!.rejection;
    const alert = d.capacityExhaustedReason;
    const code = alert || (d.phase === "LIVE" ? d.bannerCode : "");
    const newEpoch = bannerEpoch !== d.epoch;
    if (newEpoch || code !== bannerCode || d.bannerTime !== bannerTime) {
        bannerEpoch = d.epoch;
        bannerCode = code;
        bannerTime = d.bannerTime;
        if (hideBanner !== undefined) $.CancelScheduled(hideBanner);
        hideBanner = undefined;
        const remaining = d.bannerTime + 1.15 - Game.GetGameTime();
        const text = alert ? T.sl_ui_interrupted + alert : code && remaining > 0 ? translated(code, d.bannerText) : "";
        setClass(dom.callout, "SignalGold", code === "sl_banner_rally_open" || code === "sl_banner_rally_soft");
        setClass(dom.callout, "SignalRed", !!alert || code === "sl_banner_break");
        setVisible(dom.callout, !!text);
        if (text) setText(dom.calloutText, text);
        if (text && !alert) hideBanner = $.Schedule(remaining, () => {
            hideBanner = undefined;
            if (isBootGenCurrent() && dom.callout.IsValid()) setVisible(dom.callout, false);
        });
    }
    const requestId = rejection?.requestId ?? -1;
    if (!newEpoch && requestId === lastRejection) return;
    lastRejection = requestId;
    if (hideRejection !== undefined) $.CancelScheduled(hideRejection);
    hideRejection = undefined;
    const remaining = rejection ? rejection.gameTime + 2.8 - Game.GetGameTime() : 0;
    setVisible(dom.rejection, remaining > 0);
    if (!rejection || remaining <= 0) return;
    setText(dom.rejectionText, translated(rejection.code, rejection.message || T.sl_ui_issue));
    hideRejection = $.Schedule(remaining, () => {
        hideRejection = undefined;
        if (isBootGenCurrent() && dom.rejection.IsValid()) setVisible(dom.rejection, false);
    });
}

function selectIfUnclaimed(ent: number): void {
    const duel = state.duel;
    if (!duel || duel.commanderEntIndex !== ent || !Entities.IsValidEntity(ent as EntityIndex)) return;
    const selected = Players.GetLocalPlayerPortraitUnit();
    if (selected !== ent && (duel.enemyEntIndex <= 0 || selected !== duel.enemyEntIndex)) GameUI.SelectUnit(ent as EntityIndex, false);
}

// Show the belfry once while the initial selection settles. The native camera
// interpolates the return trip. Any button or phase change can interrupt it.
let opening = false;
export function skipOpeningView(): void {
    if (!opening) return;
    opening = false;
    frameStage(0.12);
}

export function refocusStage(): void {
    opening = false;
    frameStage(0.06);
    const commander = state.duel?.commanderEntIndex ?? 0;
    if (commander > 0) selectIfUnclaimed(commander);
}

let lastEnemy = -1;
let lastStage: SlStage | undefined;

// Reacquire the portrait if a form swap parks the inspected body. An active selection
// on either side belongs to the viewer. Only deployment and form changes need a read.
function syncSelection(duel: SlDuelState, entered: boolean): void {
    const commander = duel.commanderEntIndex;
    if (commander <= 0 || duel.phase === "RESETTING") return;
    const initial = !isInitialCameraFramed();
    const commanderChanged = commander !== getLastSelectedCommanderEnt();
    const jumped = lastStage !== duel.stage;
    lastStage = duel.stage;
    if (!jumped && !initial && !entered && !commanderChanged && lastEnemy === duel.enemyEntIndex) return;
    lastEnemy = duel.enemyEntIndex;
    if (initial) {
        markInitialCameraFramed();
        opening = duel.stage === "arena" && duel.phase === "PREP" && !state.settings?.reducedEffects && B.openingPanSec > 0;
        if (opening) {
            const [x, , z] = B.cameraMid;
            GameUI.SetCameraTarget(-1 as EntityIndex);
            GameUI.SetCameraTargetPosition([x, B.gateY, z], 0);
            scheduleGuarded(0.55, () => {
                if (opening) frameStage(B.openingPanSec);
            });
            scheduleGuarded(0.55 + B.openingPanSec, () => { opening = false; });
        }
    } else if (entered || commanderChanged) {
        opening = false;
    }
    setLastSelectedCommanderEnt(commander);
    selectIfUnclaimed(commander);
    if (!opening && (jumped || entered || initial || commanderChanged)) {
        // Cut to the requested view without attaching the camera to a moving unit.
        frameStage(jumped && !initial ? .008 : .12);
    }
    scheduleGuarded(0.12, () => selectIfUnclaimed(commander));
    scheduleGuarded(0.35, () => selectIfUnclaimed(commander));
}

let phase: SlPhase | undefined;
let epoch = -1;

export function renderDirty(dom: SlDom, dirty: ReadonlySet<SlDirtyKey>): void {
    const duel = state.duel!;
    // Replays can coalesce RESETTING and LIVE in the same NetTable flush.
    const phaseChange = epoch !== duel.epoch || phase !== duel.phase;
    epoch = duel.epoch;
    // Decide after both shards have arrived, so a replay cannot hide the single-attack controls.
    const arena = duel.stage === "arena";
    if (duel.stage === "lair" || (duel.stage === "fortress" && duel.phase !== "PREP")) {
        state.drawerOpen = false;
    } else if (arena && phaseChange && duel.phase === "LIVE") {
        if (state.settings?.preset === "calibration") {
            state.drawerOpen = true;
            if (state.activeTab === "match") state.activeTab = "defense";
        } else state.drawerOpen = false;
    }
    const chrome = dirty.has("settings") || dirty.has("ui") || phaseChange;
    const compact = !arena || (duel.phase === "LIVE" && !state.drawerOpen);
    if (phaseChange) enterStage(dom, duel);
    if (chrome) {
        setClass(dom.root, "SlCompact", compact);
        setClass(dom.root, "SlReduced", state.settings!.reducedEffects === 1);
    }
    phase = duel.phase;
    if (dirty.has("duel")) {
        syncSelection(duel, phaseChange && (phase === "PREP" || phase === "LIVE"));
    }
    if (chrome || dirty.has("duel")) renderNotices(dom);
    if (!arena) {
        if (phaseChange || dirty.has("duel") || (duel.stage === "fortress" && dirty.has("settings"))) {
            renderField(dom, duel);
        }
        if (duel.stage === "fortress" && chrome) {
            renderFortressDrawer(dom);
        }
        return;
    }
    if (chrome || (phase === "RESULT" && dirty.has("summary"))) renderHeader(dom);
    if (chrome || dirty.has("summary")) renderTotals(dom);
    if (!compact) {
        if (chrome || dirty.has("p0")) renderFighter(dom, "commander");
        if (chrome || dirty.has("enemy")) renderFighter(dom, "enemy");
    }
    if (chrome) renderDrawer(dom);
    if (state.drawerOpen) {
        if (state.activeTab === "defense" && (chrome || dirty.has("duel"))) updateProbes(dom);
        if (state.activeTab === "report" && (chrome || dirty.has("summary"))) renderReport(dom);
        if (!chrome && state.activeTab === "match" && dirty.has(getSelectedSide() === "commander" ? "p0" : "enemy")) updateSpeed(dom);
    }
}
