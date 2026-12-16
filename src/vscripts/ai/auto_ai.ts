/**
 * Thin Unconditional APEX Hero Auto-AI Forwarder (`auto_ai.ts`).
 *
 *   - Re-exports unified AI order counters hosted on `iaus_core.ts`.
 *   - Resets per-round AI order counters & Invoker/kit drivers (`beginAiRoundState`).
 *   - Forwards Hero Item + Spell + Tactical evaluation directly to `UnitAi.stepUnitTacticalAi`.
 */

import * as Core from "../units/ai/iaus_core";
import * as KitDrivers from "../units/ai/unit_kit_drivers";
import * as UnitAi from "../units/ai/unit_tactical_ai";

export {
    consumeAiOrderCount,
    getTotalAiOrdersIssued,
    isUnitControllableForAi as isUnitOrderControllable,
    recordExternalAiOrder,
} from "../units/ai/iaus_core";
export { initSmallGridCombatArena } from "../units/ai/unit_tactical_ai";

export function beginAiRoundState(): void {
    Core.resetAiOrderCount();
    KitDrivers.resetKitDriverState();
}

export function stepHeroAutoAi(hero: CDOTA_BaseNPC, now?: number, preferBackline = false): boolean {
    if (hero === undefined || hero.IsNull() || !hero.IsAlive()) return false;
    const tNow = now ?? GameRules.GetGameTime();
    if (!Core.isUnitControllableForAi(hero, tNow)) return false;
    return UnitAi.stepUnitTacticalAi(hero, tNow, preferBackline);
}
