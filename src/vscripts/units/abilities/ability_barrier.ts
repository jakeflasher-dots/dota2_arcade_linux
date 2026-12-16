import { UnitAmountModifier } from "../../shared/amount_modifier";

/** Reapplication continues the same barrier. The modifier owns both the
 * unpaid balance and its peak until depletion, purge, teardown or expiry. */
export abstract class AbilityBarrier extends UnitAmountModifier {
    IsHidden(): boolean {
        return this.amount <= 0;
    }

    protected setBarrier(amount: number): void {
        if (amount > 0) this.setAmount(amount, math.max(this.maximumAmount, amount));
        else {
            this.amount = 0;
            this.Destroy();
        }
    }

    GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
        if (!IsServer()) {
            const query = event as ModifierAttackEvent & { report_max?: boolean | number };
            return query?.report_max ? this.maximumAmount : this.amount;
        }
        if (this.amount <= 0 || !event || ((event.damage_flags ?? 0) & DamageFlag.HPLOSS) !== 0) return 0;
        const damage = event.damage ?? 0;
        if (damage <= 0) return 0;
        const absorbed = math.min(this.amount, damage);
        this.setBarrier(this.amount - absorbed);
        return -absorbed;
    }
}
