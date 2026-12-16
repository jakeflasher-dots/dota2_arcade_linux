import { cleanFloat32, isRawIntNetTableKey, readNumbersInPlace } from "./number_wire";
export { cleanEngineFloat32, cleanFloat32, parseStatNumber } from "./number_wire";
// Shared Panorama UI Primitives, Reload-Safe Lifecycle, Dirty-Guarded Setters, Tooltips & Hotkeys (`src/panorama/shared/ui_helpers.ts`)

export const TP_WIRE_SLOT = 15;

let cachedDotaHudRoot: Panel | null = null;

export function findDotaHudRoot(startPanel?: Panel | null): Panel | null {
    if (cachedDotaHudRoot && cachedDotaHudRoot.IsValid()) return cachedDotaHudRoot;
    let cur: Panel | null = startPanel ?? $.GetContextPanel();
    while (cur && cur.GetParent()) {
        cur = cur.GetParent();
        if (cur && cur.id === "Hud") {
            cachedDotaHudRoot = cur;
            return cur;
        }
    }
    return cur;
}

export function fmtTierZh(tier: number | undefined): string {
    const t = Math.max(1, Math.min(6, Math.floor(Number(tier) || 1)));
    return `${t}阶`;
}

// ---- Reload-Safe Boot Generation, Timers & Listener Auto-Disposal ----

interface HudLifecycleSlot {
    gen: number;
    netIds: NetTableListenerID[];
    evIds: GameEventListenerID[];
}

function getLifecycleSlot(hudId: string): HudLifecycleSlot {
    const cfg = GameUI.CustomUIConfig() as OtCustomUIConfig & { __otHudSlots?: Record<string, HudLifecycleSlot> };
    return ((cfg.__otHudSlots ??= {})[hudId] ??= { gen: 0, netIds: [], evIds: [] });
}

export function initHudBootGen(hudId: string): number {
    const slot = getLifecycleSlot(hudId);
    for (let i = 0; i < slot.netIds.length; i++) CustomNetTables.UnsubscribeNetTableListener(slot.netIds[i]);
    for (let i = 0; i < slot.evIds.length; i++) GameEvents.Unsubscribe(slot.evIds[i]);
    slot.netIds.length = 0;
    slot.evIds.length = 0;
    slot.gen += 1;
    return slot.gen;
}

export function sched(hudId: string, gen: number, delaySec: number, fn: () => void): ScheduleID {
    return $.Schedule(Math.max(0, delaySec), () => {
        if (getLifecycleSlot(hudId).gen === gen) fn();
    });
}

export function subNetTable<TName extends keyof CustomNetTableDeclarations>(
    hudId: string,
    gen: number,
    tableName: TName,
    cb: <K extends keyof CustomNetTableDeclarations[TName]>(
        tableName: TName,
        key: K,
        value: NetworkedData<CustomNetTableDeclarations[TName][K]>,
    ) => void,
    keys?: readonly string[] | ((key: string) => boolean),
    preFilter?: (key: string, rawValue: any) => boolean,
): NetTableListenerID {
    const slot = getLifecycleSlot(hudId);
    const accept = typeof keys === "function"
        ? keys
        : Array.isArray(keys)
            ? (keys.length === 1
                ? (k: string) => k === keys[0]
                : (k: string) => keys.indexOf(k) >= 0)
            : undefined;
    const id = CustomNetTables.SubscribeNetTableListener(tableName, (t, k, v) => {
        if (slot.gen !== gen) return;
        const ks = k as string;
        if (accept && !accept(ks)) return;
        if (preFilter && !preFilter(ks, v)) return;
        const decoded = !v || isRawIntNetTableKey(t as string, ks) ? v : readNumbersInPlace(v);
        cb(t, k as any, decoded as any);
    });
    slot.netIds.push(id);
    return id;
}

export function unsubNetTable(hudId: string, id: NetTableListenerID): void {
    CustomNetTables.UnsubscribeNetTableListener(id);
    const slot = getLifecycleSlot(hudId);
    const idx = slot.netIds.indexOf(id);
    if (idx >= 0) slot.netIds.splice(idx, 1);
}

export function subGameEvent<TName extends keyof CustomGameEventDeclarations>(
    hudId: string,
    gen: number,
    eventName: TName,
    cb: (event: NetworkedData<CustomGameEventDeclarations[TName]>) => void,
): GameEventListenerID;
export function subGameEvent(
    hudId: string,
    gen: number,
    eventName: string,
    cb: (event: Record<string, any>) => void,
): GameEventListenerID;
export function subGameEvent(hudId: string, gen: number, eventName: string, cb: (event: any) => void): GameEventListenerID {
    const slot = getLifecycleSlot(hudId);
    const id = GameEvents.Subscribe(eventName as any, (ev: any) => {
        if (slot.gen === gen) cb(ev);
    });
    slot.evIds.push(id);
    return id;
}

export function unsubGameEvent(hudId: string, id: GameEventListenerID): void {
    GameEvents.Unsubscribe(id);
    const slot = getLifecycleSlot(hudId);
    const idx = slot.evIds.indexOf(id);
    if (idx >= 0) slot.evIds.splice(idx, 1);
}

export function unitHasBuff(ent: EntityIndex, buffName: string): boolean {
    if (ent <= 0 || !Entities.IsValidEntity(ent)) return false;
    const count = Entities.GetNumBuffs(ent);
    for (let i = 0; i < count; i++) {
        if (Buffs.GetName(ent, Entities.GetBuff(ent, i)) === buffName) return true;
    }
    return false;
}

// ---- Dirty-Guarded DOM & Class Primitives ----

export function el<T extends Panel = Panel>(id: string): T | null {
    return ($("#" + id) as T | null) ?? null;
}

export function lbl(id: string): LabelPanel | null {
    return el<LabelPanel>(id);
}

function sanitizeUiGlyphs(raw: string): string {
    if (!raw || (raw.indexOf("\u2726") < 0 && raw.indexOf("\u21bb") < 0)) return raw;
    return raw.replace(/\u2726/g, "·").replace(/\s*\u21bb/g, "");
}

export function setText(p: LabelPanel | null, s: string): void {
    if (!p) return;
    const clean = sanitizeUiGlyphs(s);
    if (p.text !== clean) p.text = clean;
}

export function escHtml(raw: string): string {
    return (raw || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

type CachedClassPanel = Panel & {
    __otHidden?: boolean;
    __otCls?: Record<string, boolean | undefined>;
};

export function show(p: Panel | null, on: boolean): void {
    if (!p) return;
    const hide = !on;
    const cp = p as CachedClassPanel;
    if (cp.__otHidden === hide) return;
    cp.__otHidden = hide;
    p.SetHasClass("Hidden", hide);
}

export function cls(p: Panel | null, c: string, on: boolean): void {
    if (!p) return;
    const val = !!on;
    if (c === "Hidden") {
        const cp = p as CachedClassPanel;
        if (cp.__otHidden === val) return;
        cp.__otHidden = val;
        p.SetHasClass("Hidden", val);
        return;
    }
    const cp = p as CachedClassPanel;
    const map = (cp.__otCls ??= {});
    if (map[c] === val) return;
    map[c] = val;
    p.SetHasClass(c, val);
}

/** Toggles mutually exclusive enum CSS classes with at most 2 C++ FFI calls (0 when unchanged). */
function setEnumClass(panel: Panel | null, prev: string, next: string): string {
    if (!panel) return next;
    const cp = panel as CachedClassPanel;
    const map = (cp.__otCls ??= {});
    if (prev === next) {
        if (next && map[next] !== true) {
            map[next] = true;
            panel.SetHasClass(next, true);
        }
        return next;
    }
    if (prev && map[prev] !== false) {
        map[prev] = false;
        panel.SetHasClass(prev, false);
    }
    if (next && map[next] !== true) {
        map[next] = true;
        panel.SetHasClass(next, true);
    }
    return next;
}

export function setPanelEnum(panel: Panel | null, groupKey: string, next: string): void {
    if (!panel) return;
    const rec = panel as unknown as Record<string, string | undefined>;
    rec[groupKey] = setEnumClass(panel, rec[groupKey] || "", next);
}

export function setHero(p: HeroImage | null, name: string): void {
    const clean = name && name.indexOf("npc_dota_hero_") === 0 && name.length > 14 ? name : "";
    if (!p) return;
    if (!clean) {
        show(p, false);
        return;
    }
    if (p.heroname !== clean) p.heroname = clean;
    show(p, true);
}

export function setHeroMovie(p: HeroMovie | null, name: string): void {
    const clean = name && name.indexOf("npc_dota_hero_") === 0 && name.length > 14 ? name : "";
    if (!p) return;
    if (!clean) {
        if (p.heroname !== "") p.heroname = "";
        show(p, false);
        return;
    }
    show(p, true);
    if (p.heroname !== clean) p.heroname = clean;
}

export function setAbil(p: AbilityImage | null, name: string): void {
    if (p && p.abilityname !== name) p.abilityname = name;
}

type TrackedItemImage = ItemImage & { __otLastToggle?: number };

export function setItem(
    p: ItemImage | null,
    name: string,
    contextEntityIndex?: ItemEntityIndex | number,
    toggleState?: number,
): void {
    if (!p) return;
    const clean = name || "";
    const tp = p as TrackedItemImage;
    if (clean === "") {
        tp.__otLastToggle = undefined;
        if ((p.contextEntityIndex as number) !== -1) {
            p.contextEntityIndex = -1 as ItemEntityIndex;
        }
        if (p.itemname !== "") {
            p.itemname = "";
        }
        return;
    }
    const liveEnt = (
        typeof contextEntityIndex === "number" &&
        contextEntityIndex > 0 &&
        Entities.IsValidEntity(contextEntityIndex as EntityIndex)
            ? contextEntityIndex
            : -1
    ) as ItemEntityIndex;
    const togChanged =
        toggleState !== undefined && tp.__otLastToggle !== undefined && tp.__otLastToggle !== toggleState;
    tp.__otLastToggle = toggleState;
    const itemChanged = p.itemname !== clean;
    if (itemChanged) {
        p.itemname = clean;
    } else if (togChanged && liveEnt <= 0) {
        p.itemname = "";
        p.itemname = clean;
    }
    if (itemChanged || p.contextEntityIndex !== liveEnt) {
        p.contextEntityIndex = liveEnt;
    } else if (togChanged && liveEnt > 0) {
        p.contextEntityIndex = -1 as ItemEntityIndex;
        p.contextEntityIndex = liveEnt;
    }
}

export const setItemImg = setItem;

export function isValidS2rUri(uri: string | undefined): boolean {
    return (
        !!uri &&
        uri.indexOf("s2r://panorama/images/") === 0 &&
        uri.endsWith(".vtex") &&
        uri.indexOf("{") < 0 &&
        uri.indexOf("}") < 0 &&
        uri.indexOf("file://") < 0 &&
        uri.indexOf("..") < 0 &&
        uri.indexOf("\\") < 0
    );
}

function normalizeRuntimeImgUri(uri: string | undefined): string {
    if (!uri || uri.indexOf("..") >= 0 || uri.indexOf("\\") >= 0) return "";
    if (uri.indexOf("s2r://") === 0) return isValidS2rUri(uri) ? uri : "";
    const m = /^file:\/\/\{images\}\/([A-Za-z0-9_/-]+)\.(png|jpg|psd|tga)$/i.exec(uri);
    if (m) {
        const s2r = `s2r://panorama/images/${m[1]}_${m[2].toLowerCase()}.vtex`;
        return isValidS2rUri(s2r) ? s2r : "";
    }
    if (uri.indexOf("file://{images}/") === 0 && uri.endsWith(".vtex")) {
        const s2r = `s2r://panorama/images/${uri.slice("file://{images}/".length)}`;
        return isValidS2rUri(s2r) ? s2r : "";
    }
    return "";
}

export function isValidImgUri(uri: string | undefined): boolean {
    return normalizeRuntimeImgUri(uri) !== "";
}

type CachedImagePanel = ImagePanel & { __otImgUri?: string };

export function setImg(p: ImagePanel | null, uri: string): void {
    if (!p) return;
    const clean = normalizeRuntimeImgUri(uri);
    const cp = p as CachedImagePanel;
    if (!clean) {
        if (cp.__otImgUri !== "") {
            cp.__otImgUri = "";
            p.SetImage("");
        }
        show(p, false);
        return;
    }
    show(p, true);
    if (cp.__otImgUri !== clean) {
        cp.__otImgUri = clean;
        p.SetImage(clean);
    }
}

export function setAbilWithFallback(
    abilImg: AbilityImage | null,
    fbImg: ImagePanel | null,
    abName: string,
    fallbackMap?: Record<string, string>,
    customUri?: string,
): void {
    const clean = (abName || "").trim();
    const uri = (customUri && isValidImgUri(customUri) ? customUri : "") || (clean && fallbackMap?.[clean]) || "";
    if (!clean && !uri) {
        setAbil(abilImg, "");
        show(abilImg, false);
        setImg(fbImg, "");
        return;
    }
    if (uri && fbImg) {
        setAbil(abilImg, "");
        show(abilImg, false);
        setImg(fbImg, uri);
    } else {
        setImg(fbImg, "");
        setAbil(abilImg, clean);
        show(abilImg, !!clean);
    }
}

export function setHeroOrAbilArt(heroImg: HeroImage | null, abilImg: AbilityImage | null, heroName: string, iconName: string): void {
    if (heroName && heroName.indexOf("npc_dota_hero_") === 0 && heroName.length > 14) {
        setHero(heroImg, heroName);
        setAbil(abilImg, "");
        show(abilImg, false);
    } else if (iconName) {
        show(heroImg, false);
        setAbil(abilImg, iconName);
        show(abilImg, true);
    } else {
        show(heroImg, false);
        setAbil(abilImg, "");
        show(abilImg, false);
    }
}

export function setScaleX(p: Panel | null, ratio01: number): void {
    if (!p) return;
    const val = `scaleX(${Math.max(0, Math.min(1, ratio01 || 0)).toFixed(3)})`;
    if (p.style.transform !== val) p.style.transform = val;
}

export function setStyleProp(
    p: Panel | null,
    prop: "transform" | "position" | "width" | "height" | "opacity",
    val: string,
): void {
    if (p && p.style[prop] !== val) p.style[prop] = val;
}

/** Deterministic numeric-first `Object.values` so NetTable `"0".."11"` / `"1".."10"` keys never jumble. */
export function vals<T>(rec: Record<string, T> | null | undefined): T[] {
    if (!rec) return [];
    const keys = Object.keys(rec);
    if (keys.length > 1) {
        keys.sort((a, b) => {
            const na = Number(a);
            const nb = Number(b);
            const aNum = a !== "" && !isNaN(na);
            const bNum = b !== "" && !isNaN(nb);
            if (aNum && bNum) return na - nb;
            if (aNum !== bNum) return aNum ? -1 : 1;
            return a < b ? -1 : a > b ? 1 : 0;
        });
    }
    const out: T[] = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) out[i] = rec[keys[i]];
    return out;
}

export function formatUidTitle(uid: string | undefined, title: string | undefined, fallback = ""): string {
    const u = (uid || "").trim();
    const raw = (title || fallback || "").trim();
    const clean = raw.replace(/^[A-Z]{2,3}(?:_[A-Z]+){0,2}\d{0,3}(?:\s+|[·\u2022]\s*)/, "").trim();
    if (!u) return raw;
    return clean ? `${u} ${clean}` : u;
}

function roundDecimals(n: number, maxDec: number): number {
    const clean = cleanFloat32(n);
    const pow = maxDec <= 0 ? 1 : maxDec === 1 ? 10 : maxDec === 2 ? 100 : Math.pow(10, maxDec);
    const scaled = clean * pow;
    const rounded = scaled >= 0 ? Math.floor(scaled + 0.5 + 1e-9) : -Math.floor(-scaled + 0.5 + 1e-9);
    const out = Number((rounded / pow).toFixed(Math.max(0, maxDec)));
    return out === 0 ? 0 : out;
}

export function fmtInt(n: number): string {
    if (!Number.isFinite(n)) return "—";
    const r = n >= 0 ? Math.floor(n + 0.5 + 1e-9) : -Math.floor(-n + 0.5 + 1e-9);
    return String(r === 0 ? 0 : r);
}

export function fmtDmgInt(n: number): string {
    if (!Number.isFinite(n)) return "—";
    if (n > 0 && n < 0.5) return "<1";
    return fmtInt(n);
}

export function fmtSharePct(pct: number): string {
    if (!Number.isFinite(pct)) return "—";
    if (pct > 0 && pct < 0.5) return "<1%";
    return `${fmtInt(pct)}%`;
}

export function fmtSecInt(sec: number): string {
    return fmtInt(sec);
}

export function fmtDec1(n: number): string {
    if (!Number.isFinite(n)) return "—";
    return String(roundDecimals(n, 1));
}

export function fmtDec2(n: number): string {
    if (!Number.isFinite(n)) return "—";
    return String(roundDecimals(n, 2));
}

export function fmtNum(n: number, maxDec = 1): string {
    if (!Number.isFinite(n)) return "—";
    if (maxDec <= 0) return fmtInt(n);
    return String(roundDecimals(n, maxDec));
}

// Prevent a double click on one reward from accepting the next screen's action.
export const MODAL_CLICK_GUARD_MS = 350;

export function canOpenWarRoomInPhase(phase: string): boolean {
    return phase !== "HERO_PICK" && phase !== "ABILITY_REWARD" && phase !== "DEFEAT" && phase !== "VICTORY";
}

export function getPanelUiScale(primary: Panel | null, secondary?: Panel | null): number {
    const s = primary?.actualuiscale_y || secondary?.actualuiscale_y || 1;
    return s > 0.01 ? s : 1;
}

export function isPointInsideVisiblePanel(p: Panel | null, rawX: number, rawY: number): boolean {
    if (!p || !p.IsValid() || !p.visible || p.BHasClass("Hidden") || p.BHasClass("Closed")) return false;
    const w = p.actuallayoutwidth || 0;
    const h = p.actuallayoutheight || 0;
    if (w <= 1 || h <= 1) return false;
    const pos = p.GetPositionWithinWindow();
    if (!pos || pos.x < -10000 || pos.y < -10000) return false;
    return rawX >= pos.x && rawX <= pos.x + w && rawY >= pos.y && rawY <= pos.y + h;
}

// ---- Reactive Hover Registry (Re-evaluates Open Tooltips on Reroll / Swap / Armory Update) ----

let activeHoverPanel: Panel | null = null;
let activeHoverShow: (() => void) | null = null;
let activeHoverHide: (() => void) | null = null;

export function bindReactiveHover(panel: Panel | null, onShow: () => void, onHide: () => void): void {
    if (!panel) return;
    panel.SetPanelEvent("onmouseover", () => {
        // A new panel can receive mouseover before the old one gets mouseout.
        // Close only the old presentation, before opening its replacement.
        if (activeHoverPanel && activeHoverPanel !== panel) activeHoverHide?.();
        activeHoverPanel = panel;
        activeHoverShow = onShow;
        activeHoverHide = onHide;
        onShow();
    });
    panel.SetPanelEvent("onmouseout", () => {
        if (activeHoverPanel !== panel) return;
        activeHoverPanel = null;
        activeHoverShow = null;
        activeHoverHide = null;
        onHide();
    });
}

function isPanelEffectivelyVisible(panel: Panel | null): boolean {
    if (!panel || !panel.IsValid()) return false;
    if ((panel.actuallayoutwidth || 0) <= 0 || (panel.actuallayoutheight || 0) <= 0) return false;
    let cur: Panel | null = panel;
    while (cur && cur.IsValid()) {
        if (!cur.visible || cur.BHasClass("Hidden") || cur.BHasClass("Closed")) {
            return false;
        }
        cur = cur.GetParent();
    }
    return true;
}

export function dismissAllTavernTooltips(rootPanel?: Panel | null): void {
    const prevPanel = activeHoverPanel;
    const prevHide = activeHoverHide;
    activeHoverPanel = null;
    activeHoverShow = null;
    activeHoverHide = null;
    if (prevHide) {
        prevHide();
    }
    const target =
        rootPanel && rootPanel.IsValid()
            ? rootPanel
            : prevPanel && prevPanel.IsValid()
              ? prevPanel
              : $.GetContextPanel();
    if (target && target.IsValid()) {
        $.DispatchEvent("DOTAHideAbilityTooltip", target);
        $.DispatchEvent("UIHideCustomLayoutTooltip", target, RICH_TITLE_TOOLTIP_ID);
        $.DispatchEvent("UIHideCustomLayoutTooltip", target, STAT_LEGEND_TOOLTIP_ID);
    } else {
        $.DispatchEvent("DOTAHideAbilityTooltip");
        $.DispatchEvent("UIHideCustomLayoutTooltip", RICH_TITLE_TOOLTIP_ID);
        $.DispatchEvent("UIHideCustomLayoutTooltip", STAT_LEGEND_TOOLTIP_ID);
    }
}

export function refreshActiveHover(): void {
    if (!activeHoverPanel || !activeHoverShow) return;
    if (!isPanelEffectivelyVisible(activeHoverPanel)) {
        const prevHide = activeHoverHide;
        activeHoverPanel = null;
        activeHoverShow = null;
        activeHoverHide = null;
        prevHide?.();
        return;
    }
    activeHoverShow();
}

const RICH_TITLE_TOOLTIP_ID = "OtRichTitleTooltip";
const RICH_TITLE_TOOLTIP_XML = "file://{resources}/layout/custom_game/tooltip_ot_title_text.xml";

export function showTitleTextTooltip(panel: Panel | null | undefined, title: string, body: string): void {
    if (!panel || !panel.IsValid()) return;
    if (!title && !body) {
        hideTitleTextTooltip(panel);
        return;
    }
    const cfg = GameUI.CustomUIConfig() as Record<string, any>;
    cfg.__otTitleTip = { t: title || "", b: body || "" };
    $.DispatchEvent("UIShowCustomLayoutTooltip", panel, RICH_TITLE_TOOLTIP_ID, RICH_TITLE_TOOLTIP_XML);
    cfg.__otSyncRichTitleTooltip?.();
}

export function hideTitleTextTooltip(panel?: Panel | null): void {
    if (panel && panel.IsValid()) $.DispatchEvent("UIHideCustomLayoutTooltip", panel, RICH_TITLE_TOOLTIP_ID);
    else $.DispatchEvent("UIHideCustomLayoutTooltip", RICH_TITLE_TOOLTIP_ID);
}

export function bindTooltipTitle(p: Panel | null, get: () => [string, string] | null): void {
    bindReactiveHover(
        p,
        () => {
            if (!p) return;
            const t = get();
            if (t && (t[0] || t[1])) showTitleTextTooltip(p, t[0], t[1]);
            else hideTitleTextTooltip(p);
        },
        () => {
            if (p) hideTitleTextTooltip(p);
        },
    );
}

export function bindTooltipItem(p: ItemImage | null): void {
    bindReactiveHover(
        p,
        () => {
            const name = p && ((p as ItemImage & { __otRelic?: string }).__otRelic || p.itemname);
            if (p && name) $.DispatchEvent("DOTAShowAbilityTooltip", p, name);
            else if (p) $.DispatchEvent("DOTAHideAbilityTooltip", p);
        },
        () => {
            if (p) $.DispatchEvent("DOTAHideAbilityTooltip", p);
        },
    );
}

export function showEntityOrAbilityTooltip(panel: Panel | null, abilityName: string, entIdx: number): void {
    if (!panel || !abilityName) return;
    if (entIdx > 0 && Entities.IsValidEntity(entIdx as EntityIndex)) {
        $.DispatchEvent("DOTAShowAbilityTooltipForEntityIndex", panel, abilityName, entIdx as EntityIndex);
    } else {
        $.DispatchEvent("DOTAShowAbilityTooltip", panel, abilityName);
    }
}

export function hideAbilityAndTitleTooltips(panel: Panel | null): void {
    if (!panel) return;
    $.DispatchEvent("DOTAHideAbilityTooltip", panel);
    hideTitleTextTooltip(panel);
}

// ---- Verified Built-In Dota 2 Stat Icon System & Static Legend Tooltip ----

export type OtStatIconKey =
    | "str" | "agi" | "int" | "all" | "damage" | "attack_speed" | "attack_range" | "spell_amp" | "item_potency"
    | "crit" | "cleave" | "armor_break" | "armor" | "magic_resist" | "status_resist" | "evasion"
    | "health" | "hp_regen" | "barrier" | "movespeed" | "mana" | "mana_regen" | "cooldown"
    | "cast_point" | "cast_range" | "aoe" | "buff_duration" | "debuff_duration"
    | "night_vision" | "slow" | "blind" | "heal_cut" | "vuln" | "stored" | "mirage" | "creep"
    | "gold" | "score" | "forge_token" | "xp" | "summon" | "melee" | "ranged"
    | "dmg_phys" | "dmg_mag" | "dmg_pure" | "legend_info" | "refresh";

interface OtStatIconSpec {
    uri: string;
    shortZh: string;
    fullZh: string;
    cssTintClass: string;
    valHex: string;
}

const si = (uri: string, shortZh: string, fullZh: string, cssTintClass: string, valHex: string): OtStatIconSpec => ({
    uri: uri.indexOf("file://") === 0 || uri.indexOf("s2r://") === 0 ? uri : `s2r://panorama/images/${uri}`,
    shortZh,
    fullZh,
    cssTintClass,
    valHex,
});

export const OT_STAT_ICONS: Record<OtStatIconKey, OtStatIconSpec> = {
    str: si("hud/facets/icons/strength_png.vtex", "力", "力量", "OtTintCarnelian", "#F2AFA3"),
    agi: si("hud/facets/icons/agility_png.vtex", "敏", "敏捷", "OtTintNephrite", "#8ED2A6"),
    int: si("hud/facets/icons/intelligence_png.vtex", "智", "智力", "OtTintSapphire", "#96C6EE"),
    all: si("hud/facets/icons/unique_png.vtex", "全", "全才 / 全属性", "OtTintAntiqueBrass", "#DEC28E"),
    damage: si("hud/facets/icons/damage_png.vtex", "攻击", "攻击力 / 全伤害", "OtTintCopper", "#ECB88A"),
    attack_speed: si("hud/facets/icons/speed_png.vtex", "攻速", "攻击速度", "OtTintAmberGold", "#E8C67A"),
    attack_range: si("events/crownfall/tokens/bow_png.vtex", "攻距", "攻击距离", "OtTintCeladon", "#AAD6B6"),
    spell_amp: si("hud/facets/icons/nuke_png.vtex", "技强", "技能增强", "OtTintSapphire", "#96C6EE"),
    item_potency: si("hud/facets/icons/execute_png.vtex", "器威", "物品威力", "OtTintAmberGold", "#ECCE86"),
    crit: si("hud/facets/icons/phantom_ass_dagger_png.vtex", "暴击", "暴击率 / 暴击伤害", "OtTintCarnelian", "#F2AFA3"),
    cleave: si("hud/facets/icons/ricochet_png.vtex", "分裂", "分裂 / 弹射", "OtTintCopper", "#ECB88A"),
    armor_break: si("hud/facets/icons/armor_broken_png.vtex", "破甲", "破甲 / 护甲腐蚀", "OtTintCarnelian", "#F2AFA3"),
    armor: si("hud/facets/icons/armor_png.vtex", "护甲", "护甲", "OtTintMoonSilver", "#D6DEE8"),
    magic_resist: si("hud/facets/icons/silencer_png.vtex", "魔抗", "魔法抗性", "OtTintSapphire", "#96C6EE"),
    status_resist: si("hud/facets/icons/broken_chain_png.vtex", "状抗", "状态抗性", "OtTintAmethyst", "#D2B6EC"),
    evasion: si("hud/facets/icons/spectre_png.vtex", "闪避", "闪避率", "OtTintSeafoamJade", "#A4D8D2"),
    health: si("hud/facets/icons/full_heart_png.vtex", "生命", "最大生命", "OtTintNephrite", "#8ED2A6"),
    hp_regen: si("hud/facets/icons/healing_png.vtex", "续航", "生命恢复 / 吸血", "OtTintNephrite", "#8ED2A6"),
    barrier: si("hud/facets/icons/barrier_png.vtex", "护盾", "护盾 / 减伤", "OtTintAegisIce", "#ACCFE4"),
    movespeed: si("hud/facets/icons/movement_png.vtex", "移速", "移动速度", "OtTintCeladon", "#AAD6B6"),
    mana: si("hud/facets/icons/mana_png.vtex", "法力", "最大法力 / 消耗", "OtTintLapis", "#9ECAEF"),
    mana_regen: si("hud/facets/icons/rune_png.vtex", "法力恢复", "法力恢复", "OtTintLapis", "#9ECAEF"),
    cooldown: si("hud/facets/icons/cooldown_png.vtex", "冷却", "冷却缩减", "OtTintAegisIce", "#ACCFE4"),
    cast_point: si("custom_game/atelier_3a/cast_point_png.vtex", "前摇", "施法前摇", "OtTintAmberGold", "#E8C67A"),
    cast_range: si("hud/facets/icons/range_png.vtex", "施距", "施法距离", "OtTintCeladon", "#AAD6B6"),
    aoe: si("hud/facets/icons/area_of_effect_png.vtex", "范围", "作用范围", "OtTintSapphire", "#96C6EE"),
    buff_duration: si("hud/facets/icons/empower_png.vtex", "增益", "增益时长", "OtTintCeladon", "#AAD6B6"),
    debuff_duration: si("hud/facets/icons/debuff_png.vtex", "减益", "减益时长", "OtTintAmethyst", "#D2B6EC"),
    night_vision: si("hud/facets/icons/moon_png.vtex", "夜视", "夜间视野", "OtTintSapphire", "#96C6EE"),
    slow: si("hud/facets/icons/slow_png.vtex", "减速", "移动减速", "OtTintAegisIce", "#FF978A"),
    blind: si("hud/facets/icons/no_vision_png.vtex", "落空", "致盲 / 攻击落空", "OtTintAmethyst", "#FF978A"),
    heal_cut: si("hud/facets/icons/healing_png.vtex", "减疗", "治疗削减", "OtTintCarnelian", "#FF978A"),
    vuln: si("hud/facets/icons/skull_png.vtex", "易伤", "易伤 / 威压", "OtTintCarnelian", "#FF978A"),
    stored: si("hud/facets/icons/chrono_cube_png.vtex", "暂存", "暂存伤害 / 待结血债", "OtTintAmethyst", "#FFCF7D"),
    mirage: si("hud/facets/icons/illusion_png.vtex", "镜像", "镜像分身", "OtTintSapphire", "#96C6EE"),
    creep: si("hud/facets/icons/creep_png.vtex", "敌兵", "敌方兵种修正", "OtTintAntiqueBrass", "#DEC28E"),
    gold: si("hud/reborn/gold_small_psd.vtex", "金币", "金币", "OtTintNativeGold", "#ECCE86"),
    score: si("hud/facets/icons/chrono_cube_png.vtex", "积分", "积分", "OtTintSeafoamJade", "#A4D8D2"),
    forge_token: si("hud/facets/icons/dawnbreaker_hammer_png.vtex", "锻体令", "锻体令", "OtTintCopper", "#E8C67A"),
    xp: si("hud/facets/icons/xp_png.vtex", "经验", "主帅经验", "OtTintBurnishedGold", "#ECCE86"),
    summon: si("hud/facets/icons/summons_png.vtex", "召唤", "召唤物", "OtTintAntiqueBrass", "#DEC28E"),
    melee: si("hud/facets/icons/fist_png.vtex", "近战", "近战单位", "OtTintAntiqueBrass", "#DEC28E"),
    ranged: si("hud/facets/icons/multi_arrow_png.vtex", "远程", "远程单位", "OtTintCeladon", "#AAD6B6"),
    dmg_phys: si("status_icons/damagetype_physical_png.vtex", "物", "物理伤害", "OtTintDmgPhys", "#F2AFA3"),
    dmg_mag: si("status_icons/damagetype_magical_png.vtex", "魔", "魔法伤害", "OtTintDmgMag", "#96C6EE"),
    dmg_pure: si("status_icons/damagetype_pure_png.vtex", "纯", "纯粹伤害", "OtTintDmgPure", "#ECCE86"),
    legend_info: si("status_icons/information_psd.vtex", "图例", "属性与状态图例", "OtTintAntiqueBrass", "#DEC28E"),
    refresh: si("custom_game/atelier_3a/refresh_png.vtex", "刷新", "刷新", "OtTintAntiqueBrass", "#DEC28E"),
};

function statIconHtml(key: OtStatIconKey, extraCls = ""): string {
    const spec = OT_STAT_ICONS[key];
    const clsName = extraCls
        ? `OtInlineStat ${spec.cssTintClass} ${extraCls}`
        : `OtInlineStat ${spec.cssTintClass}`;
    return `<img class="${clsName}" scaling="stretch-to-fit-preserve-aspect" src="${spec.uri}"/>`;
}

export function statBadgeHtml(
    key: OtStatIconKey,
    valueStr: string,
    colorOverride?: string,
    labelOverride?: string,
): string {
    const spec = OT_STAT_ICONS[key];
    const lbl = escHtml(labelOverride !== undefined ? labelOverride : spec.shortZh);
    const nonBreakingVal = escHtml(valueStr).replace(/ /g, "&nbsp;");
    return `${statIconHtml(key)}<font color="${colorOverride || spec.valHex}">${lbl}<b>${nonBreakingVal}</b></font>`;
}

/**
 * Sets HTML on a native Dota tooltip `LabelPanel` (`#DOTAAbilityTooltip` / `#DOTAAghsStatusTooltip`).
 * Native `DotaHud` tooltips do not load custom CSS, and `CLabel::ParseHTML` bakes raw `.vtex` inline
 * glyph boxes before JS runs — so native tooltip HTML must remain pure text (`0` `<img>` tags).
 */
export function setNativeTooltipLabelHtml(lbl: LabelPanel | null | undefined, html: string): void {
    if (!lbl || !lbl.IsValid()) return;
    const safeHtml = html.indexOf("<img") >= 0 ? html.replace(/<img\b[^>]*\/?>/gi, "") : html;
    lbl.html = true;
    if (lbl.text !== safeHtml) {
        lbl.text = safeHtml;
    }
}

const STAT_LEGEND_TOOLTIP_ID = "OtStatLegendTooltip";
const STAT_LEGEND_TOOLTIP_XML = "file://{resources}/layout/custom_game/tooltip_stat_legend.xml";

function showStatLegendTooltip(panel: Panel | null | undefined): void {
    if (panel && panel.IsValid()) $.DispatchEvent("UIShowCustomLayoutTooltip", panel, STAT_LEGEND_TOOLTIP_ID, STAT_LEGEND_TOOLTIP_XML);
}

function hideStatLegendTooltip(panel?: Panel | null): void {
    if (panel && panel.IsValid()) $.DispatchEvent("UIHideCustomLayoutTooltip", panel, STAT_LEGEND_TOOLTIP_ID);
    else $.DispatchEvent("UIHideCustomLayoutTooltip", STAT_LEGEND_TOOLTIP_ID);
}

export function bindStatLegendTooltip(panel: Panel | null | undefined): void {
    if (!panel) return;
    bindReactiveHover(
        panel,
        () => showStatLegendTooltip(panel),
        () => hideStatLegendTooltip(panel),
    );
}

type OtFunctionHotkey = "F7" | "F8" | "F9";

export function bindSharedFunctionKey(
    sharedCfg: Record<string, any>,
    key: OtFunctionHotkey,
    fn: () => void,
    allowPred?: () => boolean,
): void {
    const handlers: Record<string, () => void> = (sharedCfg.__otHotkeyHandlers ??= {});
    const bound: Record<string, boolean> = (sharedCfg.__otHotkeyBound ??= {});
    handlers[key] = () => {
        if (!allowPred || allowPred()) fn();
    };
    if (bound[key]) return;
    bound[key] = true;
    const cmd = `OtKey_${key}`;
    Game.CreateCustomKeyBind(key, `+${cmd}`);
    Game.AddCommand(`+${cmd}`, () => handlers[key]?.(), "", 0);
    Game.AddCommand(`-${cmd}`, () => {}, "", 0);
}
