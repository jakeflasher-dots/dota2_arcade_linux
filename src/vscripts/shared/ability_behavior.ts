/**
 * `@both` (Server + Client VM safe; zero top-level imports, zero allocations on fast path).
 *
 * Valve Dota 7.42 `CDOTABaseAbility::GetBehaviorInt()` overflows to `INT32_MIN` (`-2147483648` /
 * `0x80000000`) whenever any high behavior bit >= bit 31 is set (e.g. `INNATE_UI = 1 << 43`,
 * `CAN_SELF_CAST`, `ALT_CASTABLE`, `SHOW_IN_GUIDES`, `SKIP_FOR_KEYBINDS`, `FREE_DRAW_TARGETING`,
 * or 7.42 `storm_spirit_static_remnant`), wiping out all low-32 flags (`PASSIVE`, `POINT`,
 * `UNIT_TARGET`, `NO_TARGET`, `TOGGLE`, `AUTOCAST`, `HIDDEN`, `CHANNELLED`, etc.).
 *
 * Fast path: single int compare (`i !== -2147483648`) with zero allocations.
 * Overflow fallback: extracts the exact low 32 bits from `ab.GetBehavior()` (Lua number up to
 * `2^53` via `((raw % 4294967296) | 0)`, or `Uint64` via `string.sub(raw.ToHexString(), -8)`).
 */
export function getSafeBehaviorBits(ab: CDOTABaseAbility | undefined): number {
    if (ab === undefined || ab.IsNull()) return 0;
    if (typeof ab.GetBehaviorInt === "function") {
        const i: number = ab.GetBehaviorInt();
        if (i !== -2147483648) return i;
    }
    if (typeof ab.GetBehavior !== "function") return 0;
    const raw = ab.GetBehavior();
    if (typeof raw === "number") {
        return (raw % 4294967296) | 0;
    }
    const u64 = raw as Uint64 | undefined;
    if (u64 !== undefined && typeof u64.ToHexString === "function") {
        let hex = u64.ToHexString();
        if (string.sub(hex, 1, 2) === "0x" || string.sub(hex, 1, 2) === "0X") {
            hex = string.sub(hex, 3);
        }
        const lowHex = hex.length > 8 ? string.sub(hex, -8) : hex;
        return (tonumber(lowHex, 16) ?? 0) | 0;
    }
    return 0;
}
