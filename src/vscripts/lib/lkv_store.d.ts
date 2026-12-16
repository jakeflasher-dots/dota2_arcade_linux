/** @noSelfInFile */
declare module "lkv_store" {
    export const enabled: boolean;
    export const terrain_skin: string | number | undefined;
    export function init(): boolean;
    export function is_unlock_all(): boolean;
    export function load<T extends Record<string, string | number>>(slot: string, defaults: T): T;
    export function save(slot: string): boolean;
    export function snapshot(slot: string): Record<string, string | number> | undefined;
    export function save_snapshot(slot: string, value: Record<string, string | number>): "queued" | "memory" | "invalid";
}
