import {
    RPG_POOL1_KEYS, RPG_POOL2_KEYS, adaptRpgAllocForHeroSwitch, adaptRpgPresetForHero,
    getDefaultRpgAlloc, getPool1Budget, getPool2Budget, isSameRpgPoints, isZeroManaHero,
    isZeroStrHero, sumRpgPool1, sumRpgPool2, toRpgAllocWire,
} from "../../vscripts/shared/rpg_alloc_shared";
import { RPG_ATTRIBUTES_GEN as config, type RpgPoolStatSpec, type RpgStatKey } from "../../vscripts/shared/rpg_attributes_generated";

function amount(key: RpgStatKey, value: number, spec: RpgPoolStatSpec): string {
    if (key === "atk") return `${value}–${value + (spec.spread ?? 0)}`;
    if (key === "bat") return value.toFixed(2) + " s";
    if (key === "hp_regen" || key === "mp_regen") return value.toFixed(1) + "/s";
    if (key.endsWith("_g")) return "+" + value.toFixed(1);
    return String(value);
}

// Edits are local until the one lock request. Keep the two budgets independent
// and use the same preset/refund paths as the server when switching Commanders.
export function allocationEditor(root: Panel, hero: string) {
    const find = <T extends Panel = Panel>(id: string) => root.FindChildTraverse(id) as T;
    const notice = find<LabelPanel>("Notice");
    const base = find<LabelPanel>("BaseBudget");
    const growth = find<LabelPanel>("GrowthBudget");
    let alloc = getDefaultRpgAlloc(hero);
    let hint = "";
    find("Build").visible = config.enabled;

    const primary = ([-1, 0, 1, 2, 3] as const).map((value, i) => {
        const button = find("Primary" + i);
        button.SetPanelEvent("onactivate", () => {
            if (!button.enabled) return;
            alloc.primary_attr = value;
            redraw();
        });
        return { button, value };
    });

    const presets = [0, 1, 2, 3, 4, 5].map(i => {
        const button = find("Preset" + i);
        const preset = config.presets[i];
        button.visible = !!preset;
        if (preset) {
            find<LabelPanel>("PresetName" + i).text = preset.name;
            button.SetPanelEvent("onactivate", () => {
                alloc = adaptRpgPresetForHero(preset, hero);
                redraw();
            });
        }
        return { button, preset };
    });

    function bind(key: RpgStatKey, spec: RpgPoolStatSpec, perLevel: boolean) {
        const row = find("Row_" + key);
        const value = find<LabelPanel>("Value_" + key);
        const meter = find("Spent_" + key);
        const less = find("Less_" + key);
        const more = find("More_" + key);
        const reading = value.GetParent()!;
        reading.hittestchildren = false;
        reading.SetPanelEvent("onmouseover", () => {
            if (row.BHasClass("Restricted") || notice.BHasClass("Error")) return;
            const step = (spec.step > 0 ? "+" : "") + spec.step;
            notice.text = `${alloc[key]} / ${spec.maxPoints} points invested   ·   ${step} per point`;
        });
        reading.SetPanelEvent("onmouseout", () => {
            if (!notice.BHasClass("Error")) notice.text = hint;
        });
        less.SetPanelEvent("onactivate", () => {
            if (!less.enabled) return;
            alloc[key]--;
            redraw();
        });
        more.SetPanelEvent("onactivate", () => {
            if (!more.enabled) return;
            alloc[key]++;
            redraw();
        });
        return { key, spec, row, value, meter, less, more, perLevel };
    }
    const rows = [
        ...RPG_POOL1_KEYS.map(key => bind(key, config.pool1[key], false)),
        ...RPG_POOL2_KEYS.map(key => bind(key, config.pool2[key], true)),
    ];

    function redraw(): void {
        notice.RemoveClass("Error");
        if (!config.enabled) {
            notice.text = "Your Commander starts with native attributes.";
            return;
        }
        const noStr = isZeroStrHero(hero);
        const noMana = isZeroManaHero(hero);
        const maxBase = getPool1Budget(hero);
        const maxGrowth = getPool2Budget();
        const freeBase = maxBase - sumRpgPool1(alloc);
        const freeGrowth = maxGrowth - sumRpgPool2(alloc);
        base.text = `${freeBase} / ${maxBase} points left`;
        growth.text = `${freeGrowth} / ${maxGrowth} points left`;
        base.SetHasClass("Available", freeBase > 0);
        growth.SetHasClass("Available", freeGrowth > 0);
        for (const { button, value } of primary) {
            button.SetHasClass("Selected", alloc.primary_attr === value);
            button.enabled = !(noStr && value === 0);
        }
        for (const { button, preset } of presets) {
            if (!preset || preset.id === "reset") continue;
            const candidate = adaptRpgPresetForHero(preset, hero);
            button.SetHasClass("Selected", candidate.primary_attr === alloc.primary_attr && isSameRpgPoints(alloc, candidate));
        }
        for (const { key, spec, row, value, meter, less, more, perLevel } of rows) {
            const restricted = (noStr && (key === "str" || key === "str_g")) || (noMana && key === "mp_regen");
            const points = alloc[key];
            less.enabled = !restricted && points > 0;
            more.enabled = !restricted && points < spec.maxPoints && (perLevel ? freeGrowth : freeBase) > 0;
            row.SetHasClass("Restricted", restricted);
            value.text = amount(key, restricted ? 0 : spec.floor + spec.step * points, spec);
            meter.style.width = `${spec.maxPoints ? 100 * points / spec.maxPoints : 0}%`;
        }

        hint = freeBase || freeGrowth ? "Points left. Starting locks this build."
            : noStr ? "Strength stays at zero. Points refunded."
            : noMana ? "Mana regeneration stays at zero."
            : "Use − to free a point and + to spend it.";
        notice.text = hint;
    }
    redraw();
    return {
        switchHero(next: string) {
            alloc = adaptRpgAllocForHeroSwitch(alloc, hero, next);
            hero = next;
            redraw();
        },
        payload: () => toRpgAllocWire(alloc),
    };
}
