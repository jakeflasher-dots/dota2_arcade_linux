/**
 * Zero-import Tier-0 callback & fast-exit bridge (`src/vscripts/core/overhaul_hooks_bridge.ts`)
 * connecting `CombatDamageHub`, `OmgLoadoutEngine`, `inventory_lock`, and `unit_roster_bridge`
 * to the Hero Ability Overhaul runtime without circular `require` edges.
 */

export interface OverhaulHooksBridgeState {
    activeCount: number;
    bypassDepth: number;
    onDamageFilter?: (
        ev: DamageFilterEvent,
        attacker: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC,
        inflictor: CDOTABaseAbility | undefined,
        damageFlags: number,
        sourced?: boolean,
    ) => boolean;
    /** Positive overflow from a single accepted heal, before team-specific reporting. */
    onDrainOverheal?: (target: CDOTA_BaseNPC, amount: number, inflictorIndex: number) => void;
    onBloodMistOverheal?: (target: CDOTA_BaseNPC, amount: number, inflictorIndex: number, maxHp: number) => void;
    onVectorTargetOrder?: (abEntIdx: number, x: number, y: number) => void;
    resolveRuntimeAbility?: (hero: CDOTA_BaseNPC | undefined, baseAbilityName: string) => string;
    resolveBaseAbility?: (abilityName: string) => string;
    isLevelOneUltAbility?: (abilityName: string) => boolean;
    /** Owner-specific summon subscribers. A build commit flushes queued source changes synchronously. */
    onPermanentBuildCommitted?: (unit: CDOTA_BaseNPC) => void;
    onPermanentSourceChanged?: (unit: CDOTA_BaseNPC) => void;
    /** Refresh only the two registered passive amplifiers after a kit commit or an authoring edit. */
    refreshInnateAmps?: (unit?: CDOTA_BaseNPC, overhaulId?: string) => void;
    syncUnitOverhauls?: (unit: CDOTA_BaseNPC | undefined) => void;
    getWireOverridesCsv?: () => string;
    setLiveBalanceValue?: (overhaulId: string, key: string, val: number) => boolean;
    resetLiveBalanceOverrides?: () => void;
    exportPersistentStacksCsv?: () => string;
    importPersistentStacksCsv?: (csv: string) => void;
    clearPersistentStacks?: () => void;
}

const gOh = globalThis as unknown as { __otOverhaulHooksBridge?: OverhaulHooksBridgeState };

export const OverhaulHooks: OverhaulHooksBridgeState = (gOh.__otOverhaulHooksBridge ??= {
    activeCount: 0,
    bypassDepth: 0,
});
