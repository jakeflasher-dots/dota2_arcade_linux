/** Type-specific native representability bounds. Preserve logical values until
 * the engine boundary and reject unsafe narrowing before mutating live state. */
export const NATIVE_HEALTH_FLOAT32_MAX = 2147483520;
export const NATIVE_FLOAT32_EXACT_INT_MAX = 16777216;
const NATIVE_FLOAT32_MAX = 3.402823466e38;

function isFiniteNumber(value: number): boolean {
    return typeof value === "number" && value - value === 0;
}

export function validateLogicalAmount(value: number, field: string): number {
    if (!isFiniteNumber(value)) throw new Error("Nonfinite " + field + " = " + value);
    return value;
}

export function validateNativeInt32(value: number, field: string): number {
    if (!(isFiniteNumber(value) && value >= -2147483648 && value <= 2147483647)) {
        throw new Error("Unrepresentable int32 " + field + " = " + value);
    }
    return value;
}

export function validateNativeFloat32(value: number, field: string): number {
    if (!(isFiniteNumber(value) && value >= -NATIVE_FLOAT32_MAX && value <= NATIVE_FLOAT32_MAX)) {
        throw new Error("Unrepresentable float32 " + field + " = " + value);
    }
    return value;
}

export function validateProjectedHealth(value: number, field: string): number {
    if (!(isFiniteNumber(value) && value >= 0 && value <= NATIVE_HEALTH_FLOAT32_MAX)) {
        throw new Error("Unrepresentable health " + field + " = " + value);
    }
    return value;
}

export function validateProjectedAttack(value: number, field: string): number {
    if (!(isFiniteNumber(value) && value >= 0 && value <= 2147483647)) {
        throw new Error("Unrepresentable attack " + field + " = " + value);
    }
    return value;
}

export function validateNativeMana(value: number, field: string): number {
    if (!(isFiniteNumber(value) && value >= 0 && value <= NATIVE_FLOAT32_MAX)) {
        throw new Error("Unrepresentable mana " + field + " = " + value);
    }
    return value;
}

/** Preserve the logical value until the engine boundary. Fail before a
 * signed native health or attack field can wrap into a negative value. */
export function requireNativeStat(value: number, field: string): number {
    if (!(isFiniteNumber(value) && value >= 0 && value <= 2147483647)) {
        throw new Error("Unrepresentable " + field + " = " + value);
    }
    return value;
}

/** Enforce percentage thresholds using the actual resource ratio. The
 * native percentage accessor may be an integer even for a fractional ratio. */
export function healthPercent(unit: CDOTA_BaseNPC): number {
    const max = unit.GetMaxHealth();
    return max > 0 ? unit.GetHealth() * 100 / max : 0;
}

export function manaPercent(unit: CDOTA_BaseNPC, noPool: number): number {
    const max = unit.GetMaxMana();
    return max > 0 ? unit.GetMana() * 100 / max : noPool;
}
