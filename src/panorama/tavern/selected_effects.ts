import { setItemIconWithRelic } from "../shared/item_tooltip_shared";
import { NON_SPELLICON_ABILITY_FALLBACK_URIS } from "../shared/hud_catalog";
import { readTable } from "../shared/number_wire";
import {
    OT_STAT_ICONS,
    cls,
    setAbilWithFallback,
    setImg,
    setPanelEnum,
    setText,
    show,
    type OtStatIconKey,
} from "../shared/ui_helpers";
import { P, S, SE_MAX_CHIPS, SE_MAX_ROWS, rootPanel, tSched, uiCfg, type SelectedEffectRowDom } from "./dom_and_state";
import { syncSelectionStats } from "./selected_stats";

type Snapshot = NetworkedData<OtSelectedEffects>;
let current: Snapshot | undefined;
let watched = -1;
let round = -1;
let phase = "";
let allowed = false;
const COMBAT_WATCH_DEBOUNCE_SEC = 0.5;
let dirtyList = false;
let lastWatchSentAt = -10;
let deferredWatchPending = false;
let hovered = "";
let hasVisibleRows = false;

interface RenderRowSpec {
    key: string;
    src: string;
    chips: string[];
    focused: boolean;
}

const lastRowCache: string[] = Array.from({ length: SE_MAX_ROWS }, () => "");
const lastRowSynced: boolean[] = Array.from({ length: SE_MAX_ROWS }, () => false);
const lastRowFocused: boolean[] = Array.from({ length: SE_MAX_ROWS }, () => false);
const lastRowIsLast: boolean[] = Array.from({ length: SE_MAX_ROWS }, () => false);
const lastChipColor: (string | null | undefined)[][] = Array.from({ length: SE_MAX_ROWS }, () =>
    Array.from({ length: SE_MAX_CHIPS }, () => undefined),
);

function isStatIconKey(k: string): k is OtStatIconKey {
    return k in OT_STAT_ICONS;
}

function isNegChip(statKey: string, valText: string, beneficialNeg: boolean): boolean {
    if (beneficialNeg) return false;
    return (
        valText.charCodeAt(0) === 45 || // '-'
        statKey === "armor_break" ||
        statKey === "slow" ||
        statKey === "blind" ||
        statKey === "heal_cut" ||
        statKey === "vuln"
    );
}

function renderSourceBadge(row: SelectedEffectRowDom, srcToken: string): void {
    // Keep row.src visible as a 25px left gutter spacer on wrapped continuation rows (srcToken === "").
    show(row.src, true);
    if (!srcToken) {
        show(row.item, false);
        show(row.abil, false);
        show(row.icon, false);
        return;
    }
    const sep = srcToken.indexOf(":");
    const kind = sep > 0 ? srcToken.slice(0, sep) : "k";
    const id = sep > 0 ? srcToken.slice(sep + 1) : srcToken;
    if (kind === "i" && id) {
        setItemIconWithRelic(row.item, id);
        show(row.item, true);
        show(row.abil, false);
        show(row.icon, false);
        return;
    }
    if (kind === "a" && id) {
        show(row.item, false);
        setPanelEnum(row.icon, "__otTint", "");
        setAbilWithFallback(row.abil, row.icon, id, NON_SPELLICON_ABILITY_FALLBACK_URIS);
        return;
    }
    show(row.item, false);
    show(row.abil, false);
    const key: OtStatIconKey = isStatIconKey(id) ? id : "debuff_duration";
    const spec = OT_STAT_ICONS[key];
    setImg(row.icon, spec.uri);
    setPanelEnum(row.icon, "__otTint", spec.cssTintClass);
    show(row.icon, true);
}

function renderRow(rowIdx: number, spec: RenderRowSpec | undefined, isLast: boolean): void {
    const row = P.selectedEffectRows[rowIdx];
    if (!row) return;
    if (!spec) {
        if (!lastRowSynced[rowIdx] || lastRowCache[rowIdx] !== "") {
            lastRowSynced[rowIdx] = true;
            lastRowCache[rowIdx] = "";
            lastRowFocused[rowIdx] = false;
            lastRowIsLast[rowIdx] = false;
            cls(row.root, "Focused", false);
            cls(row.root, "LastRow", false);
            show(row.root, false);
        }
        return;
    }
    show(row.root, true);
    if (!lastRowSynced[rowIdx] || lastRowFocused[rowIdx] !== spec.focused) {
        lastRowFocused[rowIdx] = spec.focused;
        cls(row.root, "Focused", spec.focused);
    }
    if (!lastRowSynced[rowIdx] || lastRowIsLast[rowIdx] !== isLast) {
        lastRowIsLast[rowIdx] = isLast;
        cls(row.root, "LastRow", isLast);
    }
    lastRowSynced[rowIdx] = true;
    if (lastRowCache[rowIdx] === spec.key) return;
    lastRowCache[rowIdx] = spec.key;

    renderSourceBadge(row, spec.src);
    const chipCount = Math.min(SE_MAX_CHIPS, spec.chips.length);
    for (let c = 0; c < SE_MAX_CHIPS; c++) {
        const chip = row.chips[c];
        if (c >= chipCount) {
            show(chip.root, false);
            continue;
        }
        const rawChip = spec.chips[c];
        const colon = rawChip.indexOf(":");
        const rawKey = colon > 0 ? rawChip.slice(0, colon) : "";
        const rawVal = colon > 0 ? rawChip.slice(colon + 1) : rawChip;
        const beneficialNeg = rawVal.charCodeAt(0) === 126; // '~' marks beneficial negative (e.g. BAT / mana cost)
        const valText = beneficialNeg ? rawVal.slice(1) : rawVal;
        const iconKey: OtStatIconKey = isStatIconKey(rawKey) ? rawKey : "debuff_duration";
        const iconSpec = OT_STAT_ICONS[iconKey];
        setImg(chip.icon, iconSpec.uri);
        const neg = isNegChip(iconKey, valText, beneficialNeg);
        const warn = !neg && iconKey === "stored";
        setPanelEnum(
            chip.icon,
            "__otTint",
            neg && (iconKey === "magic_resist" || iconKey === "health") ? "OtTintCarnelian" : iconSpec.cssTintClass,
        );
        setText(chip.val, valText);
        cls(chip.val, "Neg", neg);
        cls(chip.val, "Warn", warn);
        if (chip.val) {
            const wantColor = neg || warn ? null : iconSpec.valHex;
            if (lastChipColor[rowIdx][c] !== wantColor) {
                lastChipColor[rowIdx][c] = wantColor;
                chip.val.style.color = wantColor;
            }
        }
        cls(chip.root, "LastChip", c === chipCount - 1);
        show(chip.root, true);
    }
}

function pushTokenRow(out: RenderRowSpec[], raw: string, focused: boolean, allowWrap: boolean, perRow: number): void {
    if (!raw || out.length >= SE_MAX_ROWS) return;
    const clean = raw.charCodeAt(0) === 63 ? raw.slice(1) : raw; // strip '?'
    const parts = clean.split("|");
    if (parts.length < 2) return;
    const src = parts[0];
    const allChips = parts.slice(1);
    const cap = Math.max(1, Math.min(SE_MAX_CHIPS, perRow));
    if (!allowWrap || allChips.length <= cap) {
        const slice = allChips.slice(0, cap);
        out.push({ key: src + "|" + slice.join("|"), src, chips: slice, focused });
        return;
    }
    for (let offset = 0; offset < allChips.length && out.length < SE_MAX_ROWS; offset += cap) {
        const slice = allChips.slice(offset, offset + cap);
        const rowSrc = offset === 0 ? src : "";
        out.push({ key: rowSrc + "|" + slice.join("|"), src: rowSrc, chips: slice, focused });
    }
}

// Buff serials distinguish concurrent instances from different casters. Preserve
// the native tooltip and float the hovered buff's exact icon chips to row 0.
function renderEffects(): void {
    const rows = current?.rows;
    const plan: RenderRowSpec[] = [];
    const perRow = rootPanel?.BHasClass("NarrowHud") ? 2 : SE_MAX_CHIPS;
    if (rows) {
        const top = hovered ? rows[hovered] : undefined;
        if (top) {
            pushTokenRow(plan, top, true, true, perRow);
        }
        const keys = Object.keys(rows);
        // Prioritize pending HP debits ("p0"..) before ordinary buffs so they are never pushed off the strip.
        for (let i = 0; i < keys.length && plan.length < SE_MAX_ROWS; i++) {
            const id = keys[i];
            if (id === hovered || id.charCodeAt(0) !== 112) continue; // 'p'
            const raw = rows[id];
            if (!raw || raw.charCodeAt(0) === 63) continue;
            pushTokenRow(plan, raw, false, false, perRow);
        }
        for (let i = 0; i < keys.length && plan.length < SE_MAX_ROWS; i++) {
            const id = keys[i];
            if (id === hovered || id.charCodeAt(0) === 112) continue;
            const raw = rows[id];
            if (!raw || raw.charCodeAt(0) === 63) continue; // '?' hover-only walls stay hidden ambiently
            pushTokenRow(plan, raw, false, false, perRow);
        }
    }
    const visCount = plan.length;
    for (let r = 0; r < SE_MAX_ROWS; r++) {
        renderRow(r, r < visCount ? plan[r] : undefined, r === visCount - 1);
    }
    hasVisibleRows = visCount > 0;
    show(P.selectedEffects, allowed && hasVisibleRows);
}

const hooks = uiCfg as typeof uiCfg & {
    otBuffHoverInstalled?: boolean;
    otFocusBuff?: (ent: number, serial: number) => void;
};
hooks.otFocusBuff = (ent, serial) => {
    const next = ent === watched && serial >= 0 ? String(serial) : "";
    if (hovered !== next && (current?.rows?.[hovered] || current?.rows?.[next])) {
        hovered = next;
        renderEffects();
    } else {
        hovered = next;
    }
};
if (!hooks.otBuffHoverInstalled) {
    hooks.otBuffHoverInstalled = true;
    $.RegisterForUnhandledEvent("DOTAShowBuffTooltip", (...args: unknown[]) => {
        const first = typeof args[0] === "number" ? 0 : 1;
        hooks.otFocusBuff?.(Number(args[first]), Number(args[first + 1]));
    });
    $.RegisterForUnhandledEvent("DOTAHideBuffTooltip", () => hooks.otFocusBuff?.(-1, -1));
}

// Native modifier changes can arrive several times in one frame. Use the
// existing portrait invalidation pass and keep only the latest request.
export function markEffectsChanged(): void {
    dirtyList = true;
}

export function allowSelectedEffects(visible: boolean): void {
    allowed = visible;
    show(P.selectedEffects, visible && hasVisibleRows);
}

export function refreshSelectedEffectsLayout(): void {
    if (current !== undefined || hasVisibleRows) renderEffects();
}

function sameRows(
    a: Record<string, string> | null | undefined,
    b: Record<string, string> | null | undefined,
): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    let countA = 0;
    for (const k in a) {
        if (a[k] !== b[k]) return false;
        countA++;
    }
    let countB = 0;
    for (const _k in b) countB++;
    return countA === countB;
}

function display(snapshot: Snapshot | undefined): void {
    const prev = current;
    current = snapshot;
    syncSelectionStats(snapshot);
    if (!snapshot) {
        hovered = "";
        if (prev !== undefined || hasVisibleRows) renderEffects();
        return;
    }
    if (prev && prev.entindex === snapshot.entindex && sameRows(prev.rows, snapshot.rows)) {
        return;
    }
    renderEffects();
}

export function onSelectedEffects(data: Snapshot | null | undefined): void {
    if (!data || data.entindex <= 0) {
        display(undefined);
        return;
    }
    const portrait = Players.GetLocalPlayerPortraitUnit();
    if (data.entindex !== watched || data.entindex !== portrait || data.phase !== phase || data.round !== round ||
        !Entities.IsValidEntity(portrait) || !Entities.IsAlive(portrait) || data.unit !== Entities.GetUnitName(portrait)) return;
    display(data);
}

export function syncEffectPortrait(portrait: EntityIndex, alive: boolean, force = false): void {
    const next = alive && portrait > 0 ? portrait : -1;
    const nextRound = S.lastState?.round ?? -1;
    const changed = next !== watched || S.currentPhase !== phase || round !== nextRound;
    if (!changed && !dirtyList && !force) return;
    const inCombat = S.currentPhase === "COMBAT";
    if (!changed && !force && inCombat) {
        const now = Game.Time();
        const elapsed = now - lastWatchSentAt;
        if (elapsed >= 0 && elapsed < COMBAT_WATCH_DEBOUNCE_SEC) {
            if (!deferredWatchPending) {
                deferredWatchPending = true;
                tSched(COMBAT_WATCH_DEBOUNCE_SEC - elapsed, () => {
                    deferredWatchPending = false;
                    if (!dirtyList) return;
                    const cur = Players.GetLocalPlayerPortraitUnit();
                    syncEffectPortrait(cur, cur > 0 && Entities.IsValidEntity(cur) && Entities.IsAlive(cur));
                });
            }
            return;
        }
    }
    if (changed) display(undefined);
    watched = next;
    phase = S.currentPhase;
    round = nextRound;
    dirtyList = false;
    lastWatchSentAt = Game.Time();
    // Two changes before the server flush can end on the same portrait.
    // In that case the server legitimately suppresses an identical shard.
    if (changed && watched > 0) onSelectedEffects(readTable("ot_state", "selected_effects"));
    GameEvents.SendCustomGameEventToServer("ot_watch_effects", { entindex: watched });
}

export function syncEffectPhase(force = false): void {
    if (!force && phase === S.currentPhase && round === (S.lastState?.round ?? -1)) return;
    const portrait = Players.GetLocalPlayerPortraitUnit();
    syncEffectPortrait(portrait, portrait > 0 && Entities.IsValidEntity(portrait) && Entities.IsAlive(portrait), force);
}
