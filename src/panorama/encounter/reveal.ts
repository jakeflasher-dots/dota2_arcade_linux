import { BADGE_ICONS, MODIFIER_ICONS, ROUTE_ICONS } from "../generated/symbols";
import { INTRO_SECONDS, figureKey, isEnemy } from "../../vscripts/shared/intro";
import { ROSTER } from "../../vscripts/shared/route_generated";

const root = $.GetContextPanel();
const view = root.FindChildTraverse("Encounter")!;
const child = <T extends Panel>(id: string) => view.FindChildTraverse(id) as T;
const backdrop = child<Panel>("Landscape");
const divider = child<Panel>("Divide");
const progress = child<Panel>("TimeLeft");
let active = 0;

export function prepareScenes(player: Climber): void {
    // Two reusable scene panels point at the same fitted outfit. No gallery
    // of live models needs to stay resident after Commander selection.
    const unit = "npc_lotus_" + player.uid.toLowerCase();
    for (const id of ["ClimberModel", "RivalM"]) {
        child<ScenePanel>(id).SetUnit(unit, "maps/ui/dota_hud_loadout_2022", false);
    }
    child<LabelPanel>("ClimberName").text = player.name;
    child<LabelPanel>("ClimberRole").text = BADGE_ICONS.Commander.label + "  ·  #" + player.uid;
}

export function dismissIntro(skip = false): boolean {
    if (!active) return false;
    if (skip) GameEvents.SendCustomGameEventToServer("lotus_skip", { rev: active });
    active = 0;
    root.RemoveClass("Announcing");
    return true;
}

export function introduce(state: Journey, stop: RouteStop, theme: string, player: Climber): void {
    dismissIntro();
    const kind = stop.kind;
    if (!isEnemy(kind)) return;
    const fkey = kind === "M" ? undefined : figureKey(kind, stop.mega);
    const rkey: RosterKind = fkey ?? "M";
    const isMega = stop.mega && (kind === "C" || kind === "N");
    const roleLabel = isMega ? MODIFIER_ICONS.Mega.label + " " + ROUTE_ICONS[kind].label : ROUTE_ICONS[kind].label;
    backdrop.SwitchClass("district", "Region" + stop.region);
    const label = (id: string, key: string) => { child<LabelPanel>(id).text = $.Localize("#LA_" + key); };
    label("MountainName", theme + "Title");
    label("DistrictName", theme + "Region" + stop.region);
    child<LabelPanel>("RivalRole").text = roleLabel + "  ·  #" + (kind === "M" ? player.uid : rkey);
    child<LabelPanel>("RivalName").text = kind === "M" ? player.name : ROSTER[rkey].name;

    const angle = Math.atan2(Game.GetScreenHeight(), Game.GetScreenWidth());
    divider.style.transform = `scaleX(${1.02 / Math.cos(angle)}) rotateZ(${angle * 180 / Math.PI}deg)`;
    view.SwitchClass("rival", "Face" + rkey);
    view.SetHasClass("Mega", isMega);
    view.SetHasClass("HeroRig", fkey === undefined || ROSTER[fkey].custom);
    active = state.rev;
    progress.style.transitionDuration = "0s";
    progress.style.transform = "scaleX(1)";
    root.AddClass("Announcing");
    $.Schedule(0.03, () => {
        if (active !== state.rev) return;
        progress.style.transitionProperty = "transform";
        progress.style.transitionDuration = `${INTRO_SECONDS - 0.03}s`;
        progress.style.transitionTimingFunction = "linear";
        progress.style.transform = "scaleX(0)";
    });
    $.Schedule(INTRO_SECONDS, () => {
        if (active === state.rev) dismissIntro();
    });
}
