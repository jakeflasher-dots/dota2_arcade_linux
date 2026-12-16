/**
 * Zero-import Tier-0 callback & fast-exit bridge (`src/vscripts/omg/omg_hooks_bridge.ts`)
 * breaking all upward `require` edges from `core/combat_damage_hub.ts` and `core/inventory_lock.ts`
 * into `omg/omg_arbiter.ts`. Backed by `globalThis.__otOmgHooksBridge` so `script_reload` updates in place.
 */

export interface OmgHooksBridgeState {
    activeDriverCount: number;
    bypassDepth: number;
    hasCloneDrivers: boolean;
    trackOverkill?: boolean;
    onOverkillDamage?: (event: ModifierInstanceEvent) => void;
    onDamageFilter?: (
        ev: DamageFilterEvent,
        attacker: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC,
        inflictor: CDOTABaseAbility | undefined,
        damageFlags?: number,
        victimIdx?: number,
        attackerIdx?: number,
        now?: number,
    ) => boolean;
    onOwnerEvaded?: (victim: CDOTA_BaseNPC | undefined, attacker: CDOTA_BaseNPC | undefined) => void;
    onOwnerDied?: (owner: CDOTA_BaseNPC | undefined) => void;
    onCommanderExecuteOrder?: (cmd: CDOTA_BaseNPC_Hero | undefined, event: ExecuteOrderFilterEvent) => boolean;
}

const gHooks = globalThis as unknown as { __otOmgHooksBridge?: OmgHooksBridgeState };

export const OmgHooks: OmgHooksBridgeState = (gHooks.__otOmgHooksBridge ??= {
    activeDriverCount: 0,
    bypassDepth: 0,
    hasCloneDrivers: false,
});
