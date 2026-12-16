import { SL_UI_STRINGS as T } from "../generated/lab_ui_generated";
import { SlDom, setActive, setBtnText, setClass, setEnabled, setScale, setText, setVisible } from "./dom";
import { PHASE } from "./format";
import { isBootGenCurrent, state } from "./state";

const STAGE: Record<SlStage, string> = {
    arena: T.sl_stage_arena, fortress: T.sl_stage_fortress, lair: T.sl_stage_lair,
};

let clockTick: ScheduleID | undefined;
let lastFortressEventSeq = -1;
let lastFortressEpoch = -1;

function twoDigits(n: number): string {
    return n < 10 ? "0" + n : String(n);
}

function pulseCatch(panel: Panel): void {
    panel.RemoveClass("SlCatch");
    panel.AddClass("SlCatch");
}

// Only Lair has a countdown clock. Fortress has no timer.
function showClock(dom: SlDom, duel: SlDuelState): void {
    if (duel.stage !== "lair") return;
    const result = duel.phase === "RESULT";
    const live = duel.phase === "LIVE";
    const end = result ? duel.duelEndTime : live ? Game.GetGameTime() : duel.duelStartTime;
    const elapsed = Math.max(0, end - duel.duelStartTime);
    const remaining = Math.max(0, duel.field.duration - elapsed);
    const survived = duel.winnerSide === "commander" ? duel.field.duration : Math.min(elapsed, duel.field.duration);
    const seconds = result ? Math.floor(survived) : Math.ceil(remaining);
    setText(dom.field.clock, twoDigits(Math.floor(seconds / 60)) + ":" + twoDigits(seconds % 60));
    if (!live || remaining <= 0) return;

    const delay = remaining - Math.ceil(remaining) + 1;
    const epoch = duel.epoch;
    clockTick = $.Schedule(Game.IsGamePaused() ? 1 : delay + 0.02, () => {
        clockTick = undefined;
        const current = state.duel;
        if (isBootGenCurrent() && dom.field.clock.IsValid() && current?.epoch === epoch
            && current.phase === "LIVE" && current.stage === "lair") showClock(dom, current);
    });
}

/** Reconfigure the same top strip on a stage, epoch or phase transition. */
export function enterStage(dom: SlDom, duel: SlDuelState): void {
    if (clockTick !== undefined) $.CancelScheduled(clockTick);
    clockTick = undefined;
    const field = duel.stage !== "arena", fortress = duel.stage === "fortress";
    const prep = duel.phase === "PREP", ready = duel.phase !== "RESETTING";
    for (const { id, btn } of dom.stages) {
        setBtnText(btn, STAGE[id]);
        setActive(btn, duel.stage === id);
        setEnabled(btn, ready);
    }
    setClass(dom.root, "SlField", field);
    setClass(dom.root, "SlFortress", fortress);
    setClass(dom.root, "SlLive", duel.phase === "LIVE");
    setClass(dom.root, "SlResult", duel.phase === "RESULT");
    setVisible(dom.fortress.diffQuick, fortress && prep);
    setVisible(dom.fortress.powerQuick, fortress && prep);
    setEnabled(dom.fortress.diffQuick, fortress && prep);
    setEnabled(dom.fortress.powerQuick, fortress && prep);
    setVisible(dom.settings, !field || (fortress && prep));
    setEnabled(dom.settings, (!field && ready) || (fortress && prep));
    setBtnText(dom.start, duel.stage === "lair" ? T.sl_lair_challenge : T.sl_btn_start);
    setBtnText(dom.reset, T.sl_btn_reset);
    if (!field) return;

    setClass(dom.root, "SlCalibration", false);
    setVisible(dom.intro, false);
    if (!fortress) setVisible(dom.drawer, false);
    setVisible(dom.start, prep);
    setVisible(dom.replay, !prep && ready);
    setVisible(dom.reset, !prep && ready);
    setEnabled(dom.start, prep);
    setEnabled(dom.replay, !prep && ready);
    setEnabled(dom.reset, !prep && ready);
    if (duel.stage === "lair") {
        setText(dom.field.caption, duel.phase === "RESULT" ? T.sl_field_survived : T.sl_field_remaining);
        showClock(dom, duel);
    }
}

function renderFortress(dom: SlDom, duel: SlDuelState): void {
    const f = duel.field;
    const fs = state.settings!.fortress;
    const ft = dom.fortress;
    const prep = duel.phase === "PREP";
    const result = duel.phase === "RESULT";
    const won = duel.winnerSide === "commander";

    setText(ft.ourHeartTitle, T.sl_fortress_radiant);
    setText(ft.enemyHeartTitle, T.sl_fortress_dire);
    const ourMax = Math.max(1, f.ourHeartMaxHp || fs.ourHeartHp);
    const eneMax = Math.max(1, f.enemyHeartMaxHp || fs.enemyHeartHp);
    const ourHp = prep ? ourMax : Math.max(0, f.ourHeartHp);
    const eneHp = prep ? eneMax : Math.max(0, f.enemyHeartHp);
    setText(ft.ourHeartHp, ourHp + " / " + ourMax);
    setText(ft.enemyHeartHp, eneHp + " / " + eneMax);
    setScale(ft.ourHeartFill, ourHp / ourMax);
    setScale(ft.enemyHeartFill, eneHp / eneMax);

    setBtnText(ft.diffQuick, fs.difficulty === "mega" ? T.sl_fortress_diff_mega : T.sl_fortress_diff_base);
    setActive(ft.diffQuick, fs.difficulty === "mega");
    setBtnText(ft.powerQuick, fs.heroPower === "late" ? T.sl_fortress_power_late : T.sl_fortress_power_early);
    setActive(ft.powerQuick, fs.heroPower === "late");

    setClass(ft.streakBox, "Tier1", !result && f.tier === 1);
    setClass(ft.streakBox, "Tier2", !result && f.tier === 2);
    setClass(ft.streakBox, "Tier3", !result && f.tier === 3);
    setClass(ft.streakBox, "Victory", result && won);
    setClass(ft.streakBox, "Defeat", result && !won);

    if (result) {
        setText(ft.streakVal, won ? T.sl_fortress_won : T.sl_fortress_no_rewards);
        setText(ft.streakTier, T.sl_fortress_streak + " " + f.bestStreak);
    } else {
        setText(ft.streakVal, T.sl_fortress_streak + "  " + f.streak);
        const tierLabel = f.tier === 3 ? T.sl_fortress_tier3 + " · " + fs.tierDmg3
            : f.tier === 2 ? T.sl_fortress_tier2 + " · " + fs.tierDmg2
            : f.tier === 1 ? T.sl_fortress_tier1 + " · " + fs.tierDmg1
            : T.sl_fortress_charging + " (" + fs.streakT1 + "/" + fs.streakT2 + "/" + fs.streakT3 + ")";
        setText(ft.streakTier, tierLabel);
    }

    const diffTag = fs.difficulty === "mega" ? T.sl_fortress_diff_mega : T.sl_fortress_diff_base;
    const powerTag = fs.heroPower === "late" ? T.sl_fortress_power_late : T.sl_fortress_power_early;
    setText(
        ft.tally,
        prep
            ? diffTag + "  ·  " + powerTag + "  ·  " + fs.streakT1 + "/" + fs.streakT2 + "/" + fs.streakT3 + " -> " + fs.tierDmg1 + "/" + fs.tierDmg2 + "/" + fs.tierDmg3
            : T.sl_fortress_lh + " " + f.lastHits + "  ·  " + T.sl_fortress_deny + " " + f.denies
                + "  ·  " + T.sl_fortress_miss + " " + f.misses + "  ·  " + T.sl_lair_wave + " " + f.wave,
    );

    const newEvent = lastFortressEpoch === duel.epoch && f.lastEventSeq > lastFortressEventSeq && f.lastEvent !== "";
    lastFortressEpoch = duel.epoch;
    lastFortressEventSeq = f.lastEventSeq;
    if (newEvent && state.settings!.reducedEffects !== 1) {
        if (f.lastEvent === "miss") pulseCatch(ft.ourHeartBox);
        else if (f.lastEvent === "bolt" || f.lastEvent === "heal") pulseCatch(ft.enemyHeartBox);
        else pulseCatch(ft.streakBox);
    }

    setClass(dom.field.hint, "Alert", !prep && !result && f.lastEvent === "miss");
    setClass(dom.field.hint, "Victory", result && won);
    setClass(dom.field.hint, "Bonus", !prep && !result && f.lastEvent === "heal");

    if (result) {
        setText(dom.field.hint, won ? T.sl_fortress_victory : T.sl_fortress_retry);
    } else if (prep) {
        setText(dom.field.hint, T.sl_fortress_prep);
    } else if (f.lastEvent === "miss") {
        setText(dom.field.hint, T.sl_fortress_evt_miss);
    } else if (f.lastEvent === "heal") {
        setText(dom.field.hint, T.sl_fortress_evt_heal);
    } else if (f.lastEvent === "push") {
        setText(dom.field.hint, T.sl_fortress_evt_push);
    } else {
        setText(dom.field.hint, T.sl_fortress_live);
    }
}

/** Called on a field progress publication. No arena statistics or hidden cards are touched. */
export function renderField(dom: SlDom, duel: SlDuelState): void {
    const field = dom.field, f = duel.field;
    const result = duel.phase === "RESULT", won = duel.winnerSide === "commander";
    setClass(field.objective, "Victory", result && won);
    setClass(field.objective, "Defeat", result && !won);
    if (duel.phase === "RESETTING") {
        setText(field.objective, PHASE[duel.phase]);
        setText(field.tally, "");
        setText(field.hint, "");
    } else if (duel.stage === "fortress") {
        renderFortress(dom, duel);
    } else {
        setClass(field.hint, "Alert", false);
        setClass(field.hint, "Victory", false);
        setClass(field.hint, "Bonus", false);
        const prep = duel.phase === "PREP";
        const wave = T.sl_lair_wave + "  " + f.wave;
        setText(field.objective, prep ? T.sl_lair_survive : result ? (won ? T.sl_lair_won : T.sl_lair_lost) : wave);
        setText(field.tally, prep ? T.sl_phase_prep : T.sl_field_kills + "  " + f.kills);
        setText(field.hint, prep ? T.sl_lair_prep : result ? wave : T.sl_field_controls);
    }
}
