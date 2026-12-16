import { BaseModifier } from "../lib/dota_ts_adapter";
import { packTransmitterNumbers, unpackNumbers } from "./number_wire";

// A busy barrier may absorb many hits before the next HUD update. Update
// combat synchronously and transmit its final amount once per existing flush.
type ReleaseListener = (this: void, modifier: CDOTA_Modifier_Lua) => void;
const state = globalThis as {
    __otDirtyAmounts?: Set<CDOTA_Modifier_Lua>;
    __otAmountRemoved?: ReleaseListener;
};

export function bindAmountRelease(listener: ReleaseListener): void {
    if (IsServer()) state.__otAmountRemoved = listener;
}

export function releaseAmount(modifier: CDOTA_Modifier_Lua): void {
    if (!dirty) return;
    dirty.delete(modifier);
    state.__otAmountRemoved?.(modifier);
}
const dirty = IsServer() ? (state.__otDirtyAmounts ??= new Set<CDOTA_Modifier_Lua>()) : undefined;

export function queueAmountRefresh(modifier: CDOTA_Modifier_Lua): void {
    dirty?.add(modifier);
}

export function flushModifierAmounts(onDirty: (mod: CDOTA_Modifier_Lua) => void): void {
    if (!dirty || dirty.size === 0) return;
    for (const modifier of dirty) {
        onDirty(modifier);
        if (!modifier.IsNull()) modifier.SendBuffRefreshToClients();
    }
    dirty.clear();
}

interface AmountData { amount: number; maximum?: number }

/** A modifier owns its continuous amount until purge, teardown or expiry.
 * Peak and remaining capacity travel together even if the first hit lands
 * before the initial HUD flush. Stack counts remain free for actual counts. */
export abstract class UnitAmountModifier extends BaseModifier {
    public amount = 0;
    public maximumAmount = 0;
    private amountTransmitted = false;

    OnCreated(_params?: unknown): void {
        if (!IsServer() || this.amountTransmitted) return;
        this.amountTransmitted = true;
        this.SetHasCustomTransmitterData(true);
    }

    setAmount(amount: number, maximum = this.maximumAmount): void {
        if (!IsServer() || (this.amount === amount && this.maximumAmount === maximum)) return;
        this.amount = amount;
        this.maximumAmount = maximum;
        if (!this.amountTransmitted) {
            this.amountTransmitted = true;
            this.SetHasCustomTransmitterData(true);
        }
        queueAmountRefresh(this);
    }

    OnDestroy(): void {
        releaseAmount(this);
    }

    AddCustomTransmitterData(): AmountData {
        return packTransmitterNumbers({ amount: this.amount, maximum: this.maximumAmount === 0 ? undefined : this.maximumAmount });
    }

    HandleCustomTransmitterData(data: AmountData): void {
        const values = unpackNumbers(data);
        this.amount = values.amount;
        this.maximumAmount = values.maximum ?? 0;
    }
}
