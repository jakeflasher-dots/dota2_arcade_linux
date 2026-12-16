import { SL_UI_BOUNDS as B, SL_UI_STRINGS as T, SL_UI_TACTICAL_ACTIONS } from "../generated/lab_ui_generated";
import { MiniStepper, SlDom, Stepper, setText, setBtnText, setActive, setClass, setVisible, setEnabled } from "./dom";
import { getSelectedSide, isBootGenCurrent, state } from "./state";
import { numberText as fmt, nameOf, roleOf, OUTCOME, PHASE, translated } from "./format";

const ORIGIN: Record<SlDamageOrigin, string> = {
    ordinary_attack: "普通攻击", tactical_spell: T.sl_tac_spell_strike,
    diag_magic: "直射术击", diag_physical: "标记物伤", diag_dot: "持续术击", diag_on_hit: "附带法伤",
    cal_magic: "校准术击", cal_scaled_magic: "倍率术击", cal_physical: T.sl_cal_phys_supplement, unknown: "未知来源",
};

// Resolve the drawer's changing captions once alongside the static control pool.
function sectionLabels(dom: SlDom) {
    return {
        phase: dom.label("DrawerPhase"), chance: dom.label("ChanceSectionTitle"),
        arm: dom.label("ArmTitle"), armHint: dom.label("ArmHint"), mode: dom.label("CalMode"),
        tactics: dom.label("TacticState"), probes: dom.label("CalProbesTitle"),
        actions: dom.label("DiagActionsTitle"), onHit: dom.label("DiagOnHitLabel"),
        options: dom.label("OptionsTitle"), damageScope: dom.label("DamageScope"),
    };
}
let headings: ReturnType<typeof sectionLabels>;

export function initDrawer(dom: SlDom): void {
    headings = sectionLabels(dom);
    const tabLabels = {match: T.sl_tab_match, defense: T.sl_tab_defense, diag: T.sl_tab_diag, report: T.sl_tab_report};
    for (const tab of dom.tabs) setBtnText(tab.btn, tabLabels[tab.id]);
    setBtnText(dom.close, T.sl_ui_close);
    setText(dom.label("SideHeading"), T.sl_lbl_side);
    setBtnText(dom.sideCmd, roleOf("commander") + " · " + nameOf("commander"));
    setBtnText(dom.sideEne, roleOf("enemy") + " · " + nameOf("enemy"));
    for (const tag of dom.resetTags) setText(tag, T.sl_reset_required_hint);
    setText(dom.label("DiagResetTagSeed"), "种子仅限备战");
    setText(dom.label("PresetTitle"), T.sl_lbl_preset + " · 双方");
    for (const preset of dom.presets) setText(preset.text, preset.name);
    setText(dom.label("FormTitle"), T.sl_lbl_form);
    setBtnText(dom.melee, T.sl_form_melee);
    setBtnText(dom.ranged, T.sl_form_ranged);
    setText(dom.label("AsTitle"), T.sl_lbl_attack_speed);
    setText(dom.label("DmgTitle"), T.sl_label_dmg);
    setText(dom.label("CapHeading"), T.sl_lbl_stamina_cap + " · 双方");
    setText(dom.label("CapTitle"), "生命上限比");
    setText(dom.label("CmdPoolLabel"), nameOf("commander") + " · " + T.sl_lbl_commander_pool);
    setText(dom.label("InfHpLabel"), "双方 · " + T.sl_lbl_infinite_hp);
    setText(dom.label("PassiveTitle"), T.sl_ui_passive_title);
    setText(dom.label("PassiveSummary"), T.sl_ui_passive_summary);
    setText(dom.label("GuardSummary"), T.sl_ui_guard_tip);
    setText(dom.label("DeflectSummary"), T.sl_ui_deflect_tip);
    setText(dom.label("CalibrationInfo"), T.sl_ui_diag);
    setText(dom.label("GuardTitle"), T.sl_lbl_guard_pct);
    setText(dom.label("DeflectTitle"), T.sl_lbl_deflect_pct);
    setBtnText(dom.born, T.sl_btn_reset_born);
    for (const a of dom.arm) {
        setBtnText(a.btn, a.key === "" ? "不指定" : a.key === "normal" ? "普通命中"
            : a.key === "deflect" ? T.sl_ui_perfect : OUTCOME[a.key]);
    }
    setText(dom.label("CalStepTitle"), "攻击指令");
    setText(dom.label("TacticHeading"), "战术目标 · " + nameOf("enemy"));
    for (const a of SL_UI_TACTICAL_ACTIONS) {
        const effect = a.id === "interrupt" ? T.sl_ui_stun : a.id === "suppress" ? T.sl_ui_silence : "法伤";
        setBtnText(dom.tactics[a.id], a.label + " · " + effect);
    }
    setText(dom.label("SeedTitle"), T.sl_lbl_seed);
    setText(dom.label("ReducedFxLabel"), T.sl_lbl_reduced_fx);
    setText(dom.label("VoiceLabel"), T.sl_lbl_voice);
    for (const a of dom.cal) setBtnText(a.btn, a.label);
    for (const a of dom.diag) setBtnText(a.btn, a.label);
    setText(dom.label("ImpactTitle"), T.sl_diag_section_trace);
    setText(dom.label("TotalsTitle"), T.sl_diag_section_totals);
    setText(dom.trace.breakTitle, T.sl_ui_break_count);
    setText(dom.label("ReportCmd"), nameOf("commander"));
    setText(dom.label("ReportEne"), nameOf("enemy"));

    // Stage 2 · Fortress PREP drawer static captions
    setText(dom.label("FtDrawerTitle"), T.sl_fortress_drawer_title);
    setBtnText(dom.fortress.resetDefaults, T.sl_fortress_reset_defaults);
    setBtnText(dom.fortress.close, T.sl_ui_close);
    setText(dom.label("FtSecLane"), T.sl_fortress_sec_lane);
    setText(dom.label("FtPrepTag"), T.sl_reset_required_hint);
    setText(dom.label("FtDiffTitle"), T.sl_fortress_lbl_diff);
    setBtnText(dom.fortress.diffBase, T.sl_fortress_diff_base_full);
    setBtnText(dom.fortress.diffMega, T.sl_fortress_diff_mega_full);
    setText(dom.label("FtPowerTitle"), T.sl_fortress_lbl_power);
    setBtnText(dom.fortress.powerEarly, T.sl_fortress_power_early_full);
    setBtnText(dom.fortress.powerLate, T.sl_fortress_power_late_full);
    setText(dom.label("FtFormTitle"), T.sl_lbl_form);
    setBtnText(dom.fortress.formMelee, T.sl_form_melee);
    setBtnText(dom.fortress.formRanged, T.sl_form_ranged);
    setText(dom.label("FtSecStreak"), T.sl_fortress_sec_streak);
    setText(dom.label("FtThrTitle"), T.sl_fortress_lbl_thresholds);
    setText(dom.label("FtDmgTitle"), T.sl_fortress_lbl_tier_dmg);
    setText(dom.label("FtSecHeart"), T.sl_fortress_sec_heart);
    setText(dom.label("FtOurHpTitle"), T.sl_fortress_lbl_our_hp);
    setText(dom.label("FtEneHpTitle"), T.sl_fortress_lbl_enemy_hp);
    setText(dom.label("FtMissTitle"), T.sl_fortress_lbl_miss_pen);
    setText(dom.label("FtSecWave"), T.sl_fortress_sec_wave);
    setText(dom.label("FtWaveSecTitle"), T.sl_fortress_lbl_fallback);
    setText(dom.label("FtCleanupTitle"), T.sl_fortress_lbl_cleanup);
    setText(dom.label("FtSummary"), T.sl_fortress_summary);
}

function miniStepper(ui: MiniStepper, enabled: boolean, value: number, min: number, max: number, text = String(value)): void {
    setEnabled(ui.less, enabled && value > min);
    setEnabled(ui.more, enabled && value < max);
    setClass(ui.val, "ReadOnly", !enabled);
    setText(ui.val, text);
}

function stepper(ui: Stepper, enabled: boolean, value: number, min: number, max: number, text = String(value)): void {
    setEnabled(ui.min, enabled && value > min);
    setEnabled(ui.less, enabled && value > min);
    setEnabled(ui.more, enabled && value < max);
    setEnabled(ui.max, enabled && value < max);
    setClass(ui.val, "ReadOnly", !enabled);
    setText(ui.val, text);
}

function toggle(btn: Button, active: 0 | 1, enabled = true): void {
    setActive(btn, active === 1);
    setEnabled(btn, enabled);
    setText(btn.GetChild(1) as LabelPanel, active ? T.sl_on : T.sl_off);
}

export function updateSpeed(dom: SlDom): void {
    const side = getSelectedSide();
    const ss = state.settings![side], f = side === "commander" ? state.p0 : state.enemy;
    const eff = f?.effectiveAttackSpeed ?? ss.effectiveAttackSpeed;
    const interval = f?.secondsPerAttack ?? ss.secondsPerAttack;
    setText(dom.asReadout, T.sl_lbl_effective_speed + " " + fmt(eff, 1)
        + "    间隔 " + (interval > 0 ? interval.toFixed(3) + " 秒" : "—")
        + "    实测 " + (f?.observedAttacksPerSec ?? 0).toFixed(2) + " 次/秒");
}

function renderMatch(dom: SlDom, s: SlSettingsState, side: SlSide, prep: boolean, editable: boolean): void {
    const ss = s[side];
    for (const p of dom.presets) {
        setActive(p.btn, p.id === s.preset);
        setEnabled(p.btn, prep);
        if (p.id === s.preset) setText(dom.presetHint, p.subtitle);
    }
    setActive(dom.melee, ss.form === "melee");
    setActive(dom.ranged, ss.form === "ranged");
    setEnabled(dom.melee, prep);
    setEnabled(dom.ranged, prep);
    stepper(dom.speed, editable, ss.requestedAttackSpeed, B.attackSpeedMin, B.attackSpeedMax);
    for (let i = 0; i < dom.quick.length; i++) {
        setActive(dom.quick[i], B.attackSpeedQuickChoices[i] === ss.requestedAttackSpeed);
        setEnabled(dom.quick[i], editable);
    }
    updateSpeed(dom);
    stepper(dom.damage, editable, ss.attackDamage, B.attackDamageMin, B.attackDamageMax);
    const max = side === "commander" ? state.p0?.maxHp : state.enemy?.maxHp;
    const pct = s.staminaBasePct;
    const initial = max && ss.poolEnabled ? " · " + fmt(max * pct / 100, 1) : "";
    stepper(dom.cap, prep, pct, B.staminaBasePctMin, B.staminaBasePctMax, pct + "%" + initial);
    toggle(dom.pool, s.commander.poolEnabled, prep);
    toggle(dom.inf, s.infiniteHp, editable);
}

function renderDefense(dom: SlDom, s: SlSettingsState, side: SlSide, live: boolean, editable: boolean): void {
    const ss = s[side], name = nameOf(side);
    setText(headings.chance, "防御概率 · " + name);
    for (const c of dom.chances) {
        const value = c.key === "guard" ? ss.guardPct : ss.deflectPct;
        const max = value + ss.chanceRemainingPct;
        stepper(c, editable, value, 0, max, value + "%");
        // The click handler caps an individual rate at 100%. The combined cap belongs to the defender.
        setEnabled(c.more, editable && value < max && Math.min(value + B.chanceStepSmall, 100) <= max);
        setEnabled(c.max, editable && value < max && Math.min(value + B.chanceStepLarge, 100) <= max);
    }
    setText(dom.budget, "已分配 " + (ss.guardPct + ss.deflectPct) + "% / " + ss.chanceCapPct + "%    "
        + T.sl_lbl_chance_budget + " " + ss.chanceRemainingPct + "%");
    setEnabled(dom.born, editable);
    if (s.preset !== "calibration") return;

    // The one-shot override is consumed before the persistent guard setting.
    setText(headings.arm, name + " · " + T.sl_lbl_arm_next);
    for (const a of dom.arm) {
        setEnabled(a.btn, editable);
        setActive(a.btn, a.key === ss.forcedNext);
    }
    const forced = ss.forcedNext;
    const result = forced === "normal" ? "普通命中" : forced === "deflect" ? T.sl_ui_perfect : OUTCOME[forced];
    const hint = forced ? "下次可防御时为" + result + (ss.lockGuard ? "，随后继续锁定格挡。" : "，随后恢复概率判定。")
        : ss.lockGuard ? "已锁定格挡，单次指定优先。破防期间无法格挡。" : T.sl_ui_arm;
    setText(headings.armHint, hint);
    setClass(headings.armHint, "Armed", !!forced || !!ss.lockGuard);
    toggle(dom.lock, ss.lockGuard, editable);
    setBtnText(dom.lock, name + " · " + T.sl_btn_lock_guard);

    const waiting = s.calibrationHold === 1;
    const canStep = live && waiting;
    setText(headings.mode, !editable ? "已结束" : !live ? "开战后可用" : waiting ? "单步待命" : "自动交锋");
    setClass(headings.mode, "Available", canStep);
    setText(dom.calHint, !editable ? "本局已结束，重开恢复单步。" : !live ? "开战后双方待命，可逐次发起普攻。"
        : waiting ? name + "向" + nameOf(side === "commander" ? "enemy" : "commander") + "发起一次普攻。"
        : "双方已自动交锋，重开恢复单步。");
    setEnabled(dom.attack, canStep);
    setEnabled(dom.resume, canStep);
    setBtnText(dom.attack, name + " · " + T.sl_btn_single_attack);
    setBtnText(dom.resume, live && !waiting ? "自动交锋中" : T.sl_btn_resume_auto);
}

function renderDiagnostics(dom: SlDom, s: SlSettingsState, side: SlSide, prep: boolean, live: boolean): void {
    const ss = s[side], name = nameOf(side);
    const calibration = s.preset === "calibration";
    setText(headings.actions, (calibration ? T.sl_diag_section_actions : "命中附伤") + " · " + name);
    setText(headings.options, calibration ? T.sl_diag_section_opts : "随机设置");
    setText(headings.onHit, name + " · " + T.sl_diag_on_hit_toggle);
    if (calibration) {
        setText(headings.damageScope, live ? "作用于所选方" : "开战后可用");
        setText(headings.probes, T.sl_diag_section_cal + " · " + name);
        for (const p of dom.cal) {
            const mr = p.id === "mr_20" || p.id === "mr_0";
            const armor = p.id === "armor_10" || p.id === "armor_0";
            if (mr) setActive(p.btn, (p.id === "mr_0") === (ss.calMagicResistPct === 0));
            if (armor) setActive(p.btn, (p.id === "armor_0") === (ss.calArmor === 0));
            setEnabled(p.btn, live || (prep && (mr || armor)));
        }
        for (const p of dom.diag) {
            setEnabled(p.btn, live);
            if (p.id === "steal_stamina") setBtnText(p.btn, name + " · " + p.label);
        }
    }
    toggle(dom.onHit, ss.diagOnHitEnabled, prep || live);
    stepper(dom.seed, prep, s.seed, B.seedMin, B.seedMax);
    toggle(dom.reduced, s.reducedEffects);
    toggle(dom.voice, s.voiceEnabled);
}

function note(s: SlSettingsState, phase: SlPhase): string {
    if (state.activeTab === "report") return "数值与左栏顺序一致，生命小数结转至下次受击。";
    if (phase === "RESULT") return "本局已结束，返回备战调整下一局。";
    if (s.pendingResetRequired) return T.sl_ui_preponly;
    if (state.activeTab === "match") return phase === "PREP" ? T.sl_ui_select : "攻速、攻击力和无限生命可在交锋中调整。";
    if (state.activeTab === "defense") return s.preset === "calibration"
        ? "单次指定优先于锁定格挡，破防期间无法防御。" : "格挡与完美弹反共用概率上限，互不叠加。";
    return s.preset === "calibration" ? "附伤由所选方打出，其他诊断作用于所选方。" : "随机种子仅限备战，画面与声音随时可调。";
}

export function renderDrawer(dom: SlDom): void {
    setVisible(dom.drawer, state.drawerOpen);
    setActive(dom.settings, state.drawerOpen);
    setVisible(dom.fortress.pane, false);
    if (!state.drawerOpen) return;
    const s = state.settings!, phase = state.duel!.phase;
    const prep = phase === "PREP", live = phase === "LIVE";
    const side = getSelectedSide(), report = state.activeTab === "report";
    for (const tab of dom.tabs) {
        const current = tab.id === state.activeTab;
        setActive(tab.btn, current);
        setVisible(tab.pane, current);
    }
    setClass(dom.root, "SlReport", report);
    setVisible(dom.sideStrip, !report);
    setText(headings.phase, PHASE[phase]);
    setText(dom.drawerNote, note(s, phase));
    if (report) return;
    setActive(dom.sideCmd, side === "commander");
    setActive(dom.sideEne, side === "enemy");
    setEnabled(dom.sideCmd, phase !== "RESETTING");
    setEnabled(dom.sideEne, phase !== "RESETTING");
    if (state.activeTab === "match") renderMatch(dom, s, side, prep, prep || live);
    else if (state.activeTab === "defense") renderDefense(dom, s, side, live, prep || live);
    else renderDiagnostics(dom, s, side, prep, live);
}

export function renderFortressDrawer(dom: SlDom): void {
    setVisible(dom.drawer, state.drawerOpen);
    setActive(dom.settings, state.drawerOpen);
    if (!state.drawerOpen) return;
    const s = state.settings!, phase = state.duel!.phase;
    const prep = phase === "PREP";
    const f = s.fortress;
    const fb = B.fortress;
    const ft = dom.fortress;

    for (const tab of dom.tabs) setVisible(tab.pane, false);
    setVisible(ft.pane, true);
    setClass(dom.root, "SlReport", false);
    setText(headings.phase, PHASE[phase]);
    setText(dom.drawerNote, T.sl_fortress_drawer_note);

    setEnabled(ft.resetDefaults, prep);
    setActive(ft.diffBase, f.difficulty === "base");
    setActive(ft.diffMega, f.difficulty === "mega");
    setEnabled(ft.diffBase, prep);
    setEnabled(ft.diffMega, prep);
    setActive(ft.powerEarly, f.heroPower === "early");
    setActive(ft.powerLate, f.heroPower === "late");
    setEnabled(ft.powerEarly, prep);
    setEnabled(ft.powerLate, prep);
    setActive(ft.formMelee, s.commander.form === "melee");
    setActive(ft.formRanged, s.commander.form === "ranged");
    setEnabled(ft.formMelee, prep);
    setEnabled(ft.formRanged, prep);

    miniStepper(ft.t1, prep, f.streakT1, fb.streakThresholdMin, f.streakT2 - 1);
    miniStepper(ft.t2, prep, f.streakT2, f.streakT1 + 1, f.streakT3 - 1);
    miniStepper(ft.t3, prep, f.streakT3, f.streakT2 + 1, fb.streakThresholdMax);
    miniStepper(ft.d1, prep, f.tierDmg1, fb.streakDamageMin, fb.streakDamageMax);
    miniStepper(ft.d2, prep, f.tierDmg2, fb.streakDamageMin, fb.streakDamageMax);
    miniStepper(ft.d3, prep, f.tierDmg3, fb.streakDamageMin, fb.streakDamageMax);

    stepper(ft.ourHp, prep, f.ourHeartHp, fb.ourHeartHpMin, fb.ourHeartHpMax);
    stepper(ft.enemyHp, prep, f.enemyHeartHp, fb.enemyHeartHpMin, fb.enemyHeartHpMax);
    stepper(ft.missPen, prep, f.missPenalty, fb.missPenaltyMin, fb.missPenaltyMax);
    stepper(ft.waveSec, prep, f.fallbackWaveSec, fb.fallbackWaveMin, fb.fallbackWaveMax, f.fallbackWaveSec + "s");
    stepper(ft.cleanup, prep, f.cleanupAllyMult, fb.cleanupMultMin, fb.cleanupMultMax, fmt(f.cleanupAllyMult, 1) + "x");
}

let probeReset: ScheduleID | undefined;
let probeReadyAt = -1;

function setProbeState(dom: SlDom, active: boolean, cooling: boolean): void {
    for (const action of SL_UI_TACTICAL_ACTIONS) setEnabled(dom.tactics[action.id], active && !cooling);
    setClass(headings.tactics, "Available", active && !cooling);
    setClass(headings.tactics, "Cooling", cooling);
    setText(headings.tactics, !active ? "开战后可用" : cooling ? "共享冷却中" : "就绪");
}

// One wake-up at the server's shared deadline. No background clock or unit reads.
export function updateProbes(dom: SlDom): void {
    const duel = state.duel!;
    if (state.settings?.preset !== "calibration") return;
    const active = duel.phase === "LIVE";
    const readyAt = active ? duel.tacticalCooldownReadyAt : 0;
    const wait = active ? readyAt - Game.GetGameTime() : 0;
    setProbeState(dom, active, wait > 0);
    if (probeReset !== undefined) {
        if (probeReadyAt === readyAt && wait > 0) return;
        $.CancelScheduled(probeReset);
        probeReset = undefined;
    }
    if (wait <= 0) return;
    probeReadyAt = readyAt;
    const epoch = duel.epoch;
    probeReset = $.Schedule(wait + 0.02, () => {
        probeReset = undefined;
        const current = state.duel;
        if (!isBootGenCurrent() || !state.drawerOpen || state.activeTab !== "defense" ||
            state.settings?.preset !== "calibration" || !current || current.epoch !== epoch || current.phase !== "LIVE") return;
        if (current.tacticalCooldownReadyAt === readyAt) setProbeState(dom, true, false);
    });
}

function totals(rows: SlDom["trace"]["rows"], side: SlSide, t: SlSideTotals): void {
    setText(rows[0][side], fmt(t.actualHpLost) + " / " + fmt(t.potentialHpOwed));
    setText(rows[1][side], fmt(t.staminaAbsorbed) + " / " + fmt(t.staminaExtraErosion));
    setText(rows[2][side], fmt(t.explicitDrains) + " / " + fmt(t.staminaRestored));
    setText(rows[3][side], fmt(t.staminaGranted) + " / " + fmt(t.staminaStolenIn) + " / " + fmt(t.staminaStolenOut));
    setText(rows[4][side], t.attackRecordsCreated + " / " + t.attackImpacts);
    setText(rows[5][side], t.naturalRolls + " / " + t.forcedOutcomes);
    setText(rows[6][side], t.normalHits + " / " + t.guards + " / " + t.deflects);
    setText(rows[7][side], String(t.breaksTaken));
    setText(rows[8][side], [t.recoveriesOpened, t.recoveriesFull, t.recoveriesSoft, t.recoveriesCancelled].join(" / "));
    setText(rows[9][side], t.primaryCuesRendered + " / " + t.cuesSuppressed);
}

export function renderReport({trace: ui}: SlDom): void {
    const s = state.summary;
    const t = s?.lastImpact, c = s?.lastClash;
    setClass(ui.head, "Deflected", t?.outcome === "deflect");
    setClass(ui.flags, "Broken", t?.barBroken === 1);
    setClass(ui.link, "Matched", c?.matched === 1);
    if (t) {
        const result = t.origin === "ordinary_attack" ? " · " + (t.outcome === "deflect" ? T.sl_ui_perfect : OUTCOME[t.outcome]) : "";
        setText(ui.head, "#" + t.serial + "    " + nameOf(t.attackerSide) + " 攻 " + nameOf(t.defenderSide) + "    "
            + (ORIGIN[t.origin] ?? t.origin) + result + (t.forced ? " · 指定" : ""));
        setText(ui.damage, "伤害    原始 " + fmt(t.rawDamage) + "    防御后 " + fmt(t.postDefenseDamage) + "    结算前 " + fmt(t.filterInputDamage));
        setText(ui.split, "架势    吸收 " + fmt(t.staminaBlocked) + "    额外 " + fmt(t.staminaExtraErosion)
            + "    共扣 " + fmt(t.staminaSpent) + "    剩余 " + fmt(t.staminaAfter));
        setText(ui.hp, "生命    应扣 " + fmt(t.hpOwed) + "    实扣 " + fmt(t.actualHpLost) + "    结转 " + fmt(t.hpCarryAfter, 4));
        const flag = t.barBroken ? T.sl_banner_break : t.recoveryOpened ? T.sl_banner_rally_open : "架势状态未变";
        setText(ui.flags, flag + (t.note ? "    " + translated("sl_trace_" + t.note, T.sl_trace_unknown) : ""));
    } else {
        setText(ui.head, T.sl_ui_no_hit);
        setText(ui.damage, "伤害    原始 —    防御后 —    结算前 —");
        setText(ui.split, "架势    吸收 —    额外 —    共扣 —    剩余 —");
        setText(ui.hp, "生命    应扣 —    实扣 —    结转 —");
        setText(ui.flags, "");
    }

    if (c) {
        const pair = c.prevSerial > 0 ? "#" + c.prevSerial + " / #" + c.currSerial : "#" + c.currSerial;
        const interval = c.prevSerial > 0 ? "    " + c.deltaSec.toFixed(3) + " 秒" : "";
        setText(ui.link, (c.matched ? T.sl_ui_match : T.sl_ui_missing) + "    " + pair + "    "
            + c.direction.replace("->", " 至 ") + interval);
        setText(ui.effects, "特效 " + (c.visualRendered ? "已播" : "未播") + "    音效 " + (c.audioPlayed ? "已播" : "未播")
            + (c.reason ? "    " + translated("sl_trace_" + c.reason, T.sl_trace_unknown) : ""));
    } else {
        setText(ui.link, T.sl_ui_no_clash);
        setText(ui.effects, "");
    }

    if (!s?.commander || !s.enemy) {
        setText(ui.totals, "等待本局统计");
        for (const row of ui.rows) {
            setText(row.commander, "—");
            setText(row.enemy, "—");
        }
        return;
    }
    setText(ui.totals, "对刀 " + s.clashMatches + "    特效 " + s.clashVisualsRendered
        + "    音效 " + s.clashAudioPlayed + "    未知来源 " + s.unknownSourceCount);
    totals(ui.rows, "commander", s.commander);
    totals(ui.rows, "enemy", s.enemy);
}
