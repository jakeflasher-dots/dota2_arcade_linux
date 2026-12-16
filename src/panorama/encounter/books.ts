import { showEquipment } from "./equipment";
import { showEvents } from "./events";

const root = $.GetContextPanel();
let active: { panel: Panel; button: Panel } | undefined;

export function closeGuide(): void {
    if (!active) return;
    active.panel.RemoveClass("Shown");
    active.button.RemoveClass("Marked");
    active = undefined;
}

export function openGuide(): Panel | undefined {
    return active?.panel;
}

function bind(name: string, panelId: string, show?: () => void): void {
    const panel = root.FindChildTraverse(panelId)!;
    const button = root.FindChildTraverse(name + "Toggle")!;
    const book = { panel, button };
    button.SetPanelEvent("onactivate", () => {
        const closing = active === book;
        closeGuide();
        if (closing) return;
        show?.();
        active = book;
        button.AddClass("Marked");
        panel.AddClass("Shown");
    });
    root.FindChildTraverse("Close" + name)!.SetPanelEvent("onactivate", closeGuide);
}

bind("Legend", "LegendBook");
bind("Guide", "Guide", showEquipment);
bind("Events", "EventBook", showEvents);
