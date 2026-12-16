/**
 * `@both` (Server VM + Client Modifier VM) & Panorama V8 pure-TypeScript F5 Attribute -> Spell Amp & Item Potency
 * evaluation math (`src/vscripts/shared/attr_damage_scaling_shared.ts`).
 *
 * The ledger and HUD use the same normalized inputs and the original F5 curves.
 * No VM-specific globals, engine queries or display rounding.
 */

import {
    ATTR_ITEM_POTENCY_CURVE_GEN,
    ATTR_SCALING_WEIGHTS_GEN,
    ATTR_SPELL_AMP_CURVE_GEN,
    TEMP_ATTR_SCALING_GEN,
    type AttrRationalCurveCfg,
    type AttrScalingWeightsCfg,
    type TempAttrScalingCfg,
} from "./attr_damage_scaling_generated";

export {
    ATTR_ITEM_POTENCY_CURVE_GEN,
    ATTR_SCALING_WEIGHTS_GEN,
    ATTR_SPELL_AMP_CURVE_GEN,
    TEMP_ATTR_SCALING_GEN,
    type AttrRationalCurveCfg,
    type AttrScalingWeightsCfg,
    type TempAttrScalingCfg,
};

/**
 * Computes effective attribute `A_eff` across `0=STR`, `1=AGI`, `2=INT`, and `3=ALL` (Universal) heroes:
 * - Standard hero: `prim * A_prim + off * (A_off1 + A_off2)` (`1.00 * prim + 0.35 * (off1 + off2)`)
 * - Universal hero: `univ * (STR + AGI + INT)` (`0.62 * (STR + AGI + INT)`)
 */
export function computeHeroEffectiveAttr(
    primaryAttrIdx: number,
    strVal: number,
    agiVal: number,
    intVal: number,
    weights?: AttrScalingWeightsCfg,
): number {
    const w = weights ?? ATTR_SCALING_WEIGHTS_GEN;
    const s = strVal > 0 ? strVal : 0;
    const a = agiVal > 0 ? agiVal : 0;
    const i = intVal > 0 ? intVal : 0;
    if (primaryAttrIdx === 0) {
        return w.prim * s + w.off * (a + i);
    }
    if (primaryAttrIdx === 1) {
        return w.prim * a + w.off * (s + i);
    }
    if (primaryAttrIdx === 2) {
        return w.prim * i + w.off * (s + a);
    }
    return w.univ * (s + a + i);
}

/** Effective curve input in vanilla 1x Dota 2 attribute units. */
export function computeHeroCurveInput(primary: number, str: number, agi: number, int: number): number {
    return computeHeroEffectiveAttr(primary, str, agi, int);
}

function evalRationalAttrCurve(a: number, c: AttrRationalCurveCfg): number {
    if (a <= 0) {
        return 0;
    }
    const mm = (c.beta * a) / (a + c.k1);
    const num = c.alpha * Math.pow(a / 100, c.gamma);
    const den = 1.0 + Math.pow(a / c.k2, c.gamma - c.delta);
    return mm + num / den;
}

/** F5 Asymptotically Damped Rational S-Curve for Allied Hero Attribute -> Spell Amp (%). */
export function evalAttrSpellAmpPct(aEff: number, cfg?: AttrRationalCurveCfg): number {
    return evalRationalAttrCurve(aEff, cfg ?? ATTR_SPELL_AMP_CURVE_GEN);
}

/** F5 Asymptotically Damped Rational S-Curve for Allied Hero Attribute -> Item Potency (%). */
export function evalAttrItemPotencyPct(aEff: number, cfg?: AttrRationalCurveCfg): number {
    return evalRationalAttrCurve(aEff, cfg ?? ATTR_ITEM_POTENCY_CURVE_GEN);
}

/** Full Spell Amp in percentage points from the committed attributes. */
export function computeAttrSpellAmpPct(
    primaryAttrIdx: number,
    strVal: number,
    agiVal: number,
    intVal: number,
): number {
    return evalAttrSpellAmpPct(computeHeroCurveInput(primaryAttrIdx, strVal, agiVal, intVal));
}

/** Full Item Potency in percentage points from the committed attributes. */
export function computeAttrItemPotencyPct(
    primaryAttrIdx: number,
    strVal: number,
    agiVal: number,
    intVal: number,
): number {
    return evalAttrItemPotencyPct(computeHeroCurveInput(primaryAttrIdx, strVal, agiVal, intVal));
}
