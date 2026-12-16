import { SL_UI_STRINGS as T, SL_UI_UNITS as UNITS } from "../generated/lab_ui_generated";

export const PHASE: Record<SlPhase, string> = {
    PREP: T.sl_phase_prep, LIVE: T.sl_phase_live, RESULT: T.sl_phase_result, RESETTING: T.sl_phase_resetting,
};

export const STANCE: Record<SlStaminaState, string> = {
    UNENROLLED: T.sl_state_unenrolled, GUARDING: T.sl_state_guarding, RECOVERING: T.sl_state_recovering,
    EXPOSED: T.sl_state_exposed,
};

export const OUTCOME: Record<SlForcedDefenseMode, string> = {
    "": T.sl_outcome_clear, normal: T.sl_outcome_normal, guard: T.sl_outcome_guard,
    deflect: T.sl_outcome_deflect,
};

export function numberText(value: number, precision = 2): string {
    if (!Number.isFinite(value)) return "0";
    if (Number.isInteger(value)) return String(value);
    return value.toFixed(precision).replace(/\.?0+$/, "");
}

export function nameOf(side: SlSide): string {
    return side === "commander" ? UNITS.commanderName : UNITS.enemyName;
}

export function roleOf(side: SlSide): string {
    return side === "commander" ? T.sl_side_commander : T.sl_side_enemy;
}

export function formOf(form: SlForm): string {
    return form === "ranged" ? T.sl_form_ranged : T.sl_form_melee;
}

export function translated(code: string, fallback: string): string {
    return (T as Record<string, string>)[code] || fallback;
}
