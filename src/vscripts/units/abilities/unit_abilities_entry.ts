import "./unit_shared_modifiers";
import { reloadUnitAbilitySpecs as baseReloadUnitAbilitySpecs } from "./unit_ability_runtime";
import { registerOldenUnitAbilities } from "./unit_olden_abilities";

registerOldenUnitAbilities();

function srvRequire(modName: string): unknown {
    return require(modName);
}

if (typeof IsServer === "function" && IsServer()) {
    srvRequire("units.combat_event_hub");
}

function reloadUnitAbilitySpecs(): void {
    baseReloadUnitAbilitySpecs();
    registerOldenUnitAbilities();
}

/**
 * Unified unit ability and modifier entrypoint (`units/abilities/unit_abilities_entry.lua`),
 * loaded by `"ScriptFile"` on Server VM and by `addon_game_mode_client.ts` on Client Modifier VM.
 */
export { reloadUnitAbilitySpecs };
