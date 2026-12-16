/** Frame a requested destination once. Dota owns free panning across stage borders. */
import { SL_UI_BOUNDS as B } from "../generated/lab_ui_generated";
import { state } from "./state";

function focus(stage: SlStage, live: boolean) {
    if (live && stage === "lair") return B.views.lair.start;
    return B.views[stage].camera;
}

function cameraFocus() {
    const duel = state.duel;
    return duel ? focus(duel.stage, duel.phase !== "PREP") : B.views.arena.camera;
}

export function frameStage(duration: number): void {
    const [x, y, z] = cameraFocus();
    GameUI.SetCameraTarget(-1 as EntityIndex);
    GameUI.SetCameraTargetPosition([x, y, z], duration);
}

export function panCameraTo(x: number, y: number, z: number, duration: number): void {
    GameUI.SetCameraTarget(-1 as EntityIndex);
    GameUI.SetCameraTargetPosition([x, y, z], duration);
}
