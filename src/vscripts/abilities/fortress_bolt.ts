/**
 * Standalone hidden Heart ability hosting tracking projectile impacts for Stage 2 · Fortress.
 * Kept strictly outside `combat["abilities"]` and `SL_ABILITY_NAMES`.
 */

import { installExtendInstanceCycleGuard } from "../core/reload_guard";
import { getLabRuntimeHooks } from "../core/unit_state_soa";
import { BaseAbility, registerAbility } from "../lib/dota_ts_adapter";

installExtendInstanceCycleGuard();

@registerAbility("sl_fortress_bolt")
export class sl_fortress_bolt extends BaseAbility {
    IsStealable(): boolean {
        return false;
    }

    ProcsMagicStick(): boolean {
        return false;
    }

    OnProjectileHit_ExtraData(
        target: CDOTA_BaseNPC | undefined,
        location: Vector,
        extraData: object,
    ): boolean | void {
        if (!IsServer()) {
            return true;
        }
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            hooks.onFortressBoltHit(target, location, extraData as Record<string, unknown> | undefined);
        }
        return true;
    }
}
