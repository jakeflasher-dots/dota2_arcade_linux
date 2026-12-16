import { unpackNumbers } from "./shared/number_wire";
/** Client Modifier VM entrypoint: `rev`-keyed (with 1-frame fallback) `CustomNetTables.GetTableValue` cache + OMG, core, curated edict, boss relic & unit modifier registration. */
type RawNetTableFn = (this: unknown, tableName: string, keyName: string) => unknown;

/** Shards written via `publishTableRaw` (raw native numbers + safe authored strings, never `~#` wire tags). */
function isRawClientNetTableKey(tableName: string, keyName: string): boolean {
    if (tableName === "ot_omg") return keyName === "current" || keyName === "savant";
    if (tableName === "ot_timewarp") return keyName === "current";
    if (tableName === "ot_state") return keyName === "combat_tick";
    if (tableName === "ot_combat_stats") return keyName === "live";
    return false;
}

if (typeof IsClient === "function" && IsClient() && typeof GetFrameCount === "function") {
    const mgr = CustomNetTables as unknown as {
        __otEngineGetTableValue?: RawNetTableFn;
        GetTableValue: RawNetTableFn;
    };
    const origGet = mgr.__otEngineGetTableValue ?? mgr.GetTableValue;
    mgr.__otEngineGetTableValue = origGet;
    type Entry = { frame: number; rev: number | undefined; value: unknown };
    const cache: Record<string, Record<string, Entry>> = {};
    mgr.GetTableValue = function (this: unknown, tableName: string, keyName: string): unknown {
        const rows = cache[tableName] ??= {};
        const f = GetFrameCount();
        const entry = rows[keyName] ??= { frame: -1, rev: undefined, value: undefined };
        if (entry.frame === f) return entry.value;
        const raw = origGet.call(this, tableName, keyName);
        entry.frame = f;
        const skipDecode = isRawClientNetTableKey(tableName, keyName);
        if (typeof raw === "object" && raw !== undefined) {
            const rev = (raw as { rev?: unknown }).rev;
            if (typeof rev === "number") {
                if (entry.rev === rev && entry.value !== undefined) return entry.value;
                entry.rev = rev;
                entry.value = skipDecode ? raw : unpackNumbers(raw);
                return entry.value;
            }
        }
        entry.rev = undefined;
        entry.value = raw === undefined ? undefined : skipDecode ? raw : unpackNumbers(raw);
        return entry.value;
    };
}

const CLIENT_VM_MODULES: readonly string[] = [
    "modifiers.ot_omg_modifiers",
    "modifiers.ot_mutator_status_modifiers",
    "modifiers.ot_client_modifiers",
    "modifiers.ot_core_stat_modifiers",
    "modifiers.temp_attr_native_watcher",
    "modifiers.ot_encounter_edicts_a",
    "modifiers.ot_boss_recovery",
    "modifiers.ot_encounter_edicts_c",
    "modifiers.ot_encounter_edicts_b",
    "modifiers.ot_encounter_edicts",
    "modifiers.ot_encounter_unit_modifiers",
    "units.abilities.unit_shared_modifiers",
    "items.ot_timewarped_common",
    "items.ot_timewarped_items_a",
    "items.ot_timewarped_items_b",
    "items.ot_timewarped_items_c",
    "items.ot_timewarped_items_d",
    "items.ot_timewarped_items_e",
    "items.ot_timewarped_items_f",
    "items.ot_timewarped_items_g",
    "items.ot_forge_path_items",
    "items.ot_relic_core",
    "items.ot_boss_relics",
    "items.ot_boss_relic_modifiers",
    "items.ot_relic_openers",
    "items.ot_relic_vault",
    "items.ot_relic_outlands",
    "items.ot_relic_crossroads",
    "units.abilities.ot_olden_innates",
    "units.abilities.ot_curated_innates",
    "units.abilities.ot_overhaul_common",
    "units.abilities.ot_overhaul_batch_a",
    "units.abilities.ot_overhaul_batch_b",
    "units.abilities.ot_overhaul_batch_c",
    "units.abilities.ot_overhaul_batch_d",
    "units.abilities.ot_overhaul_batch_e1",
    "units.abilities.ot_overhaul_batch_e2",
    "units.abilities.ot_overhaul_batch_f1",
    "units.abilities.ot_overhaul_batch_f2",
    "units.abilities.ot_overhaul_innates",
    "units.abilities.ot_overhaul_phase4",
    "units.abilities.ot_overhaul_bex",
    "units.abilities.ot_overhaul_druid",
    "units.abilities.ot_overhaul_slot_bake",
    "units.abilities.ot_overhaul_redistributed",
];

for (let i = 0; i < CLIENT_VM_MODULES.length; i++) {
    require(CLIENT_VM_MODULES[i]);
}
