/** Priority targets for the stored excess. The M30 courier also tells its
 * owner's M24 driver which of these targets inherited the native stacks. */
import { UnitFlag, UnitFlag2, hasUnitFlag, hasUnitFlag2 } from "../core/unit_state_soa";

export function isReserveTarget(
    unit: CDOTA_BaseNPC, idx: number, bossOrHero?: boolean, owner?: CDOTA_BaseNPC,
): boolean {
    if (idx <= 0 || unit.IsNull() || unit.IsBuilding()) return false;
    if (hasUnitFlag(idx, UnitFlag.IS_ENEMY_LEADER) ||
        hasUnitFlag2(idx, UnitFlag2.MIRAGE_CLONE) ||
        (bossOrHero ?? (hasUnitFlag(idx, UnitFlag.IS_CAPTAIN | UnitFlag.IS_HERO_CREEP |
            UnitFlag.IS_COMMANDER) || unit.IsRealHero() || unit.IsAncient()))) {
        return true;
    }
    if (owner === undefined) return false;
    const mark = unit.FindModifierByName("modifier_ot_mutator_o30_guillotine");
    return mark !== undefined && !mark.IsNull() && mark.GetCaster() === owner;
}
