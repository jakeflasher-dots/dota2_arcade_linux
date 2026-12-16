import { previewUnit, updateStats, updateGear } from "./encounter/preview";
import { MODIFIER_ICONS, ROUTE_ICONS, STATE_NAMES } from "./generated/symbols";
import { COMMANDERS } from "../vscripts/shared/climbers_generated";
import { CATALOG, STAGES } from "../vscripts/shared/route_generated";
import { sitesForStage } from "../vscripts/shared/terrain";
import { dismissIntro, introduce, prepareScenes } from "./encounter/reveal";
import { closeGuide, openGuide } from "./encounter/books";
import { enableHeroHud, overHeroHud, requestHudFit } from "./encounter/native_hud";

const root = $.GetContextPanel();
function panel<T extends Panel = Panel>(id: string): T {
    return root.FindChildTraverse(id) as T;
}

const atlas = panel("Atlas");
const journal = panel("Journal");
const hint = panel<LabelPanel>("Hint");
const pinHint = panel<LabelPanel>("PinHint");
const atlasTitle = panel<LabelPanel>("AtlasTitle");
const currentStop = panel<LabelPanel>("CurrentStop");
const restart = panel("Restart");
let ROUTE: Mountain["route"];
let STOPS: RouteStop[];
let summit: number;
let theme = "";
const terraces: number[][] = [];
const local = (key: string) => $.Localize("#LA_" + key);
const signposts: Record<string, Record<string, string>> = {
    lotus_ascent: { "05B": "LongFork", "15B": "LongFork" },
    lotus_infernal: { "06A": "Gates", "12A": "Gates", "18A": "LastGate" },
    lotus_astral: { "01B": "Twins", "11B": "Exchange", "11C": "Exchange", "12C": "Divide" },
    lotus_abyss: { "03B": "Pearls", "06A": "Pearls", "14D": "Pearls", "19B": "Pearls" },
};
function summitOffset(scout: boolean): number {
    // Keep the pearl finial in frame, including after a long chart jump.
    return ROUTE.throneOffset * (theme === "abyss" ? 0.96 : scout ? 0.8 : 0.7);
}
const pins: Panel[] = [];
const roads: { to: number; line: Panel }[][] = [];
type PinState = keyof typeof STATE_NAMES;
const pinState: PinState[] = [];
const reachableAt: number[] = [];
const choices = [0, 1, 2].map(slot => ({
    button: panel("Choice" + slot),
    name: panel<LabelPanel>("Name" + slot),
    icon: panel<ImagePanel>("Icon" + slot),
    destination: panel("Destination" + slot),
    dest: -1,
}));
let journey: Journey | undefined;
let player: Climber;
let confirming = false;
let cameraMove = 0;
let preview = -1;
let pinned = -1;

function updateCard(): void {
    if (!journey) return;
    const id = preview >= 0 ? preview : pinned >= 0 ? pinned : journey.current;
    const stop = STOPS[id];
    previewUnit(stop.kind, stop.mega, pinned >= 0 && id === pinned, player);
}

function pinUnit(id: number): void {
    pinned = id === pinned ? -1 : id;
    updateCard();
}

function focus(row: number, x: number, y: number, z: number): void {
    const move = ++cameraMove;
    const [eyeX, eyeY] = GameUI.GetCameraLookAtPosition();
    const delta = y - eyeY;
    const transfer = Math.abs(x-eyeX) > 5*ROUTE.stride;
    function settle(): void {
        if (move !== cameraMove) return;
        GameUI.SetCameraTarget(-1 as EntityIndex);
        GameUI.SetCameraTargetPosition([x, y, z], 0.24);
        $.Schedule(0.38, () => {
            if (move === cameraMove) GameUI.SetCameraTarget(-1 as EntityIndex);
        });
    }
    if (!transfer && Math.abs(delta) < ROUTE.stride * 3) {
        settle();
        return;
    }
    // On a cross-map jump Dota can keep the starting terrain height until
    // the next pan. Finish from one nearby terrace so native free pan and
    // the usual camera distance work at both ends of a long preview.
    const neighbor = Math.max(0, Math.min(summit, row - Math.sign(delta)));
    const nearest = terraces[neighbor].reduce((a, b) => Math.abs(STOPS[a].x-x) < Math.abs(STOPS[b].x-x) ? a : b);
    const approach = STOPS[nearest];
    GameUI.SetCameraTarget(-1 as EntityIndex);
    // A zero-duration cut from a different peak can retain the old native
    // terrain height even after settle(). Let the camera trace the approach.
    GameUI.SetCameraTargetPosition([approach.x, approach.y, approach.z], 0.08);
    $.Schedule(0.32, settle);
}

function returnToHero(): void {
    if (!journey) return;
    const here = STOPS[journey.current];
    // Include the tallest visible silhouette, even on an elevated side shelf.
    let left = here.x, right = here.x;
    let north = here.y, upper = here.z, top = here.z;
    let bossApproach = false;
    for (const id of here.to) {
        const next = STOPS[id];
        left = Math.min(left, next.x);
        right = Math.max(right, next.x);
        north = Math.max(north, next.y);
        upper = Math.max(upper, next.z);
        bossApproach ||= next.kind === "B";
        const height = next.kind === "B" ? 415 : (next.kind === "E" ? 230 : 152)*next.scale;
        top = Math.max(top, next.z+height);
    }
    // Reserve room above a flapping courier or dragon without pushing the
    // traveler's feet below the viewport on steep approaches.
    const lift = Math.min(0.20, Math.max(0, (top-here.z-410)/1640));
    const highFan = theme === "abyss" && here.id === "19B";
    const ahead = bossApproach ? 0.735 : here.kind === "B" ? 0.62 : 0.5+lift+(highFan ? 0.055 : 0);
    const offset = here.id === "T" ? summitOffset(false) : (north-here.y)*ahead;
    focus(here.row, (left+right)/2, here.y+offset, here.z+(upper-here.z)*ahead);
}

function inside(p: Panel, x: number, y: number): boolean {
    const pos = p.GetPositionWithinWindow();
    return x >= pos.x && y >= pos.y && x < pos.x + p.actuallayoutwidth && y < pos.y + p.actuallayoutheight;
}

// Intersect the cursor ray with a vertical cylinder. This includes the upper part of
// each non-solid figure even when a click on its head traces to the ground behind it.
function pickStop(x: number, y: number, inspect: boolean): number {
    if (!journey || inside(atlas, x, y) || inside(journal, x, y)) return -1;
    const world = GameUI.GetScreenWorldPosition([x, y]);
    const eye = GameUI.GetCameraPosition();
    if (!world || !eye || eye[2] <= world[2]) return -1;
    const dx = world[0] - eye[0], dy = world[1] - eye[1];
    const d2 = dx*dx + dy*dy;
    const dz = eye[2] - world[2];
    function hit(px: number, py: number, z: number, radius: number, height: number): boolean {
        const bottom = (eye[2] - z) / dz;
        const top = (eye[2] - z - height) / dz;
        if (bottom < 0) return false;
        const along = d2 ? ((px - eye[0]) * dx + (py - eye[1]) * dy) / d2 : bottom;
        const t = Math.min(bottom, Math.max(top, along));
        const rx = eye[0] + t * dx - px, ry = eye[1] + t * dy - py;
        return rx*rx + ry*ry <= radius * radius;
    }
    if (inspect) {
        const here = STOPS[journey.current];
        // The hero stands to the left when sharing a pedestal. Index zero
        // represents the player in the preview, never a movement target.
        const shared = here.kind !== "S";
        const r = shared ? here.radius : 0;
        if (hit(here.x-0.4*r, here.y-0.22*r, here.z, 65, 160)) return 0;
        if (shared && hit(here.x+0.32*r, here.y+0.14*r, here.z, r*0.68, 240*here.scale)) return journey.current;
        // Pure client picking on click only. Distant and bypassed props
        // can be pinned without creating entities or exposing travel edges.
        for (let id = 1; id < STOPS.length; ++id) {
            const p = STOPS[id];
            if (id === journey.current) continue;
            if (hit(p.x, p.y, p.z, p.radius, p.kind === "B" ? 370 : 210*p.scale)) return id;
        }
        return -1;
    }
    for (const id of STOPS[journey.current].to) {
        const p = STOPS[id];
        if (hit(p.x, p.y, p.z, p.radius, p.kind === "B" ? 260 : 180 * p.scale)) return id;
        if (p.id === "T" && hit(p.x, p.y + ROUTE.throneOffset, p.z, ROUTE.throneRadius, ROUTE.throneHeight)) return id;
    }
    return -1;
}

function blink(destination: number): void {
    if (!journey || !STOPS[journey.current].to.includes(destination)) return;
    Game.EmitSound("ui_generic_button_click");
    GameEvents.SendCustomGameEventToServer("lotus_blink", { rev: journey.rev, destination });
}

function setConfirm(value: boolean): void {
    confirming = value;
    restart.SetHasClass("Confirm", value);
    const finish = journey && journey.stage === STAGES.length && !journey.next && journey.cleared === ROUTE.encounters;
    panel<LabelPanel>("ResetLabel").text = local(value ? "Confirm" : finish ? "NewRun" : "Reset");
}

function updateHint(): void {
    if (!journey) return;
    const here = STOPS[journey.current];
    const tip = signposts[journey.mountain][here.id];
    if (journey.cleared === ROUTE.encounters) {
        hint.text = local(journey.stage === 0 ? "DoneHint" : journey.next ? "NextHint" : "RunHint");
    }
    else if (here.kind === "M") hint.text = local("Skip");
    else if (tip) hint.text = local(tip);
    else hint.text = local(here.kind === "B" ? theme+"AfterT" :
                           here.kind === "S" ? "PickHint" : "LeaveHint");
}

// Scout one step ahead and link the pin to its button when it is a legal exit.
function showPreview(index = -1): void {
    if (preview === index) return;
    function highlight(id: number, enabled: boolean): void {
        pins[id].SetHasClass("Preview", enabled);
        if (pinState[id] !== "Blocked" && pinState[id] !== "Passed") {
            for (const road of roads[id]) road.line.SetHasClass("Preview", enabled);
        }
        if (!journey) return;
        const slot = STOPS[journey.current].to.indexOf(id);
        if (slot < 0) return;
        choices[slot].button.SetHasClass("Preview", enabled);
        roads[journey.current][slot].line.SetHasClass("Preview", enabled);
    }
    if (preview >= 0) highlight(preview, false);
    preview = index;
    if (preview >= 0) highlight(preview, true);
    atlasTitle.visible = currentStop.visible = index < 0;
    pinHint.visible = index >= 0;
    if (index >= 0) {
        const stop = STOPS[index];
        const mod = stop.mega ? "  ·  " + MODIFIER_ICONS.Mega.label : "";
        pinHint.text = STATE_NAMES[pinState[index]] + mod + "  ·  " + stop.id;
    }
    updateCard();
}

function renderChart(state: Journey, previous?: Journey): void {
    const trail = String(state.trail).split(",").map(Number);
    const here = STOPS[state.current];
    const full = !previous || previous.mountain !== state.mountain || state.current === 0 ||
        state.rev !== previous.rev + 1;
    const first = full ? 0 : terraces[STOPS[previous.current].row][0];
    // Stops are ordered by tier. A single forward pass marks every reachable
    // branch, including later merges. Only changed pins and roads touch the HUD.
    reachableAt[state.current] = state.rev;
    for (let i = first; i < pins.length; ++i) {
        const row = STOPS[i].row;
        const reachable = reachableAt[i] === state.rev;
        if (reachable) {
            for (const to of STOPS[i].to) reachableAt[to] = state.rev;
        }
        const phase: PinState = i === state.current ? "Current" :
            trail[row] === i ? "Passed" : !reachable ? "Blocked" :
            row === here.row + 1 ? "Open" : "Future";
        if (!full && pinState[i] === phase) continue;
        pinState[i] = phase;
        pins[i].SwitchClass("route", phase);
        pins[i].SetHasClass("Mega", STOPS[i].mega);
        for (const { line, to } of roads[i]) {
            const edge = phase === "Passed" ? (trail[row + 1] === to ? "Passed" : "Blocked") :
                phase === "Current" ? "Open" : reachable ? "Future" : "Blocked";
            line.SwitchClass("route", edge);
        }
    }
    if (state.cleared === ROUTE.encounters) {
        const counts: Record<StopKind, number> = { C: 0, N: 0, H: 0, M: 0, E: 0, B: 0, S: 0 };
        for (let row = 1; row <= state.cleared; ++row) ++counts[STOPS[trail[row]].kind];
        for (const k of ["C", "N", "H", "E", "M", "B"] as const) panel<LabelPanel>("Count" + k).text = String(counts[k]);
    }
}

function render(state: Journey): void {
    if (!state || (journey && state.rev <= journey.rev)) return;
    closeGuide();
    showPreview();
    const previous = journey;
    if (!previous || previous.commander !== state.commander) {
        player = COMMANDERS.find(cm => cm.uid === state.commander)!;
        prepareScenes(player);
        // The birth kit can finish populating after the first journey snapshot.
        requestHudFit();
        $.Schedule(0.35, requestHudFit);
    }
    if (!previous || previous.mountain !== state.mountain) {
        if (previous) {
            root.RemoveClass(previous.mountain);
            panel("Map_"+previous.mountain).RemoveClass("Active");
        }
        loadChart(state.mountain, state.stage, state.actCount);
    }
    journey = state;
    pinned = -1;
    updateCard();
    if (!previous) journal.AddClass("Ready");
    const here = STOPS[state.current];
    const done = state.cleared === ROUTE.encounters;
    const finish = done && state.stage === STAGES.length && !state.next;
    setConfirm(false);
    restart.enabled = here.row > 0;
    journal.SetHasClass("Complete", done);
    journal.SetHasClass("Transition", !!state.next);
    if (state.next) panel<LabelPanel>("NextName").text = local("Next")+"  ·  "+$.Localize("#"+state.next);
    journal.SetHasClass("Snow", theme === "" && here.region === 4);
    journal.SetHasClass("High", here.region === 4);
    currentStop.text = here.id;
    panel<LabelPanel>("Region").text = local(theme + "Region" + here.region);
    panel<LabelPanel>("Progress").text = String(state.cleared);
    panel("Fill").style.width = `${100 * state.cleared / ROUTE.encounters}%`;
    panel<LabelPanel>("Prompt").text = local(finish ? "Victory" : done ? "Done" : here.kind === "M" ? "Mirror" :
                                          here.kind === "B" ? theme+"BossGate" : "Choose");
    renderChart(state, previous);
    updateHint();
    choices.forEach((choice, slot) => {
        const dest = here.to[slot];
        choice.button.visible = dest !== undefined;
        choice.dest = dest ?? -1;
        if (dest === undefined) return;
        const target = STOPS[dest];
        const turn = here.to.length === 1 ? 0 : Math.sign(2*slot - here.to.length+1);
        const arrow = turn < 0 ? "arrow_top_left" : turn > 0 ? "arrow_top_right" : "arrow_up";
        const route = turn < 0 ? "Left" : turn > 0 ? "Right" : here.to.length > 1 ? "Center" : "Continue";
        choice.name.text = local(target.id === "T" ? theme+"T" : route);
        choice.button.SetHasClass("Mega", target.mega);
        choice.destination.SwitchClass("symbol", ROUTE_ICONS[target.kind].style);
        choice.icon.SetImage(`s2r://panorama/images/control_icons/24px/${arrow}.vsvg`);
    });
    // Settling the Mirror updates the totals on the same seat. It is not a second arrival.
    if (done) dismissIntro();
    if (!previous || previous.current !== state.current || previous.mountain !== state.mountain) {
        returnToHero();
        if (previous && !done) introduce(state, here, theme, player);
    }
    if (!previous && here.kind === "S") {
        // A direct launch can hand back the camera after the first
        // replicated journey update. Recover once, unless already scouting.
        const initialMove = cameraMove;
        $.Schedule(1.35, () => {
            const [x,y] = GameUI.GetCameraLookAtPosition();
            if (cameraMove === initialMove && Math.max(Math.abs(x-here.x),Math.abs(y-here.y)) > 3*ROUTE.stride) {
                returnToHero();
            }
        });
    }
}

enableHeroHud();

// A shallower sightline keeps the vertical face of the next terrace in frame.
// The engine still owns height tracking, free pan and zoom.
GameUI.SetCameraPitchMin(48);
GameUI.SetCameraPitchMax(48);

panel("Focus").SetPanelEvent("onactivate", () => {
    pinned = -1;
    updateCard();
    returnToHero();
});
panel("NextStage").SetPanelEvent("onactivate", () => {
    if (journey?.stage) GameEvents.SendCustomGameEventToServer("lotus_next", { rev: journey.rev });
});
restart.SetPanelEvent("onactivate", () => {
    if (!journey) return;
    if (!confirming && journey.cleared !== ROUTE.encounters) {
        setConfirm(true);
        return;
    }
    GameEvents.SendCustomGameEventToServer("lotus_restart", { rev: journey.rev });
});
restart.SetPanelEvent("onmouseout", () => setConfirm(false));

function loadChart(key: string, stage: number, actCount: number): void {
    const current = CATALOG[key];
    STOPS = sitesForStage(key, stage);
    terraces.length = pins.length = roads.length = pinState.length = reachableAt.length = 0;
    ROUTE = current.route;
    summit = STOPS[STOPS.length-1].row;
    theme = key === "lotus_ascent" ? "" : key.slice(6);
    root.AddClass(key);
    atlasTitle.text = stage ? `Act ${stage}/${actCount}` : local("Chart");
    panel<LabelPanel>("Title").text = local(theme + "Title");
    panel<LabelPanel>("Total").text = "/ " + ROUTE.encounters;
    const chart = panel("Map_"+key);
    chart.AddClass("Active");
    STOPS.forEach((p, i) => {
        (terraces[p.row] ??= []).push(i);
        const pin = chart.FindChildTraverse(key+"Pin"+i)!;
        pins.push(pin);
        roads.push(p.to.map(to => ({ to, line: chart.FindChildTraverse(`${key}Road${i}_${to}`)! })));
        pin.SetPanelEvent("onactivate", () => focus(p.row, p.x, p.y+(p.id === "T" ? summitOffset(true) : 0), p.z));
        pin.SetPanelEvent("onmouseover", () => showPreview(i));
        pin.SetPanelEvent("onmouseout", () => showPreview());
    });
}

for (const choice of choices) {
    choice.button.SetPanelEvent("onactivate", () => blink(choice.dest));
    choice.button.SetPanelEvent("onmouseover", () => showPreview(choice.dest));
    choice.button.SetPanelEvent("onmouseout", () => showPreview());
}

GameUI.SetMouseCallback((event, button) => {
    if (event !== "pressed" || (button !== 0 && button !== 1)) return false;
    if (dismissIntro(true)) return true;
    if (GameUI.IsAltDown()) return false;
    const [x, y] = GameUI.GetCursorPosition();
    if (overHeroHud(x, y)) return false;
    const book = openGuide();
    if (book) {
        if (inside(book, x, y) || inside(atlas, x, y)) return false;
        closeGuide();
        return true;
    }
    const id = pickStop(x, y, button === 0);
    if (id < 0) return false;
    if (button === 0) pinUnit(id);
    else blink(id);
    return true;
});

CustomNetTables.SubscribeNetTableListener("lotus_route", (_, key, data) => {
    if (!data) return;
    if (key === "journey" && "trail" in data) render(data);
    else if (key === "stats" && "hp" in data) updateStats(data);
    else if (key === "gear" && "list" in data) updateGear(data.list);
});
const stats = CustomNetTables.GetTableValue("lotus_route", "stats");
if (stats) updateStats(stats);
updateGear(CustomNetTables.GetTableValue("lotus_route", "gear")?.list ?? "");
const initial = CustomNetTables.GetTableValue("lotus_route", "journey");
if (initial) render(initial);
