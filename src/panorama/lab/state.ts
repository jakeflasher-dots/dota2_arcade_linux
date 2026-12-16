// NetTable state store with strict (epoch, rev) monotonicity and reload-safe subscriptions (`src/panorama/lab/state.ts`)

export type SlNetKey = "settings" | "duel" | "p0" | "enemy" | "summary";
export type SlDirtyKey = SlNetKey | "ui";
export type SlTabId = "match" | "defense" | "diag" | "report";

interface VersionStamp {
    epoch: number;
    rev: number;
}

interface SlHudLifecycleSlot {
    gen: number;
    netListenerId: NetTableListenerID | null;
    eventListenerIds?: GameEventListenerID[];
    initialCameraFramed: boolean;
    lastSelectedCommanderEnt: number;
}

export interface SlHudState {
    settings: SlSettingsState | null;
    duel: SlDuelState | null;
    p0: SlFighterState | null;
    enemy: SlFighterState | null;
    summary: SlSummaryState | null;
    versions: Record<SlNetKey, VersionStamp>;
    nextRequestId: number;
    drawerOpen: boolean;
    activeTab: SlTabId;
}

const ALL_NET_KEYS: readonly SlNetKey[] = ["settings", "duel", "p0", "enemy", "summary"];

export const state: SlHudState = {
    settings: null,
    duel: null,
    p0: null,
    enemy: null,
    summary: null,
    versions: {
        settings: { epoch: -1, rev: -1 },
        duel: { epoch: -1, rev: -1 },
        p0: { epoch: -1, rev: -1 },
        enemy: { epoch: -1, rev: -1 },
        summary: { epoch: -1, rev: -1 },
    },
    nextRequestId: 1,
    drawerOpen: false,
    activeTab: "match",
};

let bootGen = 0;
let onChangeCallback: ((dirty: ReadonlySet<SlDirtyKey>) => void) | null = null;
let latestEpoch = -1;
const pending = new Set<SlDirtyKey>();
let scheduled = false;

function getLifecycleSlot(): SlHudLifecycleSlot {
    const cfg = GameUI.CustomUIConfig() as Record<string, unknown>;
    let slot = cfg.__slHudLifecycle as SlHudLifecycleSlot | undefined;
    if (!slot) {
        slot = {
            gen: 0,
            netListenerId: null,
            eventListenerIds: [],
            initialCameraFramed: false,
            lastSelectedCommanderEnt: -1,
        };
        cfg.__slHudLifecycle = slot;
    }
    if (!slot.eventListenerIds) {
        slot.eventListenerIds = [];
    }
    return slot;
}

export function trackEventListener(id: GameEventListenerID): void {
    const slot = getLifecycleSlot();
    slot.eventListenerIds!.push(id);
}

export function isInitialCameraFramed(): boolean {
    return getLifecycleSlot().initialCameraFramed;
}

export function markInitialCameraFramed(): void {
    getLifecycleSlot().initialCameraFramed = true;
}

export function getLastSelectedCommanderEnt(): number {
    return getLifecycleSlot().lastSelectedCommanderEnt;
}

export function setLastSelectedCommanderEnt(entIndex: number): void {
    getLifecycleSlot().lastSelectedCommanderEnt = entIndex;
}

export function isBootGenCurrent(): boolean {
    return getLifecycleSlot().gen === bootGen;
}

export function scheduleGuarded(delaySec: number, fn: () => void): void {
    const capturedGen = bootGen;
    $.Schedule(Math.max(0, delaySec), () => {
        if (getLifecycleSlot().gen === capturedGen) {
            fn();
        }
    });
}

function shouldAcceptVersion(prev: VersionStamp, nextEpoch: number, nextRev: number): boolean {
    if (prev.epoch < 0) return true;
    if (nextEpoch > prev.epoch) return true;
    if (nextEpoch < prev.epoch) return false;
    return nextRev > prev.rev;
}

function acceptShard(key: SlNetKey, raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || !ALL_NET_KEYS.includes(key)) return false;
    const rec = raw as { epoch?: unknown; rev?: unknown };
    const nextEpoch = Number(rec.epoch);
    const nextRev = Number(rec.rev);
    if (!Number.isFinite(nextEpoch) || !Number.isFinite(nextRev) || nextEpoch < latestEpoch) return false;

    const stamp = state.versions[key];
    if (!shouldAcceptVersion(stamp, nextEpoch, nextRev)) {
        return false;
    }

    stamp.epoch = nextEpoch;
    stamp.rev = nextRev;
    if (nextEpoch > latestEpoch) {
        latestEpoch = nextEpoch;
        // A replay can publish fighters and duel state in either order. Never act on stale controls.
        state.settings = null;
        state.duel = null;
        state.p0 = null;
        state.enemy = null;
        state.summary = null;
    }

    if (key === "settings") {
        const s = raw as SlSettingsState;
        state.settings = s;
        const lastAcc = Number(s.lastAcceptedRequestId);
        if (Number.isFinite(lastAcc) && lastAcc >= state.nextRequestId) {
            state.nextRequestId = Math.floor(lastAcc) + 1;
        }
    } else if (key === "duel") {
        const duel = raw as SlDuelState;
        state.duel = duel;
    } else if (key === "p0") {
        state.p0 = raw as SlFighterState;
    } else if (key === "enemy") {
        state.enemy = raw as SlFighterState;
    } else if (key === "summary") {
        state.summary = raw as SlSummaryState;
    }

    return true;
}

function notify(keys: readonly SlDirtyKey[]): void {
    for (const key of keys) pending.add(key);
    if (scheduled || pending.size === 0) return;
    scheduled = true;
    // One static pass for a burst of related NetTable updates, no idle timer.
    scheduleGuarded(0, () => {
        scheduled = false;
        if (onChangeCallback && state.settings && state.duel) {
            onChangeCallback(pending);
            pending.clear();
        }
    });
}

export function initState(onChanged: (dirty: ReadonlySet<SlDirtyKey>) => void): void {
    onChangeCallback = onChanged;

    const slot = getLifecycleSlot();
    if (slot.netListenerId !== null) {
        CustomNetTables.UnsubscribeNetTableListener(slot.netListenerId);
        slot.netListenerId = null;
    }
    for (const evId of slot.eventListenerIds!) {
        GameEvents.Unsubscribe(evId);
    }
    slot.eventListenerIds!.length = 0;
    slot.gen += 1;
    bootGen = slot.gen;

    const capturedGen = bootGen;
    slot.netListenerId = CustomNetTables.SubscribeNetTableListener("sl_state", (_table, key, value) => {
        if (getLifecycleSlot().gen !== capturedGen) return;
        const k = key as SlNetKey;
        if (acceptShard(k, value)) {
            notify([k]);
        }
    });

    const initialDirty: SlDirtyKey[] = ["ui"];
    for (const key of ALL_NET_KEYS) {
        const val = CustomNetTables.GetTableValue("sl_state", key);
        if (val && acceptShard(key, val)) {
            initialDirty.push(key);
        }
    }
    notify(initialDirty);
}

export function allocateRequestId(): number {
    const id = state.nextRequestId;
    state.nextRequestId = id + 1;
    return id;
}

export function getCurrentEpoch(): number {
    return Math.max(0, latestEpoch);
}

export function getSelectedSide(): SlSide {
    return state.settings?.selectedSide === "commander" ? "commander" : "enemy";
}

export function setDrawerOpen(open: boolean): void {
    if (state.drawerOpen === open) return;
    state.drawerOpen = open;
    notify(["ui"]);
}

export function setActiveTab(tab: SlTabId): void {
    if (state.activeTab === tab) return;
    state.activeTab = tab;
    notify(["ui"]);
}
