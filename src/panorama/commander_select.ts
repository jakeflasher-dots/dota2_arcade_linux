import { COMMANDERS, INITIAL_CM } from "../vscripts/shared/climbers_generated";
import { PICKER_ICONS } from "./generated/picker_icons";
import { allocationEditor } from "./picker/allocation";

const root = $.GetContextPanel();
const find = <T extends Panel = Panel>(id: string) => root.FindChildTraverse(id) as T;
const draft = find("Draft");
const folio = find("Folio");
const query = find<TextEntry>("Query");
const matches = find<LabelPanel>("Matches");
const notice = find<LabelPanel>("Notice");
const confirm = find<LabelPanel>("Call");
const attributes = { STR: "Strength", AGI: "Agility", INT: "Intelligence", ALL: "Universal" };
const counts = {
    STR: find<LabelPanel>("CountSTR"), AGI: find<LabelPanel>("CountAGI"),
    INT: find<LabelPanel>("CountINT"), ALL: find<LabelPanel>("CountALL"),
};
const ranges = ["Any", "Melee", "Ranged"].map(id => find(id));
const buttons = COMMANDERS.map(cm => ({
    cm, tile: find("Pick" + cm.uid),
    search: [cm.uid, cm.name, cm.primaryAttr, attributes[cm.primaryAttr]].join(" ").toLowerCase(),
}));
const portrait = find<HeroImage>("Portrait");
const code = find<LabelPanel>("Code");
const role = find<LabelPanel>("Role");
const name = find<LabelPanel>("Name");
const inspect = find("Inspect");
const profile = find("Profile");
const skills = [0, 1, 2, 3, 4].map(i => {
    const wrap = find("Skill" + i);
    const art = find<AbilityImage>("Art" + i);
    const alias = find<ImagePanel>("Alias" + i);
    let ability = "";
    wrap.SetPanelEvent("onmouseover", () => {
        if (ability) $.DispatchEvent("DOTAShowAbilityTooltip", wrap, ability);
    });
    wrap.SetPanelEvent("onmouseout", () => $.DispatchEvent("DOTAHideAbilityTooltip", wrap));
    return (skill: string) => {
        if (ability === skill) return;
        // The texture may belong to a different spell. Always inspect the real skill.
        ability = skill;
        wrap.visible = !!skill;
        const uri = PICKER_ICONS[skill];
        art.visible = !uri;
        alias.visible = !!uri;
        if (uri) alias.SetImage(uri);
        else art.abilityname = skill;
    };
});

let selected = buttons.find(row => row.cm.uid === INITIAL_CM) ?? buttons[0];
let pending = false;
let range = 0;
let onlyMatch: typeof selected | undefined;
const editor = allocationEditor(root, selected.cm.heroNpc);

// Hovering changes only the preview. Allocation and confirmation always belong
// to the gold-framed tile.
function preview(cm: Climber): void {
    inspect.visible = selected.cm.uid !== cm.uid;
    profile.SetHasClass("Inspecting", inspect.visible);
    portrait.heroname = cm.heroNpc;
    code.text = "#" + cm.uid;
    role.text = attributes[cm.primaryAttr] + "  ·  " + (cm.ranged ? "Ranged" : "Melee");
    name.text = cm.name;
    skills.forEach((show, i) => show(cm.skills[i]));
}

function pin(row: typeof selected): void {
    if (pending) return;
    if (selected !== row) {
        selected.tile.RemoveClass("Selected");
        editor.switchHero(row.cm.heroNpc);
        selected = row;
    }
    selected.tile.AddClass("Selected");
    confirm.text = "Climb with " + selected.cm.name;
    preview(selected.cm);
}

function filter(): void {
    const term = query.text.trim().toLowerCase().replace(/^#/, "");
    const totals = { STR: 0, AGI: 0, INT: 0, ALL: 0 };
    let count = 0;
    for (const row of buttons) {
        const hit = (range === 0 || range === (row.cm.ranged ? 2 : 1)) && row.search.includes(term);
        row.tile.SetHasClass("Faded", !hit);
        if (!hit) continue;
        ++totals[row.cm.primaryAttr];
        onlyMatch = row;
        ++count;
    }
    if (count !== 1) onlyMatch = undefined;
    for (const attr of ["STR", "AGI", "INT", "ALL"] as const) counts[attr].text = String(totals[attr]);
    matches.text = count === COMMANDERS.length ? count + " Commanders" : `${count} of ${COMMANDERS.length}`;
    ranges.forEach((tab, i) => tab.SetHasClass("Selected", i === range));
}

for (const row of buttons) {
    row.tile.SetPanelEvent("onactivate", () => pin(row));
    row.tile.SetPanelEvent("onmouseover", () => { if (!pending) preview(row.cm); });
    row.tile.SetPanelEvent("onmouseout", () => preview(selected.cm));
}
ranges.forEach((tab, i) => tab.SetPanelEvent("onactivate", () => {
    range = i;
    filter();
}));
query.SetPanelEvent("ontextentrychange", filter);
query.SetPanelEvent("ontextentrysubmit", () => {
    if (onlyMatch) pin(onlyMatch);
    draft.SetFocus();
});
find("Clear").SetPanelEvent("onactivate", () => {
    range = 0;
    query.text = "";
    filter();
    draft.SetFocus();
});

function lock(value: boolean, message = ""): void {
    pending = value;
    folio.SetHasClass("Pending", value);
    folio.hittestchildren = !value;
    query.enabled = !value;
    confirm.text = (value ? "Preparing " : "Climb with ") + selected.cm.name;
    if (message) {
        notice.AddClass("Error");
        notice.text = message;
    }
}

const selection = DOTA_GameState.DOTA_GAMERULES_STATE_HERO_SELECTION;
find("Lock").SetPanelEvent("onactivate", () => {
    if (pending || Game.GetState() !== selection) return;
    lock(true);
    Game.EmitSound("HeroPicker.Selected");
    GameEvents.SendCustomGameEventToServer("lotus_choose", { uid: selected.cm.uid, alloc: editor.payload() });
});

function applyServerPick(pick: CustomNetTableDeclarations["lotus_route"]["pick"]): void {
    if (pick.locked) {
        const choice = buttons.find(row => row.cm.uid === pick.uid);
        if (choice && choice !== selected) {
            lock(false);
            pin(choice);
        }
        lock(true);
    } else if (pick.error) {
        lock(false, pick.error);
    }
}

// As in Tavern the engine may rebuild MainContents during hero selection.
// Keep this single XML tree on PreGame itself and retire both subscriptions
// as soon as the draft ends. No polling survives on the mountain.
function mount(): Panel | null {
    let hud = root;
    while (hud.GetParent() && hud.id !== "Hud" && hud.paneltype !== "DOTAHud") hud = hud.GetParent()!;
    const preGame = hud.FindChildTraverse("PreGame");
    if (!preGame) return null;
    if (root.GetParent() !== preGame) root.SetParent(preGame);
    preGame.style.visibility = "visible";
    preGame.style.opacity = "1";
    preGame.hittest = true;
    for (const id of ["MainContents", "BottomPanels", "Header"]) {
        const native = preGame.FindChildTraverse(id);
        if (native) {
            native.visible = false;
            native.hittest = false;
        }
    }
    return preGame;
}

const net = CustomNetTables.SubscribeNetTableListener("lotus_route", (_, key, data) => {
    if (key === "pick" && data && "locked" in data) applyServerPick(data);
});
const events = GameEvents.Subscribe("game_rules_state_change", () => $.Schedule(0, updatePhase));
function updatePhase(): void {
    if (!root.IsValid()) return;
    const state = Game.GetState();
    root.visible = state === selection;
    if (state === selection) {
        mount();
        draft.SetFocus();
        $.Schedule(0.15, () => {
            if (root.IsValid() && Game.GetState() === selection) mount();
        });
    } else if (state >= DOTA_GameState.DOTA_GAMERULES_STATE_STRATEGY_TIME) {
        const preGame = root.GetParent();
        if (preGame?.id === "PreGame") {
            if (state === DOTA_GameState.DOTA_GAMERULES_STATE_STRATEGY_TIME) $.DispatchEvent("DOTASkipIntoGame", preGame);
            preGame.visible = false;
            preGame.hittest = false;
        }
        $.DispatchEvent("DOTAHideAbilityTooltip", root);
        CustomNetTables.UnsubscribeNetTableListener(net);
        GameEvents.Unsubscribe(events);
    }
}

pin(selected);
filter();
const snapshot = CustomNetTables.GetTableValue("lotus_route", "pick");
if (snapshot) applyServerPick(snapshot);
updatePhase();
