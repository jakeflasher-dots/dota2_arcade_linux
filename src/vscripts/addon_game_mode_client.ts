/**
 * Client Modifier VM entrypoint for Stamina Lab.
 * Guards Valve's ExtendInstance against cl_script_reload cycles, then registers ONLY
 * client-safe modifier definitions — ZERO server/host imports.
 */

import { installExtendInstanceCycleGuard } from "./core/reload_guard";

installExtendInstanceCycleGuard();

const CLIENT_MODIFIER_MODULES: readonly string[] = [
    "modifiers.attack_records",
    "modifiers.defense",
    "modifiers.fortress_rules",
    "modifiers.stamina_display",
    "modifiers.state_effects",
];

for (let i = 0; i < CLIENT_MODIFIER_MODULES.length; i++) {
    require(CLIENT_MODIFIER_MODULES[i]);
}
