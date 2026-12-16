import { EVENTS, FIRST_EVENT } from "../generated/events";
import { EVENT_ICONS, REWARD_ICONS } from "../generated/symbols";

// Keep the courier directory local to Panorama. Only the first open loads
// inventory portraits. All forty tiles share one read-only detail panel.
function bindDirectory(): () => void {
    const book = $.GetContextPanel().FindChildTraverse("EventBook")!;
    const find = <T extends Panel = Panel>(id: string) => book.FindChildTraverse(id) as T;
    const title = find<LabelPanel>("EventName");
    const host = find<LabelPanel>("EventHost");
    const portrait = find<ImagePanel>("EventPortrait");
    const type = find<LabelPanel>("EventType");
    const glyph = find("EventKind");
    const prizes = [0, 1, 2, 3].map(i => find("Prize" + i));
    const first = find<LabelPanel>("OfferA");
    const second = find<LabelPanel>("OfferB");
    const tiles = EVENTS.map((_, i) => find("Visit" + i));
    let selected: number = FIRST_EVENT;
    let displayed = -1;

    function inspect(index: number): void {
        if (index === displayed) return;
        displayed = index;
        const event = EVENTS[index];
        const kind = EVENT_ICONS[event.event];
        title.text = event.id + "   " + event.title;
        host.text = event.host;
        portrait.SetImage(event.image);
        type.text = kind.label;
        type.SwitchClass("event", kind.style);
        glyph.SwitchClass("event", kind.style);
        prizes.forEach((icon, slot) => {
            const reward = REWARD_ICONS[event.rewards[slot]];
            icon.visible = !!reward;
            if (reward) icon.SwitchClass("reward", reward);
        });
        first.text = event.choices[0];
        second.text = event.choices[1];
    }

    tiles.forEach((tile, i) => {
        (tile.FindChildTraverse("Visitor" + i) as ImagePanel).SetImage(EVENTS[i].image);
        tile.SetPanelEvent("onactivate", () => {
            tiles[selected].RemoveClass("Marked");
            selected = i;
            tile.AddClass("Marked");
            inspect(i);
        });
        tile.SetPanelEvent("onmouseover", () => inspect(i));
        tile.SetPanelEvent("onmouseout", () => inspect(selected));
    });
    tiles[selected].AddClass("Marked");
    return () => inspect(selected);
}

let restore: (() => void) | undefined;
export function showEvents(): void {
    restore ??= bindDirectory();
    restore();
}
