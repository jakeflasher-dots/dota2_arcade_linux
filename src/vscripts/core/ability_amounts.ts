/** GetAbilityDamage and GetManaCost expose exact integers after quantization.
 * Keep exact authored flat ranks for AbilityDamage and learned attribute lookups. */
import { BASE_DAMAGE, LEARNED_ATTRIBUTE_RANKS } from "../shared/ability_amounts_generated";
import { OVERHAUL_NATIVE_PROJECTIONS } from "../shared/ability_projections_generated";

export function readAbilityDamage(ability: CDOTABaseAbility, name?: string): number {
    const reported = ability.GetAbilityDamage();
    const ranks = BASE_DAMAGE[name ?? ability.GetAbilityName()];
    if (ranks === undefined) return reported;
    const level = ability.GetLevel();
    if (level <= 0) return 0;
    const raw = ranks[math.min(level, ranks.length) - 1];
    return reported === math.floor(raw) ? raw : reported;
}

/** Direct native pass-through (all AbilityManaCost ranks are exact integers). Kept for external callers. */
export function readAbilityManaCost(ability: CDOTABaseAbility, level = -1): number {
    return ability.GetManaCost(level);
}

/** Build-commit only. Prefer exact source ranks when the ability is
 * unmodified. Keep signature and Sandbox changes from the active spell. */
export function learnedAttributeAmount(ability: CDOTABaseAbility, key: string): number {
    const name = ability.GetAbilityName();
    const ranks = LEARNED_ATTRIBUTE_RANKS[name]?.[key];
    if (!ranks) return ability.GetSpecialValueFor(key);
    const rank = ability.GetLevel() - 1;
    if (rank < 0) return 0;
    const amount = ranks[math.min(rank, ranks.length - 1)];
    if (name === "ot_morphling_morph_agi") {
        const adjusted = ability.GetSpecialValueFor(key);
        if (adjusted !== amount && adjusted !== OVERHAUL_NATIVE_PROJECTIONS[amount]) return adjusted;
    }
    return amount;
}
