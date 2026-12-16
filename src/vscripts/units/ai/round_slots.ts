import { MAX_UNIT_SOA_SLOT } from "../../core/unit_state_soa";

// Entity indices are sparse and may be reused. Keep the dense columns for
// hot reads and visit only the touched indices at the deployment boundary.
// Abilities and items have their own indices, often above the last actor.
interface Slots {
    readonly ids: number[];
    readonly seen: boolean[];
    count: number;
}
interface RoundState { actors: Slots; handles: Slots }
const host = globalThis as {
    __otAiRoundSlots?: RoundState;
    __otSmallGridNavState?: object;
};

function createSlots(): Slots {
    return { ids: [], seen: [], count: 0 };
}

function add(slots: Slots, id: number): void {
    if (id < 0 || id > MAX_UNIT_SOA_SLOT || slots.seen[id]) return;
    slots.seen[id] = true;
    slots.ids[slots.count++] = id;
}

function clear(slots: Slots): void {
    for (let i = 0; i < slots.count; i++) slots.seen[slots.ids[i]] = false;
    slots.count = 0;
}

const state = host.__otAiRoundSlots ?? { actors: createSlots(), handles: createSlots() };
export const actors = state.actors;
export const handles = state.handles;

if (IsServer() && !host.__otAiRoundSlots) {
    // Upgrading a running match can leave persistent columns from before
    // tracking was installed. Their first reset must still cover every slot.
    if (host.__otSmallGridNavState) {
        for (let id = 0; id <= MAX_UNIT_SOA_SLOT; id++) {
            add(actors, id);
            add(handles, id);
        }
    }
    host.__otAiRoundSlots = state;
}

export function actor(id: number): void { add(actors, id); }
export function handle(id: number): void { add(handles, id); }

/** The whole reset owns this boundary across tactics, timing and the combat cache. */
export function finishReset(): void {
    clear(actors);
    clear(handles);
}
