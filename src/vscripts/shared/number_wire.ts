/** Server and client Lua only. KV transports narrow non-int32 values, and
 * the LuaJIT default conversion can omit significant digits. No per-hit work. */
export function numberText(value: number): string {
    if (value === 0) return "0";
    if (value !== value || math.abs(value) === math.huge) error("Nonfinite Tavern stat");
    if (math.floor(value) === value && math.abs(value) < 1e14) return tostring(value);
    const basic = tostring(value);
    if (tonumber(basic) === value) return basic;
    // LuaJIT defaults to 14 significant digits. Use the first representation
    // that round-trips, even for small negatives and exponent notation.
    const short = string.format("%.15g", value);
    if (tonumber(short) === value) return short;
    const medium = string.format("%.16g", value);
    if (tonumber(medium) === value) return medium;
    const full = string.format("%.17g", value);
    if (tonumber(full) !== value) error("Cannot transport Tavern stat");
    return full;
}

// Keep plain signed int32 values typed on CustomNetTables. Modifier
// AddCustomTransmitterData narrows numeric fields through float32, where all
// integers in [-16777216, 16777216] and all dyadic halves/quarters (.5, .25, .75)
// in [-4194304, 4194304] are 100% bit-exact and pass through with zero string
// tagging or table cloning. Only non-dyadic decimal fractions (e.g. potency
// fractions like 0.35) or out-of-range integers use the `~#` wire tag.
// Escape literal strings that also begin with the wire tag, including names
// supplied by players.
const TAG = "~#";
const TRANSMITTER_MAX_INT = 16777216;
const FLOAT32_QUARTER_MAX = 4194304;

function isExactFloat32(value: number): boolean {
    const absVal = math.abs(value);
    if (absVal <= TRANSMITTER_MAX_INT && math.floor(value) === value) return true;
    if (absVal <= FLOAT32_QUARTER_MAX) {
        const q = value * 4;
        if (math.floor(q) === q) return true;
    }
    return false;
}
function readTaggedNumber(text: string): number {
    // Lua tonumber also accepts whitespace and hexadecimal numerals.
    // The NetTable contract is a complete finite base-10 number.
    const [exponent] = string.find(text, "[eE]");
    const digits = exponent === undefined ? text : string.sub(text, 1, exponent - 1);
    if ((exponent !== undefined && string.find(string.sub(text, exponent), "^[eE][+-]?%d+$")[0] === undefined) ||
        (string.find(digits, "^[+-]?%d+%.?%d*$")[0] === undefined &&
            string.find(digits, "^[+-]?%.%d+$")[0] === undefined)) {
        error("Invalid numeric Tavern payload");
    }
    const restored = tonumber(text);
    if (restored === undefined || restored !== restored || math.abs(restored) === math.huge ||
        (restored === 0 && string.find(digits, "[1-9]")[0] !== undefined)) {
        error("Unrepresentable numeric Tavern payload");
    }
    return restored;
}

type WireTable = Record<string | number, unknown>;
function encodeTransform(input: unknown, inPlace: boolean): unknown {
    if (typeof input === "number") {
        if (isExactFloat32(input)) return input;
        return TAG + numberText(input);
    }
    if (typeof input === "string") {
        if (string.byte(input, 1) !== 126 || string.byte(input, 2) !== 35) return input;
        return TAG + input;
    }
    if (typeof input !== "object" || input === undefined) return input;
    const source = input as WireTable;
    if (inPlace) {
        for (const [k, child] of pairs(source)) {
            const replacement = encodeTransform(child, true);
            if (replacement !== child) source[k] = replacement;
        }
        return source;
    }
    let copy: WireTable | undefined;
    for (const [k, child] of pairs(source)) {
        const replacement = encodeTransform(child, false);
        if (replacement === child) continue;
        if (copy === undefined) {
            copy = {};
            for (const [key, value] of pairs(source)) copy[key] = value;
        }
        copy[k] = replacement;
    }
    return copy ?? source;
}

function decodeTransform(input: unknown): unknown {
    if (typeof input === "string") {
        if (string.byte(input, 1) !== 126 || string.byte(input, 2) !== 35) return input;
        const text = string.sub(input, 3);
        if (string.byte(text, 1) === 126 && string.byte(text, 2) === 35) return text;
        return readTaggedNumber(text);
    }
    if (typeof input !== "object" || input === undefined) return input;
    const source = input as WireTable;
    let copy: WireTable | undefined;
    for (const [k, child] of pairs(source)) {
        const replacement = decodeTransform(child);
        if (replacement === child) continue;
        if (copy === undefined) {
            copy = {};
            for (const [key, value] of pairs(source)) copy[key] = value;
        }
        copy[k] = replacement;
    }
    return copy ?? source;
}

/** Zero-allocation pass-through for exact int / half / quarter numbers and clean strings.
 * Tags only non-dyadic decimal fractions or integers outside float32 exact range. */
export function packNumbers<T>(obj: T): T {
    return encodeTransform(obj, false) as T;
}

/** In-place variant for freshly allocated, unshared NetTable payloads.
 * Eliminates table cloning and the second pairs() scan on periodic ticks. */
export function packNumbersInPlace<T>(obj: T): T {
    return encodeTransform(obj, true) as T;
}

/** Zero-allocation pass-through for exact int / half / quarter transmitter fields.
 * Tags only non-dyadic decimal fractions or integers outside [-16777216, 16777216]. */
export function packTransmitterNumbers<T>(obj: T): T {
    return encodeTransform(obj, false) as T;
}

/** Fast pass-through for raw numbers; decodes `~#` tagged strings only when encountered. */
export function unpackNumbers<T>(obj: T): T {
    return decodeTransform(obj) as T;
}
