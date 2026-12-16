/** Read committed per-wearer values. A source is only an engine inflictor. */
import { UnitStateSoA, uEntIdx, type RelicPower } from "../core/unit_state_soa";
export type { RelicPower };
import { BOSS_RELIC_BY_ITEM } from "./boss_relics";
import { triadReductionPct } from "./relic_math";
import { clientCarrierModifier } from "./client_carrier_modifiers";

import type { BodyForgeKeystoneParams } from "../data/balance_types";

export const KS_FLAG_TRIAD_IMMUNITY = 1 << 0;
export const KS_FLAG_RUBICK_LEGACY = 1 << 2;
export const KS_FLAG_MANA_WARD = 1 << 3;
export const KS_FLAG_GIANT_TREAD = 1 << 4;
export const KS_FLAG_INTERLACED = 1 << 5;
export const KS_FLAG_ARMOR_VERDICT = 1 << 6;
export const KS_FLAG_ARCANE_STRIKE = 1 << 7;
export const KS_FLAG_FEATHERWARD = 1 << 8;

// These combat flags are part of the AI/OMG contract, independent of the
// catalog bitIndex. Pulse-only powers have no flag.
export const FLAGS: Readonly<Record<OtBodyForgeKeystoneId, number>> = {
    aegis_body: 0,
    featherward: KS_FLAG_FEATHERWARD,
    giant_tread: KS_FLAG_GIANT_TREAD,
    mana_ward: KS_FLAG_MANA_WARD,
    interlaced: KS_FLAG_INTERLACED,
    arcane_strike: KS_FLAG_ARCANE_STRIKE,
    armor_verdict: KS_FLAG_ARMOR_VERDICT,
    fury_body: 0,
    triad_immunity: KS_FLAG_TRIAD_IMMUNITY,
    rubick_legacy: KS_FLAG_RUBICK_LEGACY,
};

// Keep only live timed effects, never an entity search or a per-hit timer.
// Caster death leaves the victim's debuff alone until its expiry or stage end.
interface TimedEffects {
    active: Set<CDOTA_Buff>;
    references: Map<CDOTABaseAbility, number>;
    sources: Map<CDOTA_Buff, CDOTABaseAbility>;
    drain?: () => void;
}
const timers = (globalThis as { __otTimedRelicEffects?: TimedEffects }).__otTimedRelicEffects ??=
    { active: new Set<CDOTA_Buff>(), references: new Map<CDOTABaseAbility, number>(),
        sources: new Map<CDOTA_Buff, CDOTABaseAbility>() } as TimedEffects;
timers.references ??= new Map<CDOTABaseAbility, number>();
timers.sources ??= new Map<CDOTA_Buff, CDOTABaseAbility>();

export function hasTimedSource(source: CDOTABaseAbility): boolean {
    return timers.references.has(source);
}
export function trackTimedEffect(effect: CDOTA_Buff): void {
    if (!IsServer() || timers.active.has(effect)) return;
    timers.active.add(effect);
    // Detached items can report zero native references even while GetAbility
    // returns that item on a live debuff. Retain the actual handle through purge.
    const source = effect.GetAbility();
    if (source && !source.IsNull()) {
        timers.sources.set(effect, source);
        timers.references.set(source, (timers.references.get(source) ?? 0) + 1);
    }
}
export function endTimedEffect(effect: CDOTA_Buff): void {
    if (!IsServer()) return;
    timers.active.delete(effect);
    const source = timers.sources.get(effect);
    if (!source) return;
    timers.sources.delete(effect);
    const count = timers.references.get(source) ?? 0;
    if (count > 1) timers.references.set(source, count - 1);
    else {
        timers.references.delete(source);
        timers.drain?.();
    }
}
export function onTimedEffectEnded(callback: () => void): void {
    if (IsServer()) timers.drain = callback;
}
export function clearTimedEffects(): void {
    if (!IsServer() || timers.active.size === 0) return;
    const previous = timers.active;
    timers.active = new Set<CDOTA_Buff>();
    for (const effect of previous) {
        if (!effect.IsNull()) effect.Destroy();
        else endTimedEffect(effect);
    }
}

export function texture(id: string): string {
    const uri = BOSS_RELIC_BY_ITEM["item_ot_boss_" + id]?.texture;
    return uri ? "../" + uri.substring("s2r://panorama/images/".length, uri.length - "_png.vtex".length) : "";
}

export function equipped(unit: CDOTA_BaseNPC | undefined, id: OtBodyForgeKeystoneId): RelicPower | undefined {
    return worn(unit, id, true);
}

export function worn(unit: CDOTA_BaseNPC | undefined, id: OtBodyForgeKeystoneId, includeMuted = false): RelicPower | undefined {
    if (!unit || unit.IsNull()) return undefined;
    if (!includeMuted && typeof unit.IsMuted === "function" && unit.IsMuted()) return undefined;
    if (!IsServer()) {
        return (clientCarrierModifier(unit, id) as (CDOTA_Buff & { snapshot?: RelicPower }) | undefined)?.snapshot;
    }
    const binding = UnitStateSoA.relicBindings[uEntIdx(unit)];
    if (!binding || binding.wearer !== unit) return undefined;
    return binding.powers[id];
}

export function value(power: RelicPower | undefined, key: keyof BodyForgeKeystoneParams): number {
    return power?.values[key] ?? 0;
}

/** Freeze only after gear, role health, Forge and the mirror HP envelope
 * have settled. A fresh deployment owns a fresh binding. */
export function commitRelicPulses(unit: CDOTA_BaseNPC): void {
    if (!IsServer() || unit.IsNull()) return;
    const binding = UnitStateSoA.relicBindings[uEntIdx(unit)];
    if (binding?.wearer !== unit) return;
    const shield = binding.powers.aegis_body;
    const stomp = binding.powers.giant_tread;
    if ((!shield || shield.pulseShield !== undefined) && (!stomp || stomp.stompDamage !== undefined)) return;
    const maxHp = binding.pulseMaxHp ??= unit.GetMaxHealth();
    if (shield && shield.pulseShield === undefined) {
        shield.pulseShield = maxHp * value(shield, "shieldMaxHpPct") * 0.01 +
            value(shield, "shieldFlat");
    }
    if (!stomp?.source || stomp.source.IsNull() || stomp.stompDamage !== undefined) return;
    const pulse = unit.FindModifierByName("modifier_ot_keystone_giant_tread");
    if (!pulse || pulse.IsNull()) return;
    const str = binding.stompStrength ??= unit.IsRealHero() ? (unit as CDOTA_BaseNPC_Hero).GetStrength() : 0;
    stomp.stompDamage = (str * value(stomp, "strDmgPct") +
        maxHp * value(stomp, "maxHpDmgPct")) * 0.01;
    pulse.StartIntervalThink(value(stomp, "pulseIntervalSec"));
}

/** Apply one third of cycleDrPct to damage left after the base reduction.
 * Physical, magical and pure damage all receive the same reduction. */
export function triadReduction(item: RelicPower | undefined): number {
    if (!item) return 0;
    return triadReductionPct(value(item, "baseDrPct"), value(item, "cycleDrPct"));
}

const ignoredRuneCasts: Readonly<Record<string, true>> = {
    generic_hidden: true,
    attribute_bonus: true,
    default_attack: true,
    ability_capture: true,
    abyssal_underlord_portal_warp: true,
    twin_gate_portal_warp: true,
    lamp_use: true,
};

export function isRuneCast(name: string, ab?: CDOTABaseAbility): boolean {
    if (name === "" || ignoredRuneCasts[name] ||
        name.indexOf("item_") === 0 ||
        name.indexOf("ot_talent_") === 0 || name.indexOf("ot_keystone_") === 0 ||
        name.indexOf("ot_mut_helper_") === 0 || name.indexOf("special_bonus_") === 0 ||
        name.indexOf("ad_special_bonus_") === 0 || name.indexOf("plus_") === 0) return false;
    return !ab || ab.IsNull() || (!ab.IsItem() && (ab.GetManaCost(-1) > 0 || ab.GetCooldown(-1) > 0));
}
