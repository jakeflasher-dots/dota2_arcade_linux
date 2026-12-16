/** Reject partial parses and underflow instead of treating a small stat as zero. */
export function parseStatNumber(raw: string): number | undefined {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) return undefined;
    const n = Number(raw);
    if (!Number.isFinite(n) || (n === 0 && /[1-9]/.test(raw.split(/[eE]/, 1)[0]))) return undefined;
    return n;
}

/** Shards written via `publishTableRaw` (raw native numbers + safe authored strings, never `~#` wire tags). */
export function isRawIntNetTableKey(tableName: string, keyName: string): boolean {
    if (tableName === "ot_omg") return keyName === "current" || keyName === "savant";
    if (tableName === "ot_timewarp") return keyName === "current";
    if (tableName === "ot_relics") return keyName === "commander";
    if (tableName === "ot_state") return keyName === "combat_tick";
    if (tableName === "ot_combat_stats") return keyName === "live";
    return false;
}

function decodeTaggedString(input: string): string | number {
    const text = input.substring(2);
    if (text.length >= 2 && text.charCodeAt(0) === 126 && text.charCodeAt(1) === 35) return text;
    const result = parseStatNumber(text);
    if (result === undefined) throw new Error("Invalid Tavern stat");
    return result;
}

/** In-place inverse of the server's signed-int32 and tagged round-trip text encoding (`readTable`, `subNetTable`). */
export function readNumbersInPlace<T>(input: T): T {
    if (typeof input === "string") {
        if (input.length >= 2 && input.charCodeAt(0) === 126 && input.charCodeAt(1) === 35) {
            return decodeTaggedString(input) as T;
        }
        return input;
    }
    if (input === null || typeof input !== "object") return input;
    const obj = input as Record<string, unknown>;
    for (const key in obj) {
        const child = obj[key];
        const value = readNumbersInPlace(child);
        if (value !== child) obj[key] = value;
    }
    return input;
}

export function readTable<
    N extends keyof CustomNetTableDeclarations,
    T extends CustomNetTableDeclarations[N],
    K extends keyof T,
>(name: N, key: K): NetworkedData<T[K]> | null {
    const raw = CustomNetTables.GetTableValue<N, T, K>(name, key);
    if (!raw || isRawIntNetTableKey(name as string, key as string)) return raw;
    return readNumbersInPlace(raw);
}

/** Whole-integer vanilla gold formatter for every HUD surface. */
export function goldText(gold: number): string {
    return String(Math.floor(gold));
}

/** Strip exact C++ float32-to-float64 promotion noise losslessly.
 * Never alters exact short decimals or applies multi-ULP rounding tolerances. */
export function cleanFloat32(value: number): number {
    if (!Number.isFinite(value) || value === 0 || Number.isInteger(value) || Math.abs(value) >= 16777216) return value;
    if (Math.fround(value) !== value) return value;
    const s = Math.abs(value).toString();
    const mant = s.split("e")[0].replace(".", "").replace(/^0+/, "").replace(/0+$/, "");
    if (mant.length <= 10) return value;
    for (let p = 1; p <= 8; p++) {
        const cand = Number(value.toPrecision(p));
        if (Math.fround(cand) === value) return cand;
    }
    return value;
}

/** Strip C++ float32-to-float64 promotion and multi-ULP float32 arithmetic noise
 * ONLY for C++ engine-read fields (e.g. GetHealthRegen, GetPhysicalArmorValue,
 * GetMaxMana, GetCooldown, GetCastRange). Never use on authoritative server float64 values. */
export function cleanEngineFloat32(value: number): number {
    if (!Number.isFinite(value) || value === 0 || Number.isInteger(value) || Math.abs(value) >= 16777216) return value;
    const isF32 = Math.fround(value) === value;
    const isF32Pct = !isF32 && Math.fround(value / 100) * 100 === value;
    if (!isF32 && !isF32Pct) return value;
    const s = Math.abs(value).toString();
    const mant = s.split("e")[0].replace(".", "").replace(/^0+/, "").replace(/0+$/, "");
    if (mant.length <= 10) return value;
    const tol = Math.abs(value) * 2e-6;
    for (let p = 1; p <= 5; p++) {
        const cand = Number(value.toPrecision(p));
        if (Math.abs(cand - value) <= tol) return cand;
    }
    if (isF32) {
        for (let p = 1; p <= 8; p++) {
            const cand = Number(value.toPrecision(p));
            if (Math.fround(cand) === value) return cand;
        }
    }
    return value;
}
