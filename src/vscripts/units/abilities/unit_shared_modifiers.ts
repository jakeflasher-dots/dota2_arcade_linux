/**
 * Tier-2 acyclic unit-modifier barrel (`units/abilities/unit_shared_modifiers.ts`).
 *
 * Registers all shared unit modifiers and player-visible status/funnel modifiers across
 * Server VM and Client Modifier VM while keeping each leaf Lua chunk `< 45/200` top-level locals.
 */

import "./unit_mod_hub_statuses";
import "./unit_mod_auras";
import "./unit_mod_passives";
import "./unit_mod_states";
import "./unit_mod_dots_stacks";
import "./unit_olden_abilities";

export * from "./unit_mod_common";
export * from "./unit_mod_hub_statuses";
export * from "./unit_mod_auras";
export * from "./unit_mod_passives";
export * from "./unit_mod_states";
export * from "./unit_mod_dots_stacks";
export * from "./unit_olden_abilities";
