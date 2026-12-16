/** Each fighter and all passive status badges redraw on published state changes. */
import { SL_UI_STRINGS as T } from "../generated/lab_ui_generated";
import { SlDom, SlFighterCardDom, setClass, setScale, setText, setVisible } from "./dom";
import { formOf, nameOf, numberText, OUTCOME, roleOf, STANCE } from "./format";
import { state } from "./state";

const STANCES = ["GUARDING", "RECOVERING", "EXPOSED", "UNENROLLED"] as const;

function status(node: SlFighterCardDom["momentum"], active: boolean, text: string): void {
    setVisible(node.box, active);
    if (active) setText(node.text, text);
}

export function renderFighter(dom: SlDom, side: SlSide): void {
    const card = dom[side], settings = state.settings!;
    const fighter = side === "commander" ? state.p0 : state.enemy;
    const setup = settings[side];
    const st = fighter?.staminaState ?? (setup.poolEnabled ? "GUARDING" : "UNENROLLED");
    setText(card.name, fighter?.name || nameOf(side));
    setText(card.form, roleOf(side) + " · " + formOf(fighter?.form ?? setup.form));
    for (const code of STANCES) setClass(card.card, code, code === st);
    const hp = fighter ? Math.max(0, Math.round(fighter.hp)) : 0;
    const max = fighter?.maxHp || 0;
    const pct = max > 0 ? hp / max : 0;
    setText(card.hp, max ? (settings.infiniteHp ? T.sl_lbl_infinite_hp : T.sl_ui_health + "  " + hp + " / " + max) : "—");
    setScale(card.hpFill, pct);
    setScale(card.hpTrail, pct);
    const armor = fighter?.calArmor ?? setup.calArmor;
    const mr = fighter?.calMagicResistPct ?? setup.calMagicResistPct;
    setVisible(card.form, armor === 0 && mr === 0);
    setVisible(card.def, armor !== 0 || mr !== 0);
    if (armor || mr) setText(card.def, "甲 " + numberText(armor) + "  魔抗 " + numberText(mr) + "%");

    const broken = st === "EXPOSED";
    const enrolled = st !== "UNENROLLED";
    setVisible(card.capacity, enrolled && !!fighter);
    setVisible(card.track, enrolled);
    setVisible(card.threshold, enrolled && !broken && !fighter?.recoveryAttemptUsed);
    setVisible(card.rally, st === "RECOVERING");
    setVisible(card.broken, broken);
    const soft = st === "RECOVERING" && fighter?.recoverySoftInterrupted === 1;
    setClass(card.rally, "Soft", soft);
    // Show the committed duration for this break. Later Momentum changes cannot move the deadline.
    const duration = broken && fighter ? fighter.stateDeadlineTime - fighter.stateStartTime : 0;
    setText(card.state, duration > 0 ? T.sl_ui_break_total + " " + numberText(duration) + T.sl_ui_seconds
        : soft ? T.sl_banner_rally_soft : STANCE[st]);
    if (enrolled && fighter) {
        const cur = Math.max(0, fighter.staminaCurrent), cap = fighter.staminaCapacity;
        setText(card.stamina, cap > 0 ? numberText(cur, 1) + " / " + numberText(cap, 1) : "0");
        const ratio = cap > 0 ? cur / cap : 0;
        setScale(card.fill, ratio);
        setScale(card.trail, ratio);
        setText(card.capacity, T.sl_ui_capacity + " " + numberText(fighter.capacityPct) + "%");
    } else {
        setText(card.stamina, "");
        setScale(card.fill, 0);
        setScale(card.trail, 0);
    }
    // A unit without a Stamina pool can still roll a defense.
    const forced = settings.preset === "calibration"
        ? (setup.forcedNext ? T.sl_ui_forced + OUTCOME[setup.forcedNext] : setup.lockGuard ? T.sl_btn_lock_guard : "")
        : "";
    status(card.forced, !!forced, forced);
    if (!broken) {
        setText(card.guard, T.sl_outcome_guard + "  " + setup.guardPct + "%");
        setText(card.deflect, T.sl_ui_perfect + "  " + setup.deflectPct + "%");
    }
    const stacks = fighter?.momentumStacks || 0;
    status(card.momentum, stacks > 0, T.sl_ui_momentum + " ×" + stacks
        + "   " + T.sl_ui_resistance + " " + numberText(fighter?.statusResistPct ?? 0) + "%");
    status(card.slowed, fighter?.slowed === 1, T.sl_ui_slow);
    status(card.stunned, (fighter?.stunDeadlineTime ?? 0) > 0, T.sl_ui_stun);
    status(card.silenced, (fighter?.silenceDeadlineTime ?? 0) > 0, T.sl_ui_silence);
}

// Compare cumulative counts so a spell arriving in the same frame cannot hide a defense.
let previous: SlSummaryState | null = null;
const SIDES = ["commander", "enemy"] as const;

export function renderTotals(dom: SlDom): void {
    const s = state.summary;
    if (s && previous && previous.epoch === s.epoch && state.duel?.phase === "LIVE" && !state.settings?.reducedEffects) {
        if (!dom.root.BHasClass("SlCompact")) {
            for (const side of SIDES) {
                const fighter = side === "commander" ? state.p0 : state.enemy;
                if (fighter?.staminaState === "EXPOSED") continue;
                if (s[side].guards > previous[side].guards) dom[side].guard.TriggerClass("SlCatch");
                if (s[side].deflects > previous[side].deflects) dom[side].deflect.TriggerClass("SlCatch");
            }
        }
        if (s.clashMatches > previous.clashMatches) dom.clashes.TriggerClass("SlCatch");
    }
    previous = s;
    setText(dom.breaksCmd, nameOf("commander") + T.sl_ui_broken + "  " + (s?.commander?.breaksTaken ?? 0));
    setText(dom.clashes, T.sl_banner_clash + "  " + (s?.clashMatches ?? 0));
    setText(dom.breaksEne, nameOf("enemy") + T.sl_ui_broken + "  " + (s?.enemy?.breaksTaken ?? 0));
}
