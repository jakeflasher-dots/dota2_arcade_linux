/** Deterministic 31-bit Park-Miller Lehmer PRNG (`M = 2^31 - 1`, exact IEEE-754 integer products `<= 1.04e14 < 2^53`, zero allocations). */

import { reloadable } from "../lib/tstl-utils";

const RNG_MOD = 2147483647;
const RNG_MULT = 48271;
const RNG_SPAN = 2147483646;

function normalizeSeed(raw: number | undefined): number {
    if (raw === undefined || raw !== raw) {
        return 1;
    }
    const folded = Math.floor(Math.abs(raw)) % RNG_SPAN;
    return folded + 1;
}

/** Mixes `(baseSeed, domainSalt)` into an independent `[1, 2147483646]` Lehmer seed (`0` allocations, exact IEEE-754 integer math, nonlinear across `mod 2147483647`). */
export function deriveSubSeed(baseSeed: number, domainSalt: number): number {
    const a = normalizeSeed(baseSeed);
    const b = normalizeSeed(domainSalt);
    const cross = ((a % 3000017) * (b % 2999999)) % 2147483629;
    const s1 = (a * RNG_MULT + b * 40692 + cross) % 2147483629;
    const s2 = (s1 * RNG_MULT + b + cross) % RNG_MOD;
    return s2 > 0 ? s2 : 1;
}

@reloadable
export class SeededRng {
    private state: number;

    constructor(seed = 1) {
        this.state = normalizeSeed(seed);
    }

    public reseed(seed: number): void {
        this.state = normalizeSeed(seed);
    }

    public getState(): number {
        return this.state;
    }

    public nextFloat(): number {
        const next = (this.state * RNG_MULT) % RNG_MOD;
        this.state = next;
        return (next - 1) / RNG_SPAN;
    }

    public nextInt(min: number, max: number): number {
        const lo = Math.floor(min);
        const hi = Math.floor(max);
        if (hi <= lo) {
            return lo;
        }
        return lo + Math.floor(this.nextFloat() * (hi - lo + 1));
    }

    public pick<T>(arr: readonly T[]): T | undefined {
        const len = arr.length;
        if (len === 0) {
            return undefined;
        }
        return arr[this.nextInt(0, len - 1)];
    }

    public shuffle<T>(arr: T[]): T[] {
        for (let i = arr.length - 1; i > 0; i--) {
            const j = this.nextInt(0, i);
            const tmp = arr[i];
            arr[i] = arr[j];
            arr[j] = tmp;
        }
        return arr;
    }
}
