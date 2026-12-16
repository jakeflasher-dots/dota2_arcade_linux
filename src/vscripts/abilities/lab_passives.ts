/** Native ability icons for inspecting the selected fighter. None handles an attack event. */
import { installExtendInstanceCycleGuard } from "../core/reload_guard";
import { BaseAbility, registerAbilityClass } from "../lib/dota_ts_adapter";
import { SL_ABILITY_NAMES } from "../shared/tuning_generated";

installExtendInstanceCycleGuard();

class LabPassive extends BaseAbility {
    IsStealable(): boolean { return false; }
    ProcsMagicStick(): boolean { return false; }
}

// Separate engine ability identities preserve the damage and control inflictors.
for (const name of SL_ABILITY_NAMES) registerAbilityClass(name, LabPassive);
