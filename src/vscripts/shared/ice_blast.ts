const IS_SRV = typeof IsServer === "function" && IsServer();

export const ICE_BLAST_MOD_NAMES: Readonly<Record<string, true | undefined>> = {
    modifier_ice_blast: true,
    modifier_ancient_apparition_ice_blast: true,
    modifier_ot_skadi_ice_blast: true,
    modifier_ot_oh_aa_frostbite_curse: true,
};

const gIce = globalThis as unknown as {
    __otIceBlastActiveUntil?: number;
    __otIceBlastLoadedBefore?: boolean;
};
const isReload = IS_SRV && gIce.__otIceBlastLoadedBefore === true;
if (IS_SRV) gIce.__otIceBlastLoadedBefore = true;
// On cold boot start at 0 (no active freeze before SetModifierGainedFilter marks one);
// on mid-match script_reload use -1 so the first query seeds a safe 15s grace window.
let anyIceBlastActiveUntil = IS_SRV ? (isReload ? -1 : (gIce.__otIceBlastActiveUntil ?? 0)) : -1;

export function markIceBlastActive(untilGameTime: number): void {
    if (!IS_SRV) return;
    if (untilGameTime > anyIceBlastActiveUntil) {
        anyIceBlastActiveUntil = untilGameTime;
        gIce.__otIceBlastActiveUntil = untilGameTime;
    }
}

/** Partial Skadi reduction is handled by the modifier's normal heal properties.
 * Only a complete freeze should cancel the heal or deny all lifesteal. */
export function hasIceBlastHealBlock(unit: CDOTA_BaseNPC): boolean {
    if (IS_SRV && typeof GameRules !== "undefined" && GameRules !== undefined && typeof GameRules.GetGameTime === "function") {
        const now = GameRules.GetGameTime();
        if (anyIceBlastActiveUntil < 0) {
            anyIceBlastActiveUntil = math.max(gIce.__otIceBlastActiveUntil ?? 0, now + 15);
            gIce.__otIceBlastActiveUntil = anyIceBlastActiveUntil;
        }
        if (now > anyIceBlastActiveUntil) {
            return false;
        }
    }
    const blast = unit.FindModifierByName("modifier_ot_skadi_ice_blast") as
        | (CDOTA_Buff & { GetDisableHealing(): number })
        | undefined;
    if (blast !== undefined && !blast.IsNull() && blast.GetDisableHealing() === 1) return true;
    return unit.HasModifier("modifier_ice_blast") ||
        unit.HasModifier("modifier_ancient_apparition_ice_blast") ||
        unit.HasModifier("modifier_ot_oh_aa_frostbite_curse");
}
