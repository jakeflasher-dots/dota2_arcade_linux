import { BALANCE } from "../data/balance_generated";
import { numberText, packNumbers, packNumbersInPlace } from "../shared/number_wire";
export { numberText };

/** Apply the lossless codec without mutating borrowed or retained payloads. */
export function publishTable<
    N extends keyof CustomNetTableDeclarations,
    T extends CustomNetTableDeclarations[N],
    K extends keyof T,
>(name: N, key: K, value: T[K]): boolean {
    return CustomNetTables.SetTableValue<N, T, K>(name, key, packNumbers(value));
}

/** Apply the lossless codec in place on a fresh, unshared NetTable payload. */
export function publishTableOwned<
    N extends keyof CustomNetTableDeclarations,
    T extends CustomNetTableDeclarations[N],
    K extends keyof T,
>(name: N, key: K, value: T[K]): boolean {
    return CustomNetTables.SetTableValue<N, T, K>(name, key, packNumbersInPlace(value));
}

/** Bypass wire number packing for shards guaranteed to contain only small signed ints and safe strings. */
export function publishTableRaw<
    N extends keyof CustomNetTableDeclarations,
    T extends CustomNetTableDeclarations[N],
    K extends keyof T,
>(name: N, key: K, value: T[K]): boolean {
    return CustomNetTables.SetTableValue<N, T, K>(name, key, value);
}

// Finite authored grants such as 0.225/s are added in integer decimal
// units. Stay on the numeric fast path for ordinary integer gold deltas.
// Used on purchases and settlements, never as a damage or periodic filter.
function decimalParts(value: number): LuaMultiReturn<[number, number]> {
    if (math.floor(value) === value) return $multi(value, 0);
    let text = numberText(value);
    const e = text.indexOf("e");
    let exponent = 0;
    if (e >= 0) {
        exponent = tonumber(text.substring(e + 1))!;
        text = text.substring(0, e);
    }
    const point = text.indexOf(".");
    if (point >= 0) {
        exponent -= text.length - point - 1;
        text = text.substring(0, point) + text.substring(point + 1);
    }
    return $multi(tonumber(text)!, exponent);
}

const MAX_SAFE_INT = 9007199254740991;

function decimalFromParts(mantissa: number, exponent: number): number {
    return exponent === 0 ? mantissa : tonumber(string.format("%.0f", mantissa) + "e" + tostring(exponent))!;
}

export function addDecimal(a: number, b: number): number {
    if (a === 0 || b === 0 || (math.floor(a) === a && math.floor(b) === b)) return a + b;
    const [am, ae] = decimalParts(a);
    const [bm, be] = decimalParts(b);
    const exponent = math.min(ae, be);
    const left = am * math.pow(10, ae - exponent);
    const right = bm * math.pow(10, be - exponent);
    if (math.abs(left) + math.abs(right) > MAX_SAFE_INT) return a + b;
    return decimalFromParts(left + right, exponent);
}

export function divideDecimal(value: number, divisor: number): number {
    if (value === 0 || divisor === 1 || math.floor(value) === value) return value / divisor;
    const [mantissa, exponent] = decimalParts(value);
    let numerator = mantissa;
    let shift = exponent;
    let denominator = divisor;
    while (denominator > 1 && denominator % 10 === 0) {
        denominator /= 10;
        shift--;
    }
    while (denominator > 1 && denominator % 5 === 0) {
        denominator /= 5;
        numerator *= 2;
        shift--;
    }
    while (denominator > 1 && denominator % 2 === 0) {
        denominator /= 2;
        numerator *= 5;
        shift--;
    }
    if (denominator !== 1 || math.abs(numerator) > MAX_SAFE_INT) return value / divisor;
    return decimalFromParts(numerator, shift);
}

export function goldText(gold: number): string {
    return tostring(math.floor(gold));
}

/** Native gold is an integer projection. Never use it to replace the wallet. */
export function projectGold(gold: number): number {
    return math.max(0, math.min(BALANCE.economy.nativeGoldLimit, math.floor(gold)));
}

/** One rounding to the representable value for finite catalog products. */
export function multiplyDecimal(a: number, b: number): number {
    if (a === 0 || b === 0 || (math.floor(a) === a && math.floor(b) === b)) return a * b;
    const [am, ae] = decimalParts(a);
    const [bm, be] = decimalParts(b);
    const product = am * bm;
    return math.abs(product) <= MAX_SAFE_INT ? decimalFromParts(product, ae + be) : a * b;
}

/** Format server-preformatted Chinese display numbers: rounds to `maxDec`, strips trailing zeros, `-0 -> 0`. */
export function fmtServerDisp(n: number, maxDec = 1): string {
    if (n !== n || math.abs(n) === math.huge) return "0";
    if (math.abs(n) >= 1e12) return string.format("%.0f", n);
    const dec = maxDec > 0 ? math.min(6, math.floor(maxDec)) : 0;
    const scale = dec === 0 ? 1 : dec === 1 ? 10 : dec === 2 ? 100 : math.pow(10, dec);
    const sign = n < 0 ? -1 : 1;
    const mag = math.floor(math.abs(n) * scale + 0.5);
    if (mag === 0) return "0";
    if (dec === 0) return (sign < 0 ? "-" : "") + string.format("%.0f", mag);
    const whole = math.floor(mag / scale);
    const frac = mag - whole * scale;
    if (frac === 0) return (sign < 0 ? "-" : "") + string.format("%.0f", whole);
    let fracStr = string.format("%0" + tostring(dec) + ".0f", frac);
    let endIdx = fracStr.length;
    while (endIdx > 0 && string.byte(fracStr, endIdx) === 48) {
        endIdx--;
    }
    fracStr = string.sub(fracStr, 1, endIdx);
    return (sign < 0 ? "-" : "") + string.format("%.0f", whole) + "." + fracStr;
}
