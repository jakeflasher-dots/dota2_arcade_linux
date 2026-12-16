/** Static Pure-Data TypeScript interfaces for the Hero Ability Overhaul System (`0` Dota C++ globals). */

export type OverhaulValScalarOrArray = number | readonly number[];

export interface AbilityOverhaulSpec {
    readonly id: string;
    readonly heroNpc: string;
    readonly targetAbility: string;
    readonly runtimeAbility: string;
    readonly unlockLevel: number;
    readonly damageType: string;
    readonly titleZh: string;
    readonly descZh: string;
    readonly vals: Readonly<Record<string, OverhaulValScalarOrArray>>;
}

export interface CommanderBirthKitSpec {
    readonly uid: string;
    readonly innate0: string;
    readonly basic0: string;
    readonly basic1: string;
    readonly basic2: string;
    readonly ult0: string;
}
