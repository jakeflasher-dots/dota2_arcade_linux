/** Only the attribute-derived share is damped. All other spell
 * amplification is preserved. Attack packets never enter this path. */
import { ABILITY_ATTR_AMP_SHARE } from "../shared/attr_damage_scaling_generated";
export { ABILITY_ATTR_AMP_SHARE };


// Generated from combat.customItemPotencyConfig.damageAttrShare for both damage and tooltips.
export { ITEM_ATTR_POTENCY_SHARE } from "../shared/item_base_values_generated";

/**
 * Verified `win64/server.dll` C++ `0x400`/`0x1600` (`NO_SPELL_AMPLIFICATION` / `NO_DAMAGE_MULTIPLIERS`)
 * `inflictor = item` emitters whose packets skip C++ `(1.0 + sRaw)` Spell Amplification even though Valve's
 * `SetDamageFilter` never populates `ev.damage_flags`. `CombatDamageHub` uses `div = 1.0` for these so they
 * scale cleanly with `mItem` without being falsely divided by `(1.0 + sRaw)`.
 *
 * NOTE: `item_pyrrhic_cloak` (`flags = 0x10` without `0x400`) IS amplified by C++ `(1 + sRaw)` and MUST stay
 * omitted here; `item_bfury` physical cleave scales at its KV coefficient, before damage reaches this filter.
 */
export const ITEM_NO_CPP_SPELL_AMP: Readonly<Record<string, true | undefined>> = {
    item_blade_mail: true,
    item_iron_talon: true,
    item_force_field: true,
    item_rattlecage: true,
};

/**
 * Shared damped Spell Amplification multiplier for manual `NO_SPELL_AMPLIFICATION` / `applyBypassSpellDamage`
 * call sites such as OMG secondary casts and damage-over-time shockwaves.
 * Preserves signed non-attribute Spell Amp (including negative debuffs) while damping ONLY `sAttrFrac`.
 */
export function computeDampedSpellAmpMult(
    caster: CDOTA_BaseNPC,
    abilityName: string,
    sAttrFrac: number,
    shareOverride?: number,
): number {
    const sRaw = typeof caster.GetSpellAmplification === "function" ? caster.GetSpellAmplification(false) : 0;
    const w = shareOverride ?? ABILITY_ATTR_AMP_SHARE[abilityName] ?? 1.0;
    const damp = sAttrFrac > 0 && w < 1.0 ? (1.0 - w) * sAttrFrac : 0;
    return Math.max(0.05, 1.0 + sRaw - damp);
}
