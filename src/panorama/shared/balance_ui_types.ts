// Static Panorama balance & Body-Forge UI interfaces (`src/panorama/shared/balance_ui_types.ts`)

export interface BodyForgeStatAffixUiSpec {
    readonly id: OtBodyForgeStatId;
    readonly ord: number;
    readonly zhName: string;
    readonly shortZh: string;
    readonly defaultVal: string;
    readonly iconKey: string;
    readonly unit: string;
    readonly baseA: number;
    readonly isDefense: boolean;
    readonly capA?: number;
    readonly capA2?: number;
    readonly overflowTarget?: string;
    readonly overflowPerUnit?: number;
}

export interface BodyForgeLegendaryEffectUiSpec {
    readonly id: OtBodyForgeLegendaryId;
    readonly ord: number;
    readonly zhName: string;
    readonly shortZh: string;
    readonly iconKey: string;
    readonly unit: string;
    readonly val: number;
    readonly cap?: number;
    readonly defaultVal: string;
    readonly isDefense: boolean;
}
