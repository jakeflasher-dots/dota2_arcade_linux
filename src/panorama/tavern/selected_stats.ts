/** Reuse the status, combat and selected-modifier shards. No additional
 * entity sampling. A selection change never transfers the last unit's stats. */
import { cleanEngineFloat32, el, fmtDec1, fmtDec2, fmtInt, lbl, setText, show } from "../shared/ui_helpers";
import { S } from "./dom_and_state";

type SelectedStatsSnapshot = NetworkedData<OtSelectedEffects>;

const root = el("OtSelectedStats");
const health = lbl("OtSelectedHealth");
const mana = lbl("OtSelectedMana");
const defense = lbl("OtSelectedDefense");
const attributes = lbl("OtSelectedAttributes");
let selected: SelectedStatsSnapshot | undefined;
let selectedForgeRev = -1;
let current: NetworkedData<OtStateNetTable> | NetworkedData<OtCombatTickPayload> | undefined;

export function syncSelectionStats(data: NetworkedData<OtSelectedEffects> | null | undefined): void {
    const next = data ?? undefined;
    if (
        selected &&
        next &&
        selected.entindex === next.entindex &&
        selected.phase === next.phase &&
        selected.round === next.round &&
        selected.unit === next.unit &&
        selected.armor === next.armor &&
        selected.mr_pct === next.mr_pct &&
        selected.hp === next.hp &&
        selected.max_hp === next.max_hp &&
        selected.mana === next.mana &&
        selected.max_mana === next.max_mana &&
        selected.hp_regen === next.hp_regen &&
        selected.mana_regen === next.mana_regen &&
        selected.str === next.str &&
        selected.agi === next.agi &&
        selected.int === next.int
    ) {
        return;
    }
    selected = next;
    S.lastSelectedEffects = selected;
    selectedForgeRev = selected ? S.lastBodyForgeRev : -1;
    renderSelectionStats();
}

function line(label: LabelPanel | null, text: string): void {
    if (text) setText(label, text);
    show(label, text !== "");
}

function regenSuffix(rate: number | undefined): string {
    if (rate === undefined || rate === 0 || !Number.isFinite(rate)) return "";
    const clean = cleanEngineFloat32(rate);
    const txt = fmtDec1(clean);
    if (txt === "0" || txt === "—") return "";
    return ` (${clean > 0 ? "+" : ""}${txt}/秒)`;
}

export function renderSelectionStats(packet?: typeof current): void {
    const st = S.lastState;
    if (packet) {
        current = packet;
    }
    if (!st || !current || !(st.commander_entindex && st.commander_entindex > 0)) {
        show(root, false);
        return;
    }
    const queryUnit = Players.GetLocalPlayerPortraitUnit();
    const sel =
        selected?.phase === st.phase &&
        selected.round === st.round &&
        selected.entindex > 0 &&
        (queryUnit <= 0 || selected.entindex === queryUnit)
            ? selected
            : undefined;
    const activeEnt = sel?.entindex ?? (queryUnit > 0 ? queryUnit : st.commander_entindex);
    const commander = activeEnt === st.commander_entindex;
    const hp = commander ? (current.commander_hp ?? sel?.hp) : sel?.hp;
    const maxHp = commander ? (current.commander_max_hp ?? sel?.max_hp) : sel?.max_hp;
    const mp = commander ? (current.commander_mana ?? sel?.mana) : sel?.mana;
    const maxMp = commander ? (current.commander_max_mana ?? sel?.max_mana) : sel?.max_mana;
    const source = commander ? "主帅" : "选中单位";
    const forge =
        commander && S.lastBodyForgeData?.cmd_entindex === st.commander_entindex ? S.lastBodyForgeData : undefined;
    const forgeNewer = !!forge && S.lastBodyForgeRev > selectedForgeRev;
    const armor = forgeNewer ? (forge.cmd_total_armor ?? sel?.armor) : (sel?.armor ?? forge?.cmd_total_armor);
    const mr = forgeNewer ? (forge.cmd_mr_pct ?? sel?.mr_pct) : (sel?.mr_pct ?? forge?.cmd_mr_pct);
    const hasHp = hp !== undefined && maxHp !== undefined;
    const hasMp = mp !== undefined && maxMp !== undefined && (commander || maxMp > 0);
    const hasDef = armor !== undefined && mr !== undefined;
    const hpText = hasHp ? `${source}生命：${fmtInt(hp)} / ${fmtInt(maxHp)}${regenSuffix(sel?.hp_regen)}` : "";
    const mpText = hasMp ? `法力：${fmtInt(mp)} / ${fmtInt(maxMp)}${regenSuffix(sel?.mana_regen)}` : "";
    const defText = hasDef
        ? `${hasHp ? "" : source + " · "}护甲 ${fmtDec1(cleanEngineFloat32(armor))} · 魔抗 ${fmtDec1(cleanEngineFloat32(mr))}%`
        : "";
    // For Commander, build attributes include natural growth while keeping
    // temporary effects separate from invested attribute conversion.
    let attrText = "";
    if (forge?.cmd_total_str !== undefined && forge.cmd_total_agi !== undefined && forge.cmd_total_int !== undefined) {
        attrText = `配装：力 ${fmtDec2(cleanEngineFloat32(forge.cmd_total_str))} · 敏 ${fmtDec2(cleanEngineFloat32(forge.cmd_total_agi))} · 智 ${fmtDec2(cleanEngineFloat32(forge.cmd_total_int))}`;
    } else if (sel?.str !== undefined && sel.agi !== undefined && sel.int !== undefined) {
        attrText = `属性：力 ${fmtDec2(cleanEngineFloat32(sel.str))} · 敏 ${fmtDec2(cleanEngineFloat32(sel.agi))} · 智 ${fmtDec2(cleanEngineFloat32(sel.int))}`;
    }
    line(health, hpText);
    line(mana, mpText);
    line(defense, defText);
    line(attributes, attrText);
    show(root, hasHp || hasMp || hasDef || attrText !== "");
}
