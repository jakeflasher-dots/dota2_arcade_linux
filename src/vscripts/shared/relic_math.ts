/** Bulwark applies one third of the cycle reduction to the remaining damage. */
export function triadReductionPct(base: number, cycle: number): number {
    return base + (100 - base) * cycle / 300;
}
