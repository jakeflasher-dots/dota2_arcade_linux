/** The client modifier VM receives the actual buff instances but lacks the
 * server's FindModifierByName and inventory queries. Key by the entity handle
 * so a recycled entity index cannot inherit another carrier's values. */
type Key = "mirage" | "manta" | "dagon" | "temp_attr" | OtBodyForgeKeystoneId;
export type ClientCarrierHandle = CDOTA_Buff & {
    attrItemPotencyFrac?: number;
    getClientPermAttrPotencyFrac?: () => number;
    getClientTempAttrPotencyDeltaFrac?: () => number;
    getClientEffAttrPotencyFrac?: () => number;
    getClientTempAttrSpellAmpDeltaFrac?: () => number;
};
type Bindings = Partial<Record<Key, CDOTA_Buff[]>>;
const carriers = IsServer() ? undefined : new WeakMap<CDOTA_BaseNPC, Bindings>();

export function bindCarrierModifier(mod: CDOTA_Buff, key: Key): void {
    if (!carriers) return;
    const unit = mod.GetParent();
    if (!unit || unit.IsNull()) return;
    let bindings = carriers.get(unit);
    if (!bindings) {
        bindings = {};
        carriers.set(unit, bindings);
    }
    // Replacement intrinsics can arrive before the previous handle is removed.
    const list = (bindings[key] ??= []);
    if (list.indexOf(mod) < 0) list.push(mod);
}

export function unbindCarrierModifier(mod: CDOTA_Buff, key: Key): void {
    if (!carriers) return;
    const unit = mod.GetParent();
    if (!unit) return;
    const list = carriers.get(unit)?.[key];
    if (!list) return;
    const i = list.indexOf(mod);
    if (i >= 0) list.splice(i, 1);
}

export function clientCarrierModifier(unit: CDOTA_BaseNPC, key: Key): ClientCarrierHandle | undefined {
    const list = carriers?.get(unit)?.[key];
    if (!list) return undefined;
    for (let i = list.length - 1; i >= 0; --i) {
        const mod = list[i];
        if (!mod.IsNull() && mod.GetParent() === unit) return mod as ClientCarrierHandle;
        list.splice(i, 1);
    }
    return undefined;
}
