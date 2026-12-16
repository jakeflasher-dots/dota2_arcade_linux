import { SL_UI_BOUNDS as B, SL_UI_STRINGS as T, SL_UI_TACTICAL_ACTIONS } from "../generated/lab_ui_generated";
import { MiniStepper, SlDom, Stepper, setBtnText, tooltip } from "./dom";
import { refocusStage, skipOpeningView } from "./renderers";
import { allocateRequestId, getCurrentEpoch, getSelectedSide, isBootGenCurrent, setActiveTab, setDrawerOpen, state } from "./state";

function send(op: SlControlOp, side?: SlSide, key?: string, value?: number | string): void {
    const payload: SlControlPayload = { epoch: getCurrentEpoch(), requestId: allocateRequestId(), op };
    if (side !== undefined) payload.side = side;
    if (key !== undefined) payload.key = key;
    if (value !== undefined) payload.value = value;
    GameEvents.SendCustomGameEventToServer("sl_control", payload);
}

export function sendHandshake(): void {
    send("handshake");
}

function click(button: Button, action: () => void): void {
    button.SetPanelEvent("onactivate", () => {
        if (button.enabled && isBootGenCurrent() && state.settings && state.duel && state.duel.phase !== "RESETTING") {
            $.DispatchEvent("DOTAHideTextTooltip");
            skipOpeningView();
            action();
        }
    });
}

function stepper(ui: Stepper, small: number, large: number, action: (delta: number) => void, suffix = ""): void {
    function bind(button: Button, delta: number): void {
        setBtnText(button, (delta > 0 ? "+" : "") + delta + suffix);
        click(button, () => action(delta));
    }
    bind(ui.min, -large);
    bind(ui.less, -small);
    bind(ui.more, small);
    bind(ui.max, large);
}

function miniStepper(ui: MiniStepper, step: number, action: (delta: number) => void): void {
    click(ui.less, () => action(-step));
    click(ui.more, () => action(step));
}

function adjust(op: SlControlOp, cur: number, delta: number, min: number, max: number, side?: SlSide, key?: string): void {
    const value = Math.max(min, Math.min(max, cur + delta));
    if (value !== cur) send(op, side, key, value);
}

function adjustFortress(key: SlFortressOptionKey, cur: number, delta: number, min: number, max: number, precision = 0): void {
    const raw = Math.max(min, Math.min(max, cur + delta));
    const scale = precision > 0 ? Math.pow(10, precision) : 1;
    const value = Math.round(raw * scale) / scale;
    if (value !== cur) send("set_fortress_option", undefined, key, value);
}

function sideSettings(): SlSideSettings {
    return state.settings![getSelectedSide()];
}

export function bindAllActions(dom: SlDom): void {
    for (const { id, btn } of dom.stages) {
        click(btn, () => {
            if (state.duel!.stage === id) refocusStage();
            else send("select_stage", undefined, undefined, id);
        });
        btn.SetPanelEvent("onmouseover", () => $.DispatchEvent("DOTAShowTextTooltip", btn,
            state.duel?.stage === id ? T.sl_stage_focus : T.sl_stage_switch));
        btn.SetPanelEvent("onmouseout", () => $.DispatchEvent("DOTAHideTextTooltip"));
    }
    const ft = dom.fortress;
    const fb = B.fortress;
    click(ft.diffQuick, () => {
        const next: SlFortressDifficulty = state.settings!.fortress.difficulty === "base" ? "mega" : "base";
        send("set_fortress_option", undefined, "difficulty", next);
    });
    click(ft.powerQuick, () => {
        const next: SlFortressPower = state.settings!.fortress.heroPower === "early" ? "late" : "early";
        send("set_fortress_option", undefined, "heroPower", next);
    });
    tooltip(ft.diffQuick, T.sl_fortress_diff_tip);
    tooltip(ft.powerQuick, T.sl_fortress_power_tip);
    click(ft.resetDefaults, () => send("set_fortress_option", undefined, "resetDefaults"));
    click(ft.close, () => setDrawerOpen(false));
    click(ft.diffBase, () => send("set_fortress_option", undefined, "difficulty", "base"));
    click(ft.diffMega, () => send("set_fortress_option", undefined, "difficulty", "mega"));
    click(ft.powerEarly, () => send("set_fortress_option", undefined, "heroPower", "early"));
    click(ft.powerLate, () => send("set_fortress_option", undefined, "heroPower", "late"));
    click(ft.formMelee, () => send("set_form", "commander", undefined, "melee"));
    click(ft.formRanged, () => send("set_form", "commander", undefined, "ranged"));
    miniStepper(ft.t1, fb.streakThresholdStep, delta =>
        adjustFortress("streakT1", state.settings!.fortress.streakT1, delta, fb.streakThresholdMin, fb.streakThresholdMax));
    miniStepper(ft.t2, fb.streakThresholdStep, delta =>
        adjustFortress("streakT2", state.settings!.fortress.streakT2, delta, fb.streakThresholdMin, fb.streakThresholdMax));
    miniStepper(ft.t3, fb.streakThresholdStep, delta =>
        adjustFortress("streakT3", state.settings!.fortress.streakT3, delta, fb.streakThresholdMin, fb.streakThresholdMax));
    miniStepper(ft.d1, fb.streakDamageStep, delta =>
        adjustFortress("tierDmg1", state.settings!.fortress.tierDmg1, delta, fb.streakDamageMin, fb.streakDamageMax));
    miniStepper(ft.d2, fb.streakDamageStep, delta =>
        adjustFortress("tierDmg2", state.settings!.fortress.tierDmg2, delta, fb.streakDamageMin, fb.streakDamageMax));
    miniStepper(ft.d3, fb.streakDamageStep, delta =>
        adjustFortress("tierDmg3", state.settings!.fortress.tierDmg3, delta, fb.streakDamageMin, fb.streakDamageMax));
    stepper(ft.ourHp, fb.heartHpStep, fb.heartHpStep * 3, delta =>
        adjustFortress("ourHeartHp", state.settings!.fortress.ourHeartHp, delta, fb.ourHeartHpMin, fb.ourHeartHpMax));
    stepper(ft.enemyHp, fb.heartHpStep, fb.heartHpStep * 5, delta =>
        adjustFortress("enemyHeartHp", state.settings!.fortress.enemyHeartHp, delta, fb.enemyHeartHpMin, fb.enemyHeartHpMax));
    stepper(ft.missPen, fb.missPenaltyStep, fb.missPenaltyStep * 2, delta =>
        adjustFortress("missPenalty", state.settings!.fortress.missPenalty, delta, fb.missPenaltyMin, fb.missPenaltyMax));
    stepper(ft.waveSec, fb.fallbackWaveStep, fb.fallbackWaveStep * 5, delta =>
        adjustFortress("fallbackWaveSec", state.settings!.fortress.fallbackWaveSec, delta, fb.fallbackWaveMin, fb.fallbackWaveMax), "s");
    stepper(ft.cleanup, fb.cleanupMultStep, fb.cleanupMultStep * 2, delta =>
        adjustFortress("cleanupAllyMult", state.settings!.fortress.cleanupAllyMult, delta, fb.cleanupMultMin, fb.cleanupMultMax, 1), "x");

    click(dom.start, () => send("start_duel"));
    click(dom.replay, () => send("replay_duel"));
    click(dom.walk, () => {
        if (state.drawerOpen) setDrawerOpen(false);
        send("preview_walk");
    });
    click(dom.reset, () => send("reset_prep"));
    click(dom.settings, () => setDrawerOpen(!state.drawerOpen));
    click(dom.close, () => setDrawerOpen(false));
    dom.start.SetPanelEvent("onmouseover", () => $.DispatchEvent("DOTAShowTextTooltip", dom.start,
        state.duel?.stage === "lair" ? T.sl_lair_prep
            : state.duel?.stage === "fortress" ? T.sl_fortress_prep : T.sl_ui_play));
    dom.start.SetPanelEvent("onmouseout", () => $.DispatchEvent("DOTAHideTextTooltip"));
    tooltip(dom.replay, T.sl_ui_replay);
    tooltip(dom.walk, T.sl_ui_walk);
    tooltip(dom.reset, T.sl_ui_reset);
    tooltip(dom.inf, T.sl_ui_infinite);
    tooltip(dom.pool, T.sl_ui_pools_tip);
    tooltip(dom.attack, T.sl_ui_cal_attack);
    tooltip(dom.lock, T.sl_ui_cal_lock);
    for (const action of SL_UI_TACTICAL_ACTIONS) {
        const btn = dom.tactics[action.id];
        click(btn, () => send("tactical_action", undefined, action.id));
        tooltip(btn, action.desc);
    }
    for (const tab of dom.tabs) click(tab.btn, () => setActiveTab(tab.id));
    for (const preset of dom.presets) {
        click(preset.btn, () => send("select_preset", undefined, preset.id));
        tooltip(preset.btn, preset.subtitle);
    }
    click(dom.sideCmd, () => send("set_selected_side", "commander"));
    click(dom.sideEne, () => send("set_selected_side", "enemy"));
    click(dom.melee, () => send("set_form", getSelectedSide(), undefined, "melee"));
    click(dom.ranged, () => send("set_form", getSelectedSide(), undefined, "ranged"));

    stepper(dom.speed, B.attackSpeedStep, B.attackSpeedStep * 5, delta =>
        adjust("set_attack_speed", sideSettings().requestedAttackSpeed, delta, B.attackSpeedMin, B.attackSpeedMax, getSelectedSide()));
    dom.quick.forEach((button, i) => {
        const speed = B.attackSpeedQuickChoices[i];
        setBtnText(button, String(speed));
        click(button, () => send("set_attack_speed", getSelectedSide(), undefined, speed));
    });
    stepper(dom.damage, B.attackDamageStep, B.attackDamageStepLarge, delta =>
        adjust("set_attack_damage", sideSettings().attackDamage, delta, B.attackDamageMin, B.attackDamageMax, getSelectedSide()));
    stepper(dom.cap, B.staminaBasePctStep, B.staminaBasePctStep * 5, delta =>
        adjust("set_stamina_base_pct", state.settings!.staminaBasePct, delta, B.staminaBasePctMin, B.staminaBasePctMax), "%");
    click(dom.pool, () => send("set_pool_enabled", "commander", undefined, state.settings!.commander.poolEnabled ? 0 : 1));
    click(dom.inf, () => send("set_infinite_hp", undefined, undefined, state.settings!.infiniteHp ? 0 : 1));

    for (const c of dom.chances) {
        stepper(c, B.chanceStepSmall, B.chanceStepLarge, delta => {
            const ss = sideSettings();
            const pct = c.key === "guard" ? ss.guardPct : ss.deflectPct;
            // Deliberately leave total-cap validation to the server so an invalid request has a visible reason.
            adjust("set_chance", pct, delta, 0, 100, getSelectedSide(), c.key);
        });
    }
    click(dom.born, () => send("reset_born_chances", getSelectedSide()));
    for (const {key, btn} of dom.arm) {
        click(btn, () => send("arm_forced_defense", getSelectedSide(), undefined, key));
        if (key === "guard") tooltip(btn, T.sl_ui_guard_tip);
        if (key === "deflect") tooltip(btn, T.sl_ui_deflect_tip);
    }
    click(dom.attack, () => send("single_attack", getSelectedSide()));
    click(dom.lock, () => send("set_lock_guard", getSelectedSide(), undefined, sideSettings().lockGuard ? 0 : 1));
    click(dom.resume, () => send("resume_auto"));
    for (const p of dom.cal) {
        click(p.btn, () => send("cal_probe", getSelectedSide(), p.id));
        if (p.id === "rem_10" || p.id === "exact_half") tooltip(p.btn, T.sl_ui_cal_rem);
    }
    for (const p of dom.diag) click(p.btn, () => send("diag_action", getSelectedSide(), p.id));
    click(dom.onHit, () => send("set_diag_on_hit", getSelectedSide(), undefined, sideSettings().diagOnHitEnabled ? 0 : 1));
    stepper(dom.seed, B.seedStep, B.seedStepLarge, delta => adjust("set_seed", state.settings!.seed, delta, B.seedMin, B.seedMax));
    click(dom.reduced, () => send("set_reduced_effects", undefined, undefined, state.settings!.reducedEffects ? 0 : 1));
    click(dom.voice, () => send("set_voice_enabled", undefined, undefined, state.settings!.voiceEnabled ? 0 : 1));
}
