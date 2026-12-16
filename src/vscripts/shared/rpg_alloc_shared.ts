/**
 * Pure `@both` (Server LuaJIT + Client VM) & Panorama V8 RPG base-stat & growth
 * allocation sanitizer, preset adapter, and hero-switch refund helper.
 *
 * Imports ONLY `RPG_ATTRIBUTES_GEN` from `./rpg_attributes_generated` (`0` server APIs,
 * `0` Panorama APIs, `0` Lua-only globals) so server sanitization and pregame HUD
 * preview stay 1:1 identical.
 */

import {
    RPG_ATTRIBUTES_GEN,
    type RpgAllocPoints,
    type RpgPool1StatKey,
    type RpgPool2StatKey,
    type RpgPresetSpec,
    type RpgStatKey,
} from "./rpg_attributes_generated";

export type RpgPrimaryAttrOverride = -1 | 0 | 1 | 2 | 3;

export interface RpgAllocRecord {
    primary_attr: RpgPrimaryAttrOverride;
    str: number;
    agi: number;
    int: number;
    atk: number;
    armor: number;
    ms: number;
    bat: number;
    hp: number;
    hp_regen: number;
    mp_regen: number;
    str_g: number;
    agi_g: number;
    int_g: number;
}

export const RPG_POOL1_KEYS: readonly RpgPool1StatKey[] = [
    "str",
    "agi",
    "int",
    "atk",
    "armor",
    "ms",
    "bat",
    "hp",
    "hp_regen",
    "mp_regen",
];

export const RPG_POOL2_KEYS: readonly RpgPool2StatKey[] = ["str_g", "agi_g", "int_g"];

export const RPG_ALL_STAT_KEYS: readonly RpgStatKey[] = [
    "str",
    "agi",
    "int",
    "atk",
    "armor",
    "ms",
    "bat",
    "hp",
    "hp_regen",
    "mp_regen",
    "str_g",
    "agi_g",
    "int_g",
];

function isFiniteNum(v: unknown): v is number {
    return typeof v === "number" && v - v === 0;
}

function clampPoint(v: unknown, maxPts: number, fallback: number): number {
    if (!isFiniteNum(v)) return fallback;
    const n = Math.floor(v);
    return Math.max(0, Math.min(maxPts, n));
}

export function isZeroStrHero(heroNpc: string): boolean {
    if (heroNpc === "") return false;
    const list = RPG_ATTRIBUTES_GEN.zeroStrHeroes;
    for (let i = 0; i < list.length; i++) {
        if (list[i] === heroNpc) return true;
    }
    return false;
}

export function isZeroManaHero(heroNpc: string): boolean {
    if (heroNpc === "") return false;
    const list = RPG_ATTRIBUTES_GEN.zeroManaHeroes;
    for (let i = 0; i < list.length; i++) {
        if (list[i] === heroNpc) return true;
    }
    return false;
}

export function getPool1Budget(heroNpc: string): number {
    return RPG_ATTRIBUTES_GEN.pool1Points + (isZeroStrHero(heroNpc) ? RPG_ATTRIBUTES_GEN.medusaPool1BonusPts : 0);
}

export function getPool2Budget(): number {
    return RPG_ATTRIBUTES_GEN.pool2Points;
}

export function sumRpgPool1(alloc: RpgAllocPoints): number {
    let total = 0;
    for (let i = 0; i < RPG_POOL1_KEYS.length; i++) {
        total += alloc[RPG_POOL1_KEYS[i]];
    }
    return total;
}

export function sumRpgPool2(alloc: RpgAllocPoints): number {
    let total = 0;
    for (let i = 0; i < RPG_POOL2_KEYS.length; i++) {
        total += alloc[RPG_POOL2_KEYS[i]];
    }
    return total;
}

export function isSameRpgPoints(a: Readonly<OtRpgAllocWire>, b: RpgAllocPoints): boolean {
    for (let i = 0; i < RPG_POOL1_KEYS.length; i++) {
        const k = RPG_POOL1_KEYS[i];
        if ((a[k] ?? -1) !== b[k]) return false;
    }
    for (let i = 0; i < RPG_POOL2_KEYS.length; i++) {
        const k = RPG_POOL2_KEYS[i];
        if ((a[k] ?? -1) !== b[k]) return false;
    }
    return true;
}

export function getDefaultRpgAlloc(heroNpc: string): RpgAllocRecord {
    const zeroMana = isZeroManaHero(heroNpc);
    if (isZeroStrHero(heroNpc)) {
        const md = RPG_ATTRIBUTES_GEN.medusaDefault;
        return {
            primary_attr: -1,
            str: md.str,
            agi: md.agi,
            int: md.int,
            atk: md.atk,
            armor: md.armor,
            ms: md.ms,
            bat: md.bat,
            hp: md.hp,
            hp_regen: md.hp_regen,
            mp_regen: zeroMana ? 0 : md.mp_regen,
            str_g: md.str_g,
            agi_g: md.agi_g,
            int_g: md.int_g,
        };
    }
    const p1 = RPG_ATTRIBUTES_GEN.pool1;
    const p2 = RPG_ATTRIBUTES_GEN.pool2;
    return {
        primary_attr: -1,
        str: p1.str.defaultPoints,
        agi: p1.agi.defaultPoints,
        int: p1.int.defaultPoints,
        atk: p1.atk.defaultPoints,
        armor: p1.armor.defaultPoints,
        ms: p1.ms.defaultPoints,
        bat: p1.bat.defaultPoints,
        hp: p1.hp.defaultPoints,
        hp_regen: p1.hp_regen.defaultPoints,
        mp_regen: zeroMana ? 0 : p1.mp_regen.defaultPoints,
        str_g: p2.str_g.defaultPoints,
        agi_g: p2.agi_g.defaultPoints,
        int_g: p2.int_g.defaultPoints,
    };
}

export function sanitizeRpgAlloc(
    raw: Readonly<OtRpgAllocWire> | null | undefined,
    heroNpc: string,
): RpgAllocRecord {
    const def = getDefaultRpgAlloc(heroNpc);
    if (raw === undefined || raw === null || typeof raw !== "object") {
        return def;
    }

    const rawRec = raw as Record<string, unknown>;
    const rawPrimary = rawRec.primary_attr;
    const primaryAttr: RpgPrimaryAttrOverride =
        rawPrimary === 0 || rawPrimary === 1 || rawPrimary === 2 || rawPrimary === 3 ? rawPrimary : -1;

    let hasAnyP1 = false;
    for (let i = 0; i < RPG_POOL1_KEYS.length; i++) {
        if (isFiniteNum(rawRec[RPG_POOL1_KEYS[i]])) {
            hasAnyP1 = true;
            break;
        }
    }
    let hasAnyP2 = false;
    for (let i = 0; i < RPG_POOL2_KEYS.length; i++) {
        if (isFiniteNum(rawRec[RPG_POOL2_KEYS[i]])) {
            hasAnyP2 = true;
            break;
        }
    }

    const p1Cfg = RPG_ATTRIBUTES_GEN.pool1;
    const p2Cfg = RPG_ATTRIBUTES_GEN.pool2;
    const zeroStr = isZeroStrHero(heroNpc);
    const zeroMana = isZeroManaHero(heroNpc);

    const out: RpgAllocRecord = {
        primary_attr: zeroStr && primaryAttr === 0 ? -1 : primaryAttr,
        str: hasAnyP1 ? clampPoint(rawRec.str, p1Cfg.str.maxPoints, 0) : def.str,
        agi: hasAnyP1 ? clampPoint(rawRec.agi, p1Cfg.agi.maxPoints, 0) : def.agi,
        int: hasAnyP1 ? clampPoint(rawRec.int, p1Cfg.int.maxPoints, 0) : def.int,
        atk: hasAnyP1 ? clampPoint(rawRec.atk, p1Cfg.atk.maxPoints, 0) : def.atk,
        armor: hasAnyP1 ? clampPoint(rawRec.armor, p1Cfg.armor.maxPoints, 0) : def.armor,
        ms: hasAnyP1 ? clampPoint(rawRec.ms, p1Cfg.ms.maxPoints, 0) : def.ms,
        bat: hasAnyP1 ? clampPoint(rawRec.bat, p1Cfg.bat.maxPoints, 0) : def.bat,
        hp: hasAnyP1 ? clampPoint(rawRec.hp, p1Cfg.hp.maxPoints, 0) : def.hp,
        hp_regen: hasAnyP1 ? clampPoint(rawRec.hp_regen, p1Cfg.hp_regen.maxPoints, 0) : def.hp_regen,
        mp_regen: hasAnyP1 ? clampPoint(rawRec.mp_regen, p1Cfg.mp_regen.maxPoints, 0) : def.mp_regen,
        str_g: hasAnyP2 ? clampPoint(rawRec.str_g, p2Cfg.str_g.maxPoints, 0) : def.str_g,
        agi_g: hasAnyP2 ? clampPoint(rawRec.agi_g, p2Cfg.agi_g.maxPoints, 0) : def.agi_g,
        int_g: hasAnyP2 ? clampPoint(rawRec.int_g, p2Cfg.int_g.maxPoints, 0) : def.int_g,
    };

    if (zeroStr) {
        out.str = 0;
        out.str_g = 0;
    }
    if (zeroMana) {
        out.mp_regen = 0;
    }

    const p1Budget = getPool1Budget(heroNpc);
    const p1Sum = sumRpgPool1(out);
    if (p1Sum > p1Budget) {
        let excess = p1Sum - p1Budget;
        for (let i = RPG_POOL1_KEYS.length - 1; i >= 0 && excess > 0; i--) {
            const k = RPG_POOL1_KEYS[i];
            const cut = Math.min(out[k], excess);
            out[k] -= cut;
            excess -= cut;
        }
    }

    const p2Budget = getPool2Budget();
    const p2Sum = sumRpgPool2(out);
    if (p2Sum > p2Budget) {
        let excess = p2Sum - p2Budget;
        for (let i = RPG_POOL2_KEYS.length - 1; i >= 0 && excess > 0; i--) {
            const k = RPG_POOL2_KEYS[i];
            const cut = Math.min(out[k], excess);
            out[k] -= cut;
            excess -= cut;
        }
    }

    return out;
}

function redistributePoints<K extends RpgPool1StatKey | RpgPool2StatKey>(
    out: RpgAllocRecord,
    order: readonly K[],
    caps: Readonly<Record<K, { readonly maxPoints: number }>>,
    amount: number,
    zeroStr: boolean,
    zeroMana: boolean,
): void {
    let rem = amount;
    for (let i = 0; i < order.length && rem > 0; i++) {
        const k = order[i];
        if (zeroStr && (k === "str" || k === "str_g")) continue;
        if (zeroMana && k === "mp_regen") continue;
        const room = caps[k].maxPoints - out[k];
        if (room > 0) {
            const add = Math.min(room, rem);
            out[k] += add;
            rem -= add;
        }
    }
}

export function adaptRpgPresetForHero(preset: RpgPresetSpec, heroNpc: string): RpgAllocRecord {
    const zeroStr = isZeroStrHero(heroNpc);
    const zeroMana = isZeroManaHero(heroNpc);
    const prim: RpgPrimaryAttrOverride = zeroStr && preset.primaryAttr === 0 ? -1 : preset.primaryAttr;
    if (zeroStr && preset.useZeroStrDefault === true) {
        const md = RPG_ATTRIBUTES_GEN.medusaDefault;
        return sanitizeRpgAlloc(
            {
                primary_attr: prim,
                str: md.str,
                agi: md.agi,
                int: md.int,
                atk: md.atk,
                armor: md.armor,
                ms: md.ms,
                bat: md.bat,
                hp: md.hp,
                hp_regen: md.hp_regen,
                mp_regen: zeroMana ? 0 : md.mp_regen,
                str_g: md.str_g,
                agi_g: md.agi_g,
                int_g: md.int_g,
            },
            heroNpc,
        );
    }
    const out: RpgAllocRecord = {
        primary_attr: prim,
        str: zeroStr ? 0 : preset.str,
        agi: preset.agi,
        int: preset.int,
        atk: preset.atk,
        armor: preset.armor,
        ms: preset.ms,
        bat: preset.bat,
        hp: preset.hp,
        hp_regen: preset.hp_regen,
        mp_regen: zeroMana ? 0 : preset.mp_regen,
        str_g: zeroStr ? 0 : preset.str_g,
        agi_g: preset.agi_g,
        int_g: preset.int_g,
    };
    if (zeroStr) {
        const rem1 = getPool1Budget(heroNpc) - sumRpgPool1(out);
        if (rem1 > 0) {
            redistributePoints(
                out,
                RPG_ATTRIBUTES_GEN.zeroStrPool1RefundOrder,
                RPG_ATTRIBUTES_GEN.pool1,
                rem1,
                zeroStr,
                zeroMana,
            );
        }
        const rem2 = getPool2Budget() - sumRpgPool2(out);
        if (rem2 > 0) {
            redistributePoints(
                out,
                RPG_ATTRIBUTES_GEN.zeroStrPool2RefundOrder,
                RPG_ATTRIBUTES_GEN.pool2,
                rem2,
                zeroStr,
                zeroMana,
            );
        }
    }
    if (zeroMana) {
        const rem1 = getPool1Budget(heroNpc) - sumRpgPool1(out);
        if (rem1 > 0) {
            redistributePoints(
                out,
                RPG_ATTRIBUTES_GEN.zeroManaPool1RefundOrder,
                RPG_ATTRIBUTES_GEN.pool1,
                rem1,
                zeroStr,
                zeroMana,
            );
        }
    }
    return sanitizeRpgAlloc(out, heroNpc);
}

export function adaptRpgAllocForHeroSwitch(
    current: Readonly<OtRpgAllocWire> | null | undefined,
    prevHeroNpc: string,
    nextHeroNpc: string,
): RpgAllocRecord {
    if (current === undefined || current === null) {
        return getDefaultRpgAlloc(nextHeroNpc);
    }
    const prevZeroStr = isZeroStrHero(prevHeroNpc);
    const nextZeroStr = isZeroStrHero(nextHeroNpc);
    const nextZeroMana = isZeroManaHero(nextHeroNpc);
    if (prevZeroStr !== nextZeroStr) {
        const prevDefault = getDefaultRpgAlloc(prevHeroNpc);
        if (isSameRpgPoints(current, prevDefault)) {
            const nextDefault = getDefaultRpgAlloc(nextHeroNpc);
            const pa = current.primary_attr;
            if ((pa === 0 && !nextZeroStr) || pa === 1 || pa === 2 || pa === 3) {
                nextDefault.primary_attr = pa;
            }
            if (nextZeroMana) {
                nextDefault.mp_regen = 0;
            }
            return sanitizeRpgAlloc(nextDefault, nextHeroNpc);
        }
    }
    const prevSan = sanitizeRpgAlloc(current, prevHeroNpc);
    const out = sanitizeRpgAlloc(current, nextHeroNpc);
    if (nextZeroStr && !prevZeroStr) {
        const prevP1 = sumRpgPool1(prevSan);
        const bonus = prevP1 >= getPool1Budget(prevHeroNpc) ? RPG_ATTRIBUTES_GEN.medusaPool1BonusPts : 0;
        const room1 = Math.max(0, getPool1Budget(nextHeroNpc) - sumRpgPool1(out));
        const p1Add = Math.min(prevSan.str + bonus, room1);
        if (p1Add > 0) {
            redistributePoints(
                out,
                RPG_ATTRIBUTES_GEN.zeroStrPool1RefundOrder,
                RPG_ATTRIBUTES_GEN.pool1,
                p1Add,
                nextZeroStr,
                nextZeroMana,
            );
        }
        const room2 = Math.max(0, getPool2Budget() - sumRpgPool2(out));
        const p2Add = Math.min(prevSan.str_g, room2);
        if (p2Add > 0) {
            redistributePoints(
                out,
                RPG_ATTRIBUTES_GEN.zeroStrPool2RefundOrder,
                RPG_ATTRIBUTES_GEN.pool2,
                p2Add,
                nextZeroStr,
                nextZeroMana,
            );
        }
    }
    if (nextZeroMana && prevSan.mp_regen > 0) {
        const room1 = Math.max(0, getPool1Budget(nextHeroNpc) - sumRpgPool1(out));
        const add1 = Math.min(prevSan.mp_regen, room1);
        if (add1 > 0) {
            redistributePoints(
                out,
                RPG_ATTRIBUTES_GEN.zeroManaPool1RefundOrder,
                RPG_ATTRIBUTES_GEN.pool1,
                add1,
                nextZeroStr,
                nextZeroMana,
            );
        }
    }
    return sanitizeRpgAlloc(out, nextHeroNpc);
}

export function toRpgAllocWire(alloc: RpgAllocRecord): Required<OtRpgAllocWire> {
    return {
        primary_attr: alloc.primary_attr,
        str: alloc.str,
        agi: alloc.agi,
        int: alloc.int,
        atk: alloc.atk,
        armor: alloc.armor,
        ms: alloc.ms,
        bat: alloc.bat,
        hp: alloc.hp,
        hp_regen: alloc.hp_regen,
        mp_regen: alloc.mp_regen,
        str_g: alloc.str_g,
        agi_g: alloc.agi_g,
        int_g: alloc.int_g,
    };
}
