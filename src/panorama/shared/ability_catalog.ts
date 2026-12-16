import {
    ABILITY_GOLD_FIELDS,
    BASE_DAMAGE,
    GENERATED_HERO_BIRTH_ABILITY_META,
    OMG_ABILITY_MAP,
    OVERHAUL_UI_RUNTIME_BY_TARGET,
} from "./hud_catalog";
import { cleanFloat32, goldText } from "./number_wire";
import { fmtDec2 } from "./ui_helpers";

export function resolveClientRuntimeAbilityName(ability: string): string {
    const base = ability.trim();
    return OVERHAUL_UI_RUNTIME_BY_TARGET[base]?.runtimeAbility || base;
}

export function birthDescription(ability: string): string {
    if (!GENERATED_HERO_BIRTH_ABILITY_META[ability]) return "";
    const key = `ot_birth_${ability}`;
    const text = $.Localize(`#${key}`);
    return text === key || text === `#${key}` ? "" : text.trim();
}

/** A reworked ability can change from passive to active, or change its slot type. */
export function resolveAbilityMeta(base: string, runtime = resolveClientRuntimeAbilityName(base)) {
    const live = runtime !== base ? GENERATED_HERO_BIRTH_ABILITY_META[runtime] : undefined;
    const curated = OMG_ABILITY_MAP[runtime] || OMG_ABILITY_MAP[base];
    const birth = GENERATED_HERO_BIRTH_ABILITY_META[base];
    const spec = live ?? curated ?? birth;
    return {
        cnName: live?.cnName ?? curated?.label ?? birth?.cnName ?? base,
        category: spec?.category ?? "BASIC",
        isPassive: spec ? spec.isPassive && !spec.isActiveInnate : undefined,
        compatMask: spec?.compatMask ?? birth?.compatMask ?? 0,
        roleTag: spec?.roleTag ?? "UNIVERSAL",
    };
}

export function abilityAmount(ability: string, key: string, value: number): string {
    return ABILITY_GOLD_FIELDS[ability]?.[key] ? goldText(value) : fmtDec2(value);
}

// Restore exact authored BASE_DAMAGE only when the native value equals its
// expected integer or float32 projection; preserve live overrides (e.g. signature).
function baseDamageAtRank(ability: string, rank: number, reported: number): number {
    const ranks = BASE_DAMAGE[ability];
    if (!ranks || rank < 0) return cleanFloat32(reported);
    const exact = ranks[Math.min(rank, ranks.length - 1)];
    return reported === exact || reported === Math.floor(exact) || reported === Math.fround(exact)
        ? exact
        : cleanFloat32(reported);
}

export function resolveAbilitySpecialValue(
    ability: string,
    key: string,
    rank: number,
    reported: number,
    freeOverride = false,
): number {
    if (key === "AbilityDamage") return baseDamageAtRank(ability, rank, reported);
    if ((key === "AbilityManaCost" || key === "AbilityManacost") && freeOverride) return 0;
    return cleanFloat32(reported);
}
