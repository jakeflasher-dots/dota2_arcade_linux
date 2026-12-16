import { BADGE_ICONS, MODIFIER_ICONS, ROUTE_ICONS, REWARD_ICONS, EVENT_ICONS, ATTACK_ICONS, STATUS } from "../generated/symbols";
import { rosterKey } from "../../vscripts/shared/intro";
import { ROSTER } from "../../vscripts/shared/route_generated";
import { updateGuidePotency } from "./equipment";

const root = $.GetContextPanel().FindChildTraverse("UnitPreview")!;
const child = <T extends Panel>(id: string) => root.FindChildTraverse(id) as T;
const uid = child<LabelPanel>("BaseUID");
const typeGlyph = child<Panel>("TypeGlyph");
const role = child<LabelPanel>("BaseRole");
const name = child<LabelPanel>("BaseName");
const pinned = child<ImagePanel>("Pinned");
const legends = child<Panel>("Legends");
const eventSeal = child<Panel>("EventSeal");
const eventGlyph = child<Panel>("EventGlyph");
const gear = child<Panel>("Gear");
const slots = [0,1,2,3].map(i => child<Panel>("Loot" + i));

const primaries: Record<string, number> = { Strength: 0, Agility: 1, Intellect: 2 };
const statRows = STATUS.map(id => ({ id, label: child<LabelPanel>(id) }));
const attackSymbol = child<Panel>("AttackSymbol");

const fmt = (n: number) => String(Math.round(n * 10) / 10);
const precise = (n: number) => String(Math.round(n * 100) / 100);
const signed = (n: number) => (n > 0 ? "+" : "") + fmt(n);

export function updateStats(s: ClimberStats): void {
    const direct = Number(s.directPotency);
    const attributes = Number(s.attributePotency);
    updateGuidePotency(direct, attributes);
    attackSymbol.SwitchClass("stat", s.attackAvg > 0 ? ATTACK_ICONS.Attack : ATTACK_ICONS.BaseAttack);
    const values: Record<typeof STATUS[number], string> = {
        Level: String(s.level), Health: fmt(s.hp), Mana: fmt(s.mana),
        Strength: fmt(s.str) + " +" + fmt(s.strGrowth), Agility: fmt(s.agi) + " +" + fmt(s.agiGrowth),
        Intellect: fmt(s.int) + " +" + fmt(s.intGrowth),
        Attack: s.attackAvg > 0 ? fmt(s.attackAvg) : fmt(s.baseAttackMin) + "–" + fmt(s.baseAttackMax),
        AttackSpeed: fmt(s.attackSpeed), Interval: precise(s.attackInterval), Range: fmt(s.attackRange),
        Armor: fmt(s.armor), MagicResist: fmt(s.magicResist) + "%", StatusResist: fmt(s.statusResist) + "%",
        Evasion: fmt(s.evasion) + "%", SpellAmp: fmt(s.spellAmp) + "%",
        Potency: fmt(100 * (direct + attributes)) + "%", Cooldown: fmt(s.cooldownReduction) + "%",
        CastRange: signed(s.castRangeBonus), HealthRegen: precise(s.hpRegen), ManaRegen: precise(s.manaRegen),
        Speed: fmt(s.speed),
    };
    statRows.forEach(({ id, label }) => {
        label.text = values[id];
        if (id in primaries) label.SetHasClass("Primary", s.primary === primaries[id] || s.primary === 3);
    });
    root.AddClass("StatsReady");
}

const gearSlots = [0,1,2,3,4,5,6,7,8,15,16].map(slot => ({ slot, icon: child<ItemImage>("Gear" + slot) }));
export function updateGear(list: string): void {
    gear.visible = !!list;
    if (!list) return;
    const names: Record<string, string> = {};
    for (const pair of list.split(",")) {
        const [slot, name] = pair.split(":");
        names[slot] = name;
    }
    for (const { slot, icon } of gearSlots) {
        icon.visible = !!names[slot];
        if (names[slot]) icon.itemname = names[slot];
    }
}

let shown = "";
export function previewUnit(kind: StopKind, mega: boolean, isPinned: boolean, player: Climber): void {
    // Landing addresses, tier and scale are intentionally absent from the model key.
    pinned.visible = isPinned;
    if (kind === "S") {
        if (shown === player.uid) return;
        shown = player.uid;
        root.AddClass("Ready");
        root.AddClass("Traveler");
        root.RemoveClass("Mega");
        uid.text = "#" + player.uid;
        const badge = BADGE_ICONS.Commander;
        role.text = badge.label;
        role.SwitchClass("symbol", badge.style);
        typeGlyph.SwitchClass("symbol", badge.style);
        name.text = player.name;
        legends.visible = false;
        return;
    }
    const rkey = rosterKey(kind, mega);
    const key = kind === "M" ? "M" + player.uid : rkey;
    if (shown === key) return;
    shown = key;
    root.AddClass("Ready");
    root.RemoveClass("Traveler");
    const isMega = mega && (kind === "C" || kind === "N");
    root.SetHasClass("Mega", isMega);
    uid.text = "#" + (kind === "M" ? player.uid : rkey);
    const symbol = ROUTE_ICONS[kind];
    role.text = isMega ? MODIFIER_ICONS.Mega.label + " " + symbol.label : symbol.label;
    role.SwitchClass("symbol", isMega ? MODIFIER_ICONS.Mega.style : symbol.style);
    typeGlyph.SwitchClass("symbol", symbol.style);
    name.text = kind === "M" ? player.name : ROSTER[rkey].name;
    legends.visible = true;
    eventSeal.visible = kind === "E";
    if (kind === "E") eventGlyph.SwitchClass("symbol", EVENT_ICONS[ROSTER.E.event].style);
    const rewards = ROSTER[rkey].rewards;
    slots.forEach((slot, i) => {
        const glyph = REWARD_ICONS[rewards[i]];
        slot.visible = !!glyph;
        if (glyph) slot.SwitchClass("symbol", glyph);
    });
}
