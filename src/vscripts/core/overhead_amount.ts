/** Both VMs import item/ability modules; only Server emits native C++ overhead alerts (0 CustomGameEvent IPC, 0 XML labels). */
type Kind = "damage" | "spell" | "gold" | "heal" | "crit" | "poison";

export function showAmount(target: CDOTA_BaseNPC, kind: Kind, value: number): void {
    if (!IsServer() || value <= 0 || target === undefined || target.IsNull()) return;
    const rounded = math.floor(value + 0.5);
    if (rounded <= 0) return;
    let alertType: OverheadAlert;
    if (kind === "gold") {
        alertType = OverheadAlert.GOLD;
    } else if (kind === "heal") {
        alertType = OverheadAlert.HEAL;
    } else if (kind === "crit") {
        alertType = OverheadAlert.CRITICAL;
    } else if (kind === "spell") {
        alertType = OverheadAlert.BONUS_SPELL_DAMAGE;
    } else if (kind === "poison") {
        alertType = OverheadAlert.BONUS_POISON_DAMAGE;
    } else {
        alertType = OverheadAlert.DAMAGE;
    }
    SendOverheadEventMessage(undefined, alertType, target, rounded, undefined);
}
