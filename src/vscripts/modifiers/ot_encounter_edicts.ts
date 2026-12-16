/**
 * =============================================================================
 * OUTWORLD TAVERN — CURATED 15 ENCOUNTER EDICT REGISTRY
 * (`modifiers/ot_encounter_edicts.ts`)
 * =============================================================================
 *
 * `@both` Client + Server Modifier VM barrel (`0` top-level server module imports;
 * split across `ot_encounter_edicts_a.ts` [8 unit affixes + Shatter Props],
 * `ot_encounter_edicts_b.ts` [5 unit/boss affixes + Unified Dispatch & Reset], and
 * `ot_encounter_edicts_c.ts` [2 spatial arena modifiers: GLACIAL_DRIFT, GRAVITY_SINGULARITY]).
 */

import "./ot_encounter_edicts_a";
import "./ot_encounter_edicts_c";
import "./ot_encounter_edicts_b";

export { createLinearCorridorPfx } from "../shared/ground_telegraph";

export {
    type EdictEventHubBridge,
    type EdictGameModeHost,
    type EdictParamsRecord,
    type EdictRuntimeState,
    type ShatterPropSpawnOpts,
    applyEdictDamageWithFlags,
    destroyAllEntityModifiersSync,
    ep,
    getEdictRuntimeState,
    modifier_ot_arcane_dampen,
    modifier_ot_arcane_overload,
    modifier_ot_edict_shatter_prop,
    modifier_ot_enrage,
    modifier_ot_enrage_purge_canary,
    modifier_ot_iron_bulwark,
    modifier_ot_iron_bulwark_exposed,
    modifier_ot_keep_out,
    modifier_ot_phase_aegis,
    modifier_ot_phase_burnout,
    modifier_ot_prismatic_carapace,
    modifier_ot_prismatic_shattered,
    modifier_ot_vampiric,
    modifier_ot_void_rupture,
    modifier_ot_void_rupture_blast,
    normalizeEdictId,
    spawnEdictShatterProp,
} from "./ot_encounter_edicts_a";

export {
    modifier_ot_glacial_drift,
    modifier_ot_glacial_ice_path_frozen,
    modifier_ot_glacial_shattered,
    modifier_ot_glacial_skate,
    modifier_ot_gravity_drift,
    modifier_ot_gravity_sheared,
    modifier_ot_gravity_thinker,
    modifier_ot_gravity_well,
} from "./ot_encounter_edicts_c";

export {
    type EdictPackContext,
    applyEdictModifier,
    applyEncounterEdictModifier,
    applyUnitEliteEdictModifier,
    canPackAcceptUnitEdict,
    modifier_ot_astral_prism,
    modifier_ot_blood_debt_barrier,
    modifier_ot_blood_debt_debuff,
    modifier_ot_blood_ledger,
    modifier_ot_bullcharge_exposed,
    modifier_ot_bullcharge_motion,
    modifier_ot_cryo_brand,
    modifier_ot_cryo_chill,
    modifier_ot_cryo_frozen,
    modifier_ot_cryo_thaw_surge,
    modifier_ot_meteor_bullcharge,
    modifier_ot_mirror_exposed,
    modifier_ot_mirror_shield,
    modifier_ot_mirror_tether,
    modifier_ot_static_backfire_stun,
    modifier_ot_static_capacitor,
    purgeLingeringHeroEdictChildModifiers,
    resetEncounterEdictRoundState,
} from "./ot_encounter_edicts_b";
