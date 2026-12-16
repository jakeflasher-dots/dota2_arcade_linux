/**
 * O(1) event-driven RPG all-base-stats & per-level attribute growth distributor.
 * Applies directly via native C++ `SetBase*` + `SetPrimaryAttribute` on spawn,
 * level-up, clone/Mirage creation, prep baseline restore, and bookmark load
 * (`0` modifiers, `0` per-tick polling).
 */

import { COMMANDER_BY_HERO } from "../data/commanders_generated";
import { RPG_ATTRIBUTES_GEN } from "../shared/rpg_attributes_generated";
import {
    adaptRpgAllocForHeroSwitch,
    getDefaultRpgAlloc,
    getPool1Budget,
    getPool2Budget,
    isZeroManaHero,
    isZeroStrHero,
    sanitizeRpgAlloc,
} from "../shared/rpg_alloc_shared";
import { invalidateCachedUnitHull } from "../units/ai/iaus_core";
import { getRuntimeHost } from "./combat_runtime_host";

export {
    adaptRpgAllocForHeroSwitch,
    getDefaultRpgAlloc,
    getPool1Budget,
    getPool2Budget,
    isZeroManaHero,
    isZeroStrHero,
    sanitizeRpgAlloc,
};

export interface ResolvedRpgStats {
    readonly primaryAttr: number;
    readonly baseStr: number;
    readonly baseAgi: number;
    readonly baseInt: number;
    readonly baseAtkMin: number;
    readonly baseAtkMax: number;
    readonly baseArmor: number;
    readonly baseMs: number;
    readonly baseBat: number;
    readonly baseHp: number;
    readonly baseHpRegen: number;
    readonly baseMpRegen: number;
    readonly strGrowth: number;
    readonly agiGrowth: number;
    readonly intGrowth: number;
    readonly isZeroStr: boolean;
}

function resolveNativePrimaryAttribute(heroNpc: string): Attributes | undefined {
    const pa = COMMANDER_BY_HERO[heroNpc]?.primaryAttr;
    if (pa === "STR") return Attributes.STRENGTH;
    if (pa === "AGI") return Attributes.AGILITY;
    if (pa === "INT") return Attributes.INTELLECT;
    if (pa === "ALL") return Attributes.ALL;
    return undefined;
}

export function resolveRpgComputedStats(heroNpc: string, alloc?: OtRpgAllocWire): ResolvedRpgStats {
    const a = sanitizeRpgAlloc(alloc, heroNpc);
    const p1 = RPG_ATTRIBUTES_GEN.pool1;
    const p2 = RPG_ATTRIBUTES_GEN.pool2;
    const zeroStr = isZeroStrHero(heroNpc);

    const baseAtkMin = p1.atk.floor + a.atk * p1.atk.step;
    const baseAtkMax = baseAtkMin + (p1.atk.spread ?? 0);
    const rawBat = p1.bat.floor + a.bat * p1.bat.step;
    const baseBat = math.floor(rawBat * 100 + 0.5) / 100;

    return {
        primaryAttr: a.primary_attr,
        baseStr: zeroStr ? 0 : p1.str.floor + a.str * p1.str.step,
        baseAgi: p1.agi.floor + a.agi * p1.agi.step,
        baseInt: p1.int.floor + a.int * p1.int.step,
        baseAtkMin,
        baseAtkMax,
        baseArmor: p1.armor.floor + a.armor * p1.armor.step,
        baseMs: p1.ms.floor + a.ms * p1.ms.step,
        baseBat,
        baseHp: p1.hp.floor + a.hp * p1.hp.step,
        baseHpRegen: p1.hp_regen.floor + a.hp_regen * p1.hp_regen.step,
        baseMpRegen: p1.mp_regen.floor + a.mp_regen * p1.mp_regen.step,
        strGrowth: zeroStr ? 0 : p2.str_g.floor + a.str_g * p2.str_g.step,
        agiGrowth: p2.agi_g.floor + a.agi_g * p2.agi_g.step,
        intGrowth: p2.int_g.floor + a.int_g * p2.int_g.step,
        isZeroStr: zeroStr,
    };
}

export function getActiveCommanderRpgAlloc(): OtRpgAllocWire | undefined {
    const host = getRuntimeHost();
    return host !== undefined ? (host.getSelectedRpgAlloc() as OtRpgAllocWire | undefined) : undefined;
}

/**
 * Absolute idempotent attribute setter (`base + (lv - 1) * growth`).
 * NEVER uses relative `ModifyBase*` so multi-level jumps and reloads stay exact.
 */
export function syncCommanderRpgLevelAttributes(
    hero: CDOTA_BaseNPC_Hero | undefined,
    alloc: OtRpgAllocWire | undefined,
    level?: number,
): void {
    if (!IsServer() || !RPG_ATTRIBUTES_GEN.enabled || hero === undefined || hero.IsNull()) {
        return;
    }
    const stats = resolveRpgComputedStats(hero.GetUnitName(), alloc);
    const lvOffset = math.max(0, math.floor(level ?? hero.GetLevel()) - 1);
    hero.SetBaseStrength(stats.isZeroStr ? 0 : stats.baseStr + lvOffset * stats.strGrowth);
    hero.SetBaseAgility(stats.baseAgi + lvOffset * stats.agiGrowth);
    hero.SetBaseIntellect(stats.baseInt + lvOffset * stats.intGrowth);
    hero.CalculateStatBonus(true);
}

/**
 * Applies all O(1) native C++ RPG chassis & primary-attribute setters and
 * syncs level-scaled Base STR/AGI/INT + IAUS static move-speed cache.
 */
export function applyCommanderRpgBaseStats(
    hero: CDOTA_BaseNPC_Hero | undefined,
    alloc: OtRpgAllocWire | undefined,
): void {
    if (!IsServer() || !RPG_ATTRIBUTES_GEN.enabled || hero === undefined || hero.IsNull()) {
        return;
    }
    const heroNpc = hero.GetUnitName();
    const stats = resolveRpgComputedStats(heroNpc, alloc);

    const targetPrimary =
        stats.primaryAttr >= 0 && stats.primaryAttr <= 3
            ? (stats.primaryAttr as Attributes)
            : resolveNativePrimaryAttribute(heroNpc);
    if (targetPrimary !== undefined && hero.GetPrimaryAttribute() !== targetPrimary) {
        hero.SetPrimaryAttribute(targetPrimary);
    }

    hero.SetBaseMaxHealth(stats.baseHp);
    hero.SetBaseDamageMin(stats.baseAtkMin);
    hero.SetBaseDamageMax(stats.baseAtkMax);
    hero.SetPhysicalArmorBaseValue(stats.baseArmor);
    hero.SetBaseMoveSpeed(stats.baseMs);
    invalidateCachedUnitHull(hero.entindex() as number);
    hero.SetBaseAttackTime(stats.baseBat);
    hero.SetBaseHealthRegen(stats.baseHpRegen);
    hero.SetBaseManaRegen(stats.baseMpRegen);

    syncCommanderRpgLevelAttributes(hero, alloc, hero.GetLevel());
}
