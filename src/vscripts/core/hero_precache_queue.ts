/** Concurrency-2 ring-buffer async hero & Steam Econ wearable precacher (256-slot O(1) ring + overflow, separate vanilla vs `"${playerID}:${heroNpc}"` state). */

import { reloadable } from "../lib/tstl-utils";
import { ABILITY_EXTRA_PRECACHE_GEN } from "../data/cosmetic_vfx_generated";

const RING_CAPACITY = 256;
const MAX_CONCURRENCY = 2;
const WATCHDOG_TIMEOUT_SEC = 15.0;
const WATCHDOG_THINK_NAME = "OtHeroPrecacheWatchdog";

function nowTime(): number {
    const g = globalThis as {
        Plat_FloatTime?: (this: void) => number;
        Time?: (this: void) => number;
        GameRules?: CDOTAGameRules;
    };
    if (typeof g.Plat_FloatTime === "function") {
        return g.Plat_FloatTime();
    }
    if (typeof g.Time === "function") {
        return g.Time();
    }
    if (g.GameRules !== undefined) {
        return g.GameRules.GetGameTime();
    }
    return 0;
}

function normalizeHeroUnitName(rawName: string): string {
    if (rawName === "") return "";
    if (rawName.indexOf("npc_") === 0 || rawName.indexOf("ot_") === 0) {
        return rawName;
    }
    return `npc_dota_hero_${rawName}`;
}

export function resolveAbilityExtraPrecacheUnit(key: string | undefined): string | undefined {
    if (typeof key !== "string" || key === "") {
        return undefined;
    }
    const unitName = ABILITY_EXTRA_PRECACHE_GEN[key];
    if (typeof unitName !== "string" || unitName === "") {
        return undefined;
    }
    return unitName;
}
const resolveExtraPrecacheUnit = resolveAbilityExtraPrecacheUnit;

@reloadable
export class HeroPrecacheQueue {
    private readonly ring: string[] = [];
    private head = 0;
    private tail = 0;
    private count = 0;

    private readonly overflowQueue: string[] = [];
    private overflowHead = 0;

    /** Vanilla (`nPlayerID = -1`) unit precache state: 1 = queued/in-flight, 2 = precache complete */
    private stateByHero: Record<string, 1 | 2 | undefined> = {};
    /** Player Steam Econ wearable precache state (`"${playerID}:${heroNpc}"`): 1 = queued/in-flight, 2 = ready */
    private readyForPlayerSet: Record<string, 1 | 2 | undefined> = {};
    /** Session-lifetime deduplication for lazy `npc_ot_abpfx_<key>` carriers (each requested at most once). */
    private readonly requestedExtraUnits: Record<string, true | undefined> = {};
    private pendingCallbacksByHero: Record<string, Array<() => void> | undefined> = {};
    private inFlightHeroA = "";
    private inFlightStartA = 0;
    private inFlightHeroB = "";
    private inFlightStartB = 0;
    private activeCount = 0;
    private pumping = false;
    private readonly syncCompletedKeys: string[] = [];
    private watchdogRunning = false;
    private generation = 0;

    constructor() {
        for (let i = 0; i < RING_CAPACITY; i++) {
            this.ring.push("");
        }
    }

    private totalQueued(): number {
        return this.count + Math.max(0, this.overflowQueue.length - this.overflowHead);
    }

    private flushHeroCallbacks(key: string): void {
        const list = this.pendingCallbacksByHero[key];
        if (list === undefined) {
            return;
        }
        delete this.pendingCallbacksByHero[key];
        for (let i = 0; i < list.length; i++) {
            const cb = list[i];
            const [ok, err] = pcall(() => cb());
            if (!ok) {
                print(`[HeroPrecacheQueue] callback error for ${key}: ${tostring(err)}`);
            }
        }
    }

    private isQueueKeyReady(key: string): boolean {
        if (key === "") return true;
        if (key.indexOf(":") > 0) {
            return this.readyForPlayerSet[key] === 2;
        }
        return this.stateByHero[key] === 2;
    }

    private pushRingKey(key: string): void {
        if (this.count < RING_CAPACITY) {
            this.ring[this.tail] = key;
            this.tail = (this.tail + 1) % RING_CAPACITY;
            this.count += 1;
        } else {
            this.overflowQueue.push(key);
        }
    }

    private promoteOrUnshiftRingKey(key: string): void {
        if (this.count > 0) {
            if (this.ring[this.head] === key) {
                return;
            }
            for (let k = 1; k < this.count; k++) {
                const idx = (this.head + k) % RING_CAPACITY;
                if (this.ring[idx] === key) {
                    for (let j = k; j >= 1; j--) {
                        const dst = (this.head + j) % RING_CAPACITY;
                        const src = (this.head + j - 1) % RING_CAPACITY;
                        this.ring[dst] = this.ring[src];
                    }
                    this.ring[this.head] = key;
                    return;
                }
            }
        }
        for (let i = this.overflowHead; i < this.overflowQueue.length; i++) {
            if (this.overflowQueue[i] === key) {
                this.overflowQueue[i] = "";
                break;
            }
        }
        if (this.count < RING_CAPACITY) {
            this.head = (this.head - 1 + RING_CAPACITY) % RING_CAPACITY;
            this.ring[this.head] = key;
            this.count += 1;
        } else {
            this.tail = (this.tail - 1 + RING_CAPACITY) % RING_CAPACITY;
            const displaced = this.ring[this.tail];
            this.head = this.tail;
            this.ring[this.head] = key;
            if (displaced !== "") {
                if (this.overflowHead > 0) {
                    this.overflowHead -= 1;
                    this.overflowQueue[this.overflowHead] = displaced;
                } else {
                    this.overflowQueue.unshift(displaced);
                }
            }
        }
    }

    /** Marks base vanilla unit KV precached (`nPlayerID = -1`) without marking per-player Steam Econ wearables ready. */
    public MarkAlreadyPrecached(heroNpc: string): void {
        if (typeof heroNpc === "string" && heroNpc !== "") {
            this.releaseInFlightSlot(heroNpc);
            this.stateByHero[heroNpc] = 2;
            if (heroNpc.indexOf("npc_ot_abpfx_") === 0) {
                this.requestedExtraUnits[heroNpc] = true;
            }
            this.flushHeroCallbacks(heroNpc);
            this.EnqueueHeroExtraPrecache(heroNpc, false);
        }
    }

    public ResolveAbilityExtraPrecacheUnit(key: string): string | undefined {
        return resolveExtraPrecacheUnit(key);
    }

    /** Lazily enqueues `npc_ot_abpfx_<key>` at most once per session; safe no-op if key has no entry. */
    public EnqueueExtraPrecacheByKey(key: string, priority = false): void {
        const extra = resolveExtraPrecacheUnit(key);
        if (extra === undefined || this.requestedExtraUnits[extra] === true) {
            return;
        }
        this.requestedExtraUnits[extra] = true;
        if (priority) {
            this.EnqueuePriority(extra);
        } else {
            this.EnqueueHeroNpc(extra);
        }
    }

    public EnqueueCommonExtraPrecache(): void {
        this.EnqueueExtraPrecacheByKey("__common__", false);
    }

    /** Lazily enqueues any extra overhaul/innate VFX carriers mapped to `heroNpc` (at most once per session). */
    public EnqueueHeroExtraPrecache(heroNpc: string, priority = false): void {
        if (typeof heroNpc !== "string" || heroNpc === "" || heroNpc.indexOf("npc_ot_abpfx_") === 0) {
            return;
        }
        const fullHero = normalizeHeroUnitName(heroNpc);
        if (fullHero.indexOf("npc_dota_hero_") === 0) {
            this.EnqueueExtraPrecacheByKey(fullHero, priority);
            this.EnqueueExtraPrecacheByKey(`${fullHero}_innate`, priority);
            this.EnqueueCommonExtraPrecache();
        }
    }

    /** Lazily enqueues extra VFX carriers for a live unit's hero and all currently equipped abilities/innates. */
    public EnqueueUnitAbilitiesExtraPrecache(unit: CDOTA_BaseNPC | undefined, priority = true): void {
        if (unit === undefined || unit.IsNull()) {
            return;
        }
        const uName = unit.GetUnitName();
        if (uName.indexOf("npc_dota_hero_") === 0) {
            this.EnqueueHeroExtraPrecache(uName, priority);
        }
        const abCnt = Math.min(32, unit.GetAbilityCount());
        for (let i = 0; i < abCnt; i++) {
            const ab = unit.GetAbilityByIndex(i);
            if (ab === undefined || ab.IsNull()) {
                continue;
            }
            const abName = ab.GetAbilityName();
            if (abName !== "") {
                this.EnqueueExtraPrecacheByKey(abName, priority);
            }
        }
    }

    public EnqueueAbilityPriority(abilityName: string, donorHeroNpc: string): void {
        if (typeof donorHeroNpc === "string" && donorHeroNpc !== "") {
            this.EnqueuePriority(donorHeroNpc);
        }
        this.EnqueueExtraPrecacheByKey(abilityName, true);
        this.EnqueueCommonExtraPrecache();
    }

    public IsAbilityReady(abilityName: string, donorHeroNpc: string): boolean {
        if (!this.IsHeroReady(donorHeroNpc)) {
            return false;
        }
        const extra = resolveExtraPrecacheUnit(abilityName);
        if (extra === undefined) {
            return true;
        }
        return this.stateByHero[extra] === 2;
    }

    public EnsureAbilityReady(abilityName: string, donorHeroNpc: string, onReady: () => void): boolean {
        const extra = resolveExtraPrecacheUnit(abilityName);
        this.EnqueueCommonExtraPrecache();
        if (extra === undefined) {
            return this.EnsureHeroReady(donorHeroNpc, onReady);
        }
        if (this.IsHeroReady(donorHeroNpc) && this.stateByHero[extra] === 2) {
            onReady();
            return true;
        }
        this.requestedExtraUnits[extra] = true;
        this.EnsureUnitsReady([donorHeroNpc, extra], onReady);
        return this.IsAbilityReady(abilityName, donorHeroNpc);
    }

    public IsHeroReady(heroNpc: string): boolean {
        if (typeof heroNpc !== "string" || heroNpc === "") {
            return true;
        }
        return this.stateByHero[heroNpc] === 2;
    }

    public IsPlayerEconPrecached(heroName: string, playerID: PlayerID = 0 as PlayerID): boolean {
        if (typeof heroName !== "string" || heroName === "") {
            return true;
        }
        const fullHero = normalizeHeroUnitName(heroName);
        const pid = playerID !== undefined && (playerID as number) >= 0 ? playerID : (0 as PlayerID);
        return this.readyForPlayerSet[`${pid}:${fullHero}`] === 2;
    }

    /** Ensures `heroName` and `playerID`'s Steam Econ wearables are resident via `PrecacheUnitByNameAsync(fullHero, cb, playerID)`. */
    public EnsurePlayerEconPrecached(
        heroName: string,
        playerID: PlayerID = 0 as PlayerID,
        onDone?: () => void,
    ): boolean {
        if (typeof heroName !== "string" || heroName === "") {
            if (onDone !== undefined) onDone();
            return true;
        }
        const fullHero = normalizeHeroUnitName(heroName);
        const pid = playerID !== undefined && (playerID as number) >= 0 ? playerID : (0 as PlayerID);
        const pKey = `${pid}:${fullHero}`;
        this.EnqueueHeroExtraPrecache(fullHero, false);

        if (this.readyForPlayerSet[pKey] === 2) {
            if (onDone !== undefined) onDone();
            return true;
        }

        if (onDone !== undefined) {
            let list = this.pendingCallbacksByHero[pKey];
            if (list === undefined) {
                list = [];
                this.pendingCallbacksByHero[pKey] = list;
            }
            list.push(onDone);
        }

        if (this.readyForPlayerSet[pKey] === undefined) {
            this.readyForPlayerSet[pKey] = 1;
            this.pushRingKey(pKey);
            this.pumpQueue();
            this.ensureWatchdog();
        }
        return this.IsPlayerEconPrecached(fullHero, pid);
    }

    /** Fires `onReady()` synchronously if `heroNpc` (and optional `playerID` Econ loadout) is warm; otherwise queues and fires on completion. */
    public EnsureHeroReady(heroNpc: string, onReady: () => void, playerID?: PlayerID): boolean {
        if (typeof heroNpc !== "string" || heroNpc === "") {
            onReady();
            return true;
        }
        if (playerID !== undefined && (playerID as number) >= 0) {
            return this.EnsurePlayerEconPrecached(heroNpc, playerID, onReady);
        }
        if (this.stateByHero[heroNpc] === 2) {
            this.EnqueueHeroExtraPrecache(heroNpc, false);
            onReady();
            return true;
        }

        let list = this.pendingCallbacksByHero[heroNpc];
        if (list === undefined) {
            list = [];
            this.pendingCallbacksByHero[heroNpc] = list;
        }
        list.push(onReady);

        this.EnqueueHeroNpc(heroNpc);
        return this.IsHeroReady(heroNpc);
    }

    /** Multi-unit async precache barrier: fires `onAllReady()` once all unique `unitNpcs` finish `PrecacheUnitByNameAsync`. */
    public EnsureUnitsReady(unitNpcs: readonly string[], onAllReady: () => void): void {
        let remaining = 1;
        let done = false;
        const step = (): void => {
            remaining -= 1;
            if (!done && remaining <= 0) {
                done = true;
                onAllReady();
            }
        };
        const seen: Record<string, boolean | undefined> = {};
        for (let i = 0; i < unitNpcs.length; i++) {
            const u = unitNpcs[i];
            if (typeof u === "string" && u !== "" && seen[u] !== true) {
                seen[u] = true;
                if (this.stateByHero[u] !== 2) {
                    remaining += 1;
                    this.EnsureHeroReady(u, step);
                }
            }
        }
        step();
    }

    public EnqueuePriority(heroNpc: string, playerID?: PlayerID): void {
        if (typeof heroNpc !== "string" || heroNpc === "") {
            return;
        }
        if (playerID !== undefined && (playerID as number) >= 0) {
            const fullHero = normalizeHeroUnitName(heroNpc);
            const pKey = `${playerID}:${fullHero}`;
            if (this.readyForPlayerSet[pKey] !== 2 && this.inFlightHeroA !== pKey && this.inFlightHeroB !== pKey) {
                this.readyForPlayerSet[pKey] = 1;
                this.promoteOrUnshiftRingKey(pKey);
                this.pumpQueue();
                this.ensureWatchdog();
            }
            this.EnqueueHeroExtraPrecache(fullHero, true);
            return;
        }
        if (this.stateByHero[heroNpc] !== 2 && this.inFlightHeroA !== heroNpc && this.inFlightHeroB !== heroNpc) {
            this.stateByHero[heroNpc] = 1;
            this.promoteOrUnshiftRingKey(heroNpc);
            this.pumpQueue();
            this.ensureWatchdog();
        }
        this.EnqueueHeroExtraPrecache(heroNpc, true);
    }

    public EnqueueHeroNpc(heroNpc: string, playerID?: PlayerID): void {
        if (typeof heroNpc !== "string" || heroNpc === "") {
            return;
        }
        if (playerID !== undefined && (playerID as number) >= 0) {
            this.EnsurePlayerEconPrecached(heroNpc, playerID, undefined);
            return;
        }
        if (this.stateByHero[heroNpc] !== undefined) {
            this.EnqueueHeroExtraPrecache(heroNpc, false);
            return;
        }

        this.stateByHero[heroNpc] = 1;
        this.pushRingKey(heroNpc);
        this.EnqueueHeroExtraPrecache(heroNpc, false);

        this.pumpQueue();
        this.ensureWatchdog();
    }

    private popNextQueued(): string {
        while (this.count > 0 || this.overflowHead < this.overflowQueue.length) {
            let val = "";
            if (this.count > 0) {
                val = this.ring[this.head];
                this.ring[this.head] = "";
                this.head = (this.head + 1) % RING_CAPACITY;
                this.count -= 1;

                if (this.overflowHead < this.overflowQueue.length && this.count < RING_CAPACITY) {
                    const spilled = this.overflowQueue[this.overflowHead];
                    this.overflowQueue[this.overflowHead] = "";
                    this.overflowHead += 1;
                    if (this.overflowHead >= this.overflowQueue.length) {
                        this.overflowQueue.length = 0;
                        this.overflowHead = 0;
                    }
                    if (spilled !== "") {
                        this.ring[this.tail] = spilled;
                        this.tail = (this.tail + 1) % RING_CAPACITY;
                        this.count += 1;
                    }
                }
            } else {
                val = this.overflowQueue[this.overflowHead];
                this.overflowQueue[this.overflowHead] = "";
                this.overflowHead += 1;
                if (this.overflowHead >= this.overflowQueue.length) {
                    this.overflowQueue.length = 0;
                    this.overflowHead = 0;
                }
            }

            if (val !== "" && !this.isQueueKeyReady(val)) {
                return val;
            }
        }
        return "";
    }

    private bindInFlightSlot(queueKey: string, startedAt: number): void {
        if (this.inFlightHeroA === "") {
            this.inFlightHeroA = queueKey;
            this.inFlightStartA = startedAt;
        } else {
            this.inFlightHeroB = queueKey;
            this.inFlightStartB = startedAt;
        }
        this.activeCount += 1;
    }

    private releaseInFlightSlot(queueKey: string): boolean {
        if (this.inFlightHeroA === queueKey) {
            this.inFlightHeroA = "";
            this.inFlightStartA = 0;
            this.activeCount = Math.max(0, this.activeCount - 1);
            return true;
        }
        if (this.inFlightHeroB === queueKey) {
            this.inFlightHeroB = "";
            this.inFlightStartB = 0;
            this.activeCount = Math.max(0, this.activeCount - 1);
            return true;
        }
        return false;
    }

    private resolveValidPlayerId(candidate: PlayerID | undefined): PlayerID | undefined {
        if (candidate === undefined || (candidate as number) < 0) {
            return undefined;
        }
        const g = globalThis as { PlayerResource?: CDOTA_PlayerResource };
        if (g.PlayerResource !== undefined && g.PlayerResource.IsValidPlayerID(candidate)) {
            return candidate;
        }
        return undefined;
    }

    private flushCompletedKeyPair(nextKey: string, unitName: string, reqPlayerId: PlayerID | undefined): void {
        this.flushHeroCallbacks(nextKey);
        if (nextKey !== unitName) {
            this.flushHeroCallbacks(unitName);
        } else if (reqPlayerId !== undefined && (reqPlayerId as number) >= 0) {
            this.flushHeroCallbacks(`${reqPlayerId}:${unitName}`);
        }
    }

    private drainSyncCompletedCallbacks(): void {
        let guard = 0;
        while (this.syncCompletedKeys.length > 0 && guard < 1024) {
            guard += 1;
            const packed = this.syncCompletedKeys.shift();
            if (packed === undefined || packed === "") {
                continue;
            }
            const sep = packed.indexOf("|");
            if (sep > 0) {
                const nextKey = packed.slice(0, sep);
                const rest = packed.slice(sep + 1);
                const sep2 = rest.indexOf("|");
                const unitName = sep2 >= 0 ? rest.slice(0, sep2) : rest;
                const pidRaw = sep2 >= 0 ? tonumber(rest.slice(sep2 + 1)) : undefined;
                const reqPid = pidRaw !== undefined && pidRaw >= 0 ? (pidRaw as PlayerID) : undefined;
                this.flushCompletedKeyPair(nextKey, unitName, reqPid);
            } else {
                this.flushHeroCallbacks(packed);
            }
        }
    }

    private pumpQueue(): void {
        if (this.pumping) {
            return;
        }
        this.pumping = true;
        const gen = this.generation;
        const gRules = (globalThis as { GameRules?: CDOTAGameRules }).GameRules;
        let loopGuard = 0;
        while (this.activeCount < MAX_CONCURRENCY && this.totalQueued() > 0 && loopGuard < 1024) {
            loopGuard += 1;
            const nextKey = this.popNextQueued();
            if (nextKey === "") {
                break;
            }
            const colonIdx = nextKey.indexOf(":");
            let unitName = nextKey;
            let rawReqPid: PlayerID | undefined;
            if (colonIdx > 0) {
                const parsedPid = tonumber(nextKey.slice(0, colonIdx));
                rawReqPid = (parsedPid !== undefined ? parsedPid : 0) as PlayerID;
                unitName = nextKey.slice(colonIdx + 1);
            }
            const validPid = this.resolveValidPlayerId(rawReqPid);

            if (gRules !== undefined && gRules.State_Get() >= GameState.POST_GAME) {
                this.stateByHero[unitName] = 2;
                if (rawReqPid !== undefined && (rawReqPid as number) >= 0) {
                    this.readyForPlayerSet[`${rawReqPid}:${unitName}`] = 2;
                }
                const pidTag = rawReqPid !== undefined ? tostring(rawReqPid) : "-1";
                this.syncCompletedKeys.push(`${nextKey}|${unitName}|${pidTag}`);
                continue;
            }

            const t = nowTime();
            this.bindInFlightSlot(nextKey, t);
            let settled = false;
            const onComplete = (): void => {
                if (settled) {
                    return;
                }
                settled = true;
                this.stateByHero[unitName] = 2;
                if (rawReqPid !== undefined && (rawReqPid as number) >= 0) {
                    this.readyForPlayerSet[`${rawReqPid}:${unitName}`] = 2;
                }
                if (this.generation !== gen) {
                    return;
                }
                const released = this.releaseInFlightSlot(nextKey);
                if (this.pumping) {
                    const pidTag = rawReqPid !== undefined ? tostring(rawReqPid) : "-1";
                    this.syncCompletedKeys.push(`${nextKey}|${unitName}|${pidTag}`);
                } else {
                    if (released) {
                        this.pumpQueue();
                    }
                    this.flushCompletedKeyPair(nextKey, unitName, rawReqPid);
                }
            };

            const [ok, err] = pcall(() => {
                if (validPid !== undefined) {
                    PrecacheUnitByNameAsync(unitName, () => onComplete(), validPid);
                } else {
                    PrecacheUnitByNameAsync(unitName, () => onComplete());
                }
            });
            if (!ok) {
                print(`[HeroPrecacheQueue] PrecacheUnitByNameAsync failed for ${unitName}: ${tostring(err)}`);
                onComplete();
            }
        }
        this.pumping = false;
        if (this.syncCompletedKeys.length > 0) {
            this.drainSyncCompletedCallbacks();
        }
        if (this.activeCount > 0 || this.totalQueued() > 0) {
            this.ensureWatchdog();
        }
    }

    private ensureWatchdog(): void {
        if (this.watchdogRunning) {
            return;
        }
        const g = globalThis as { GameRules?: CDOTAGameRules };
        if (g.GameRules === undefined) {
            return;
        }
        const mode = g.GameRules.GetGameModeEntity();
        if (mode === undefined || mode.IsNull()) {
            return;
        }
        this.watchdogRunning = true;
        mode.SetContextThink(WATCHDOG_THINK_NAME, () => this.StepWatchdog(), 1.0);
    }

    private clearTimedOutState(releasedKey: string): void {
        if (releasedKey.indexOf(":") > 0) {
            delete this.readyForPlayerSet[releasedKey];
        } else {
            delete this.stateByHero[releasedKey];
            delete this.requestedExtraUnits[releasedKey];
        }
    }

    public StepWatchdog(): number | undefined {
        const now = nowTime();
        let releasedA = "";
        let releasedB = "";

        if (this.inFlightHeroA !== "" && now - this.inFlightStartA >= WATCHDOG_TIMEOUT_SEC) {
            releasedA = this.inFlightHeroA;
            this.inFlightHeroA = "";
            this.inFlightStartA = 0;
            this.activeCount = Math.max(0, this.activeCount - 1);
            this.clearTimedOutState(releasedA);
        }
        if (this.inFlightHeroB !== "" && now - this.inFlightStartB >= WATCHDOG_TIMEOUT_SEC) {
            releasedB = this.inFlightHeroB;
            this.inFlightHeroB = "";
            this.inFlightStartB = 0;
            this.activeCount = Math.max(0, this.activeCount - 1);
            this.clearTimedOutState(releasedB);
        }

        if (this.activeCount < MAX_CONCURRENCY && this.totalQueued() > 0) {
            this.pumpQueue();
        }

        if (releasedA !== "") {
            this.flushHeroCallbacks(releasedA);
        }
        if (releasedB !== "") {
            this.flushHeroCallbacks(releasedB);
        }

        if (this.activeCount <= 0 && this.totalQueued() <= 0) {
            this.watchdogRunning = false;
            return undefined;
        }
        return 1.0;
    }

    public Reset(): void {
        this.generation += 1;
        for (let i = 0; i < RING_CAPACITY; i++) {
            this.ring[i] = "";
        }
        this.head = 0;
        this.tail = 0;
        this.count = 0;
        this.overflowQueue.length = 0;
        this.overflowHead = 0;
        this.pendingCallbacksByHero = {};
        this.inFlightHeroA = "";
        this.inFlightStartA = 0;
        this.inFlightHeroB = "";
        this.inFlightStartB = 0;
        this.activeCount = 0;
        this.pumping = false;
        this.syncCompletedKeys.length = 0;
        // Keep `=== 2` entries cached across soft resets because C++ precache persists for map lifetime!
        for (const k in this.stateByHero) {
            if (this.stateByHero[k] === 1) {
                delete this.stateByHero[k];
            }
        }
        for (const rk in this.requestedExtraUnits) {
            if (this.stateByHero[rk] !== 2) {
                delete this.requestedExtraUnits[rk];
            }
        }
        for (const pk in this.readyForPlayerSet) {
            if (this.readyForPlayerSet[pk] === 1) {
                delete this.readyForPlayerSet[pk];
            }
        }
    }
}
