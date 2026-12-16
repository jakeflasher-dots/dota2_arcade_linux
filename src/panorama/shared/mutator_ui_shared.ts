import {
    GENERATED_COMPANION_TO_PARENT_MAP,
    GENERATED_PARENT_TO_COMPANIONS_MAP,
    HERO_TWIN_FAMILY_ABILITIES,
    LINKED_COMPANIONS,
} from "./hud_catalog";
import {
    getAbilityMutatorSpecById,
    resolveSharedCanonicalAbilityRoot,
    type OmgMutationVariantSpec,
} from "../../vscripts/shared/omg_mutation_shared";
import { escHtml } from "./ui_helpers";

const COMPANION_SUBTABLES: ReadonlyArray<Readonly<Record<string, readonly string[] | undefined>>> = [
    LINKED_COMPANIONS,
    HERO_TWIN_FAMILY_ABILITIES,
    GENERATED_PARENT_TO_COMPANIONS_MAP,
];

const locAbilityTokenCache: Record<string, string> = Object.create(null);

/**
 * Unified Panorama ability/item localization helper (`#DOTA_Tooltip_ability_*` / `#DOTA_Tooltip_Ability_*`).
 * Returns `""` when the token is unresolved (echoed back with leading `#` or raw `DOTA_Tooltip_...`).
 */
export function tryLocalizeAbilityToken(rawName: string, suffix = ""): string {
    const clean = (rawName || "").trim();
    if (!clean) return "";
    const cacheKey = suffix !== "" ? `${clean}\x01${suffix}` : clean;
    const cached = locAbilityTokenCache[cacheKey];
    if (cached !== undefined) return cached;
    const tail = suffix !== "" ? `_${suffix}` : "";
    const lowerKey = `DOTA_Tooltip_ability_${clean}${tail}`;
    const lowerTok = `#${lowerKey}`;
    const locLower = $.Localize(lowerTok);
    if (locLower && locLower !== lowerTok && locLower !== lowerKey && locLower.indexOf("#") !== 0) {
        locAbilityTokenCache[cacheKey] = locLower;
        return locLower;
    }
    const upperKey = `DOTA_Tooltip_Ability_${clean}${tail}`;
    const upperTok = `#${upperKey}`;
    const locUpper = $.Localize(upperTok);
    if (locUpper && locUpper !== upperTok && locUpper !== upperKey && locUpper.indexOf("#") !== 0) {
        locAbilityTokenCache[cacheKey] = locUpper;
        return locUpper;
    }
    locAbilityTokenCache[cacheKey] = "";
    return "";
}

export function resolveCanonicalParentAb(abName: string): string {
    if (!abName) return "";
    return GENERATED_COMPANION_TO_PARENT_MAP[abName] || resolveSharedCanonicalAbilityRoot(abName) || abName;
}

export function doesBoundAbilityMatchHovered(
    boundAb: string,
    hoveredAb: string,
    hoveredRoot: string,
): boolean {
    if (!boundAb || !hoveredAb) return false;
    if (boundAb === hoveredAb || boundAb === hoveredRoot) return true;
    const boundRoot = resolveCanonicalParentAb(boundAb);
    if (boundRoot === hoveredRoot) return true;
    for (let t = 0; t < COMPANION_SUBTABLES.length; t++) {
        const subTable = COMPANION_SUBTABLES[t];
        const list = subTable[boundAb] || (boundRoot !== boundAb ? subTable[boundRoot] : undefined);
        if (list && list.indexOf(hoveredAb) >= 0) return true;
    }
    return false;
}

/** Color the authored quantities without abbreviating mechanics, changing
 * their signs or stripping qualifiers such as duration and target type. */
export function formatNativeMutatorProseHtml(raw: string): string {
    return escHtml(raw.trim()).replace(
        /[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\s*(%|倍|秒|码|层|点|次|名|具|处|枚|金|张)/g,
        (text, unit: string) => `<font color='${unit === "%" || unit === "倍" ? "#E8C67A" : "#EFE7D6"}'><b>${text}</b></font>`,
    );
}

export function resolveMutatorMeta(mutatorId: string) {
    const spec = getAbilityMutatorSpecById(mutatorId);
    if (!spec) return null;
    return {
        spec, titleCn: spec.titleCn, summaryCn: spec.summaryCn,
        descCn: spec.descCn, headerDesc: "技能改造",
    };
}

export function formatConciseMutatorProseHtml(raw: string, mutId?: string): string {
    const sourceText = (raw || getAbilityMutatorSpecById(mutId)?.summaryCn || "").trim();
    if (!sourceText) return "";

    return `<font color='#D8CFC0'>${formatNativeMutatorProseHtml(sourceText)}</font>`;
}

export function normalizeMutatorProseForCompare(raw: string): string {
    // Decimal points and signs describe values. Ignore only presentation punctuation.
    return (raw || "").replace(/^[\u25c6\u2605]\s*/, "").replace(/[\s。；，、：:;!！]/g, "");
}

export function formatMutationDeltaHtml(variant: OmgMutationVariantSpec): string {
    const main = formatConciseMutatorProseHtml(variant.summaryCn);
    const detail = formatConciseMutatorProseHtml(variant.descCn);
    if (!detail || normalizeMutatorProseForCompare(variant.summaryCn) === normalizeMutatorProseForCompare(variant.descCn)) return main;
    return main ? main + "<br>" + detail : detail;
}
