import { SL_UI_CAL_PROBES, SL_UI_DIAG_ACTIONS, SL_UI_PRESETS } from "../generated/lab_ui_generated";

export const CHANCES = ["guard", "deflect"] as const;
export const FORCED = ["", "normal", "guard", "deflect"] as const;
export const TABS = ["match", "defense", "diag", "report"] as const;
const STAGES = ["arena", "fortress", "lair"] as const;
const upper = (s: string) => s[0].toUpperCase() + s.substring(1);

/** Only resolve the static pool once. Game-facing updates use these handles. */
export function resolveDom() {
    const root = $.GetContextPanel();
    const el = (id: string) => {
        const node = root.FindChildTraverse("Sl" + id);
        if (!node) throw new Error("Missing HUD panel #Sl" + id);
        return node;
    };
    const label = (id: string) => el(id) as LabelPanel;
    const btn = (id: string) => el(id) as Button;
    const stepper = (prefix: string, small: number, large: number) => ({
        less: btn(prefix + "M" + small), more: btn(prefix + "P" + small),
        min: btn(prefix + "M" + large), max: btn(prefix + "P" + large),
        val: label(prefix + "Val"),
    });
    const stepper4 = (prefix: string) => ({
        min: btn(prefix + "FarM"), less: btn(prefix + "NearM"),
        more: btn(prefix + "NearP"), max: btn(prefix + "FarP"),
        val: label(prefix + "Val"),
    });
    const miniStepper = (prefix: string) => ({
        less: btn(prefix + "M"), more: btn(prefix + "P"), val: label(prefix + "Val"),
    });
    function fighter(prefix: "CardCmd" | "CardEne") {
        const part = (id: string) => el(prefix + id);
        const text = (id: string) => label(prefix + id);
        const status = (id: string) => ({ box: part(id + "Pill"), text: text(id + "Label") });
        return {
            card: part(""), name: text("Name"), form: text("Form"), state: text("StateLabel"),
            hp: text("HpText"), hpFill: part("HpFill"), hpTrail: part("HpTrail"), def: text("DefTag"),
            stamina: text("StamText"), fill: part("StamFill"), trail: part("StamTrail"), track: part("StamTrack"),
            threshold: part("Threshold"), capacity: text("Capacity"),
            vulnerability: text("Vulnerability"),
            guard: text("Guard"), deflect: text("Deflect"),
            rally: part("RallyCue"), broken: part("ExposedCue"),
            momentum: status("Mom"), silenced: status("Silence"),
            slowed: status("Slow"), stunned: status("Stun"), forced: status("Forced"),
        };
    }
    return {
        root, label, btn,
        stages: STAGES.map(id => ({ id, btn: btn("Stage" + upper(id)) })),
        field: {
            objective: label("FieldObjective"), clock: label("FieldClock"), caption: label("ClockCaption"),
            tally: label("FieldTally"), hint: label("FieldHint"),
        },
        fortress: {
            ourHeartBox: el("OurHeartBox"),
            ourHeartTitle: label("OurHeartTitle"),
            ourHeartHp: label("OurHeartHp"),
            ourHeartFill: el("OurHeartFill"),
            enemyHeartBox: el("EnemyHeartBox"),
            enemyHeartTitle: label("EnemyHeartTitle"),
            enemyHeartHp: label("EnemyHeartHp"),
            enemyHeartFill: el("EnemyHeartFill"),
            streakBox: el("StreakBox"),
            streakVal: label("StreakVal"),
            streakTier: label("StreakTier"),
            tally: label("FortressTally"),
            diffQuick: btn("FortressDiffBtn"),
            powerQuick: btn("FortressPowerBtn"),
            pane: el("PaneFortress"),
            resetDefaults: btn("FtResetDefaultsBtn"),
            close: btn("FtDrawerCloseBtn"),
            diffBase: btn("FtDiffBaseBtn"),
            diffMega: btn("FtDiffMegaBtn"),
            powerEarly: btn("FtPowerEarlyBtn"),
            powerLate: btn("FtPowerLateBtn"),
            formMelee: btn("FtFormMeleeBtn"),
            formRanged: btn("FtFormRangedBtn"),
            t1: miniStepper("FtT1"),
            t2: miniStepper("FtT2"),
            t3: miniStepper("FtT3"),
            d1: miniStepper("FtD1"),
            d2: miniStepper("FtD2"),
            d3: miniStepper("FtD3"),
            ourHp: stepper4("FtOurHp"),
            enemyHp: stepper4("FtEneHp"),
            missPen: stepper4("FtMiss"),
            waveSec: stepper4("FtWaveSec"),
            cleanup: stepper4("FtCleanup"),
        },
        commander: fighter("CardCmd"), enemy: fighter("CardEne"),
        title: label("TitleLabel"), phase: label("PhaseLabel"), preset: label("PresetBadgeLabel"),
        start: btn("StartBtn"), replay: btn("ReplayBtn"), walk: btn("WalkBtn"), reset: btn("ResetBtn"),
        settings: btn("DrawerToggleBtn"),
        clashes: label("Clashes"), breaksCmd: label("BreaksCmd"), breaksEne: label("BreaksEne"),
        callout: el("CenterCallout"), calloutText: label("CenterCalloutLabel"),
        rejection: el("RejectionToast"), rejectionText: label("RejectionLabel"),
        intro: el("Intro"), introTitle: label("IntroTitle"), introLine: label("IntroLine"), introHint: label("IntroHint"),
        drawer: el("Drawer"), close: btn("DrawerCloseBtn"), sideStrip: el("SideStrip"),
        tabs: TABS.map(id => ({ id, btn: btn("Tab" + upper(id) + "Btn"), pane: el("Pane" + upper(id)) })),
        drawerNote: label("DrawerNote"), sideCmd: btn("SideCmdBtn"), sideEne: btn("SideEneBtn"),
        resetTags: ["MatchResetTagPreset", "MatchResetTagForm", "MatchResetTagCap", "DiagResetTagSeed"].map(label),
        presets: SL_UI_PRESETS.map(p => ({...p, btn: btn("Preset_" + p.id), text: label("PresetName_" + p.id)})),
        presetHint: label("PresetHint"),
        melee: btn("FormMeleeBtn"), ranged: btn("FormRangedBtn"),
        speed: stepper("As", 10, 50), damage: stepper("Dmg", 10, 50), cap: stepper("Cap", 1, 5),
        quick: [0, 1, 2].map(i => btn("AsQ" + i)), asReadout: label("AsReadout"),
        pool: btn("CmdPoolBtn"), inf: btn("InfHpBtn"),
        chances: CHANCES.map(key => ({ key, ...stepper("Ch" + upper(key), 1, 5) })),
        budget: label("ChanceBudgetLabel"), born: btn("ResetBornBtn"),
        arm: FORCED.map(key => ({ key, btn: btn("Arm" + (key ? upper(key) : "Clear") + "Btn") })),
        tactics: { interrupt: btn("TacInterruptBtn"), suppress: btn("TacSuppressBtn"), spell_strike: btn("TacSpellBtn") },
        calHint: label("CalStepHint"), attack: btn("SingleAttackBtn"), lock: btn("LockGuardBtn"), resume: btn("ResumeAutoBtn"),
        cal: SL_UI_CAL_PROBES.map(p => ({...p, btn: btn("Cal_" + p.id)})),
        diag: SL_UI_DIAG_ACTIONS.map(p => ({...p, btn: btn("Diag_" + p.id)})),
        onHit: btn("DiagOnHitBtn"), seed: stepper("Seed", 1, 100),
        reduced: btn("ReducedFxBtn"), voice: btn("VoiceBtn"),
        trace: {
            head: label("TraceImpactHead"), damage: label("TraceImpactDmg"), split: label("TraceImpactSplit"),
            hp: label("TraceImpactHp"), flags: label("TraceImpactFlags"),
            link: label("TraceClashLine1"), effects: label("TraceClashLine2"), totals: label("TotalsGlobal"),
            breakTitle: label("BreakTitle"),
            rows: Array.from({length: 10}, (_,i) => ({ commander: label("TotCmd" + i), enemy: label("TotEne" + i) })),
        },
    };
}

export type SlDom = ReturnType<typeof resolveDom>;
export type SlFighterCardDom = SlDom["commander"];
export type Stepper = SlDom["speed"];
export type MiniStepper = SlDom["fortress"]["t1"];

export function setText(label: LabelPanel, text: string): void {
    if (label.text !== text) label.text = text;
}

export function setBtnText(btn: Button, text: string): void {
    const child = btn.GetChild(0) as LabelPanel | null;
    if (child) setText(child, text);
}

export function setClass(panel: Panel, cls: string, active: boolean): void {
    if (panel.BHasClass(cls) !== active) panel.SetHasClass(cls, active);
}

export function setVisible(panel: Panel, visible: boolean): void {
    setClass(panel, "Hidden", !visible);
}

export function setEnabled(btn: Button, enabled: boolean): void {
    if (btn.enabled !== enabled) btn.enabled = enabled;
    setClass(btn, "Disabled", !enabled);
}

export function setActive(btn: Button, active: boolean): void {
    setClass(btn, "Active", active);
}

export function setScale(panel: Panel, ratio: number): void {
    const size = Math.max(0, Math.min(1, ratio || 0)).toFixed(4);
    const transform = "scaleX(" + size + ")";
    if (panel.style.transform !== transform) panel.style.transform = transform;
}

export function tooltip(panel: Panel, text: string): void {
    panel.SetPanelEvent("onmouseover", () => $.DispatchEvent("DOTAShowTextTooltip", panel, text));
    panel.SetPanelEvent("onmouseout", () => $.DispatchEvent("DOTAHideTextTooltip"));
}
