import { UnitStateSoA, uEntIdx } from "../core/unit_state_soa";
import { hasIceBlastHealBlock } from "./ice_blast";

const IS_SRV = typeof IsServer === "function" && IsServer();

/** Compensated cumulative entitlement at a whole-HP interface. Subtract
 * completed transfers from the total, never from each tiny contribution. */
export class WholeCredit {
    private total = 0;
    private error = 0;
    private posted = 0;
    constructor(public readonly label = "Heal") {}

    reset(): void {
        this.total = this.error = this.posted = 0;
    }

    remaining(): number {
        return this.total - this.posted;
    }

    take(eligible: number): number {
        if (eligible <= 0) return 0;
        const increment = eligible - this.error;
        const next = this.total + increment;
        this.error = (next - this.total) - increment;
        this.total = next;
        const whole = math.floor(this.total);
        const delta = whole - this.posted;
        this.posted = whole;
        return delta;
    }
}

export interface RecipientCredits {
    body: CDOTA_BaseNPC;
    effects: LuaMap<object, WholeCredit>;
}

interface CreditKey {
    retired?: boolean;
    source?: object;
}

function recipient(target: CDOTA_BaseNPC, idx: number): RecipientCredits {
    const current = UnitStateSoA.healCredits[idx];
    if (current?.body === target) return current;
    // The effect owns its own lifetime. Retaining an entry for HUD display
    // must not retain the modifier, cast or ability that earned it.
    const effects = new LuaMap<object, WholeCredit>();
    setmetatable(effects, { __mode: "k" });
    return UnitStateSoA.healCredits[idx] = { body: target, effects };
}

function changed(idx: number): void {
    if (idx === UnitStateSoA.watchedEffectIndex) UnitStateSoA.watchedCreditDirty = true;
}

/** Track repeated nonlethal costs beside healing, with a different key from
 * the strike or shock payload. Limit eligibility before carrying the cost. */
export function takeHealthCost(effect: CDOTA_Buff, target: CDOTA_BaseNPC, cost: number, room: number, label: string): number {
    if (!(cost > 0 && room > 0)) return 0;
    const idx = uEntIdx(target);
    if (idx < 0) return 0;
    const record = recipient(target, idx);
    let account = record.effects.get(effect);
    if (!account) {
        account = new WholeCredit(label);
        record.effects.set(effect, account);
    }
    const before = account.remaining();
    const debit = account.take(math.min(room - before, cost));
    if (account.remaining() !== before) changed(idx);
    return debit;
}

const PENDING_LABEL_SOURCE: Readonly<Record<string, string>> = {
    Hourglass: "i:item_ot_tw_reality_hourglass",
    Sabatons: "i:item_ot_tw_berserkers_sabatons",
    Shock: "i:item_ot_tw_heart",
    Pact: "k:stored",
};

function resolvePendingSource(key: object, label: string): string {
    const buff = key as { GetAbility?: (this: object) => CDOTABaseAbility | undefined };
    if (typeof buff.GetAbility === "function") {
        const ab = buff.GetAbility();
        if (ab && !ab.IsNull()) {
            const name = ab.GetAbilityName();
            if (name !== "") {
                return (string.sub(name, 1, 5) === "item_" ? "i:" : "a:") + name;
            }
        }
    }
    return PENDING_LABEL_SOURCE[label] ?? "k:stored";
}

/** Only read the watched recipient's sparse entries on dirty sends. A
 * fractional cost on one item cannot pay another item's cost. */
export function pendingTransfers(index: number, render: (amount: number) => string): string[] {
    const record = UnitStateSoA.healCredits[index];
    if (!record) return [];
    const parts: string[] = [];
    for (const [key, balance] of record.effects) {
        const amount = balance.remaining();
        if (amount <= 0) continue;
        const token = key as CreditKey;
        if (token.retired === true) continue;
        const owner = (token.source ?? key) as { IsNull?: () => boolean };
        if (typeof owner.IsNull === "function" && owner.IsNull()) continue;
        const rendered = render(amount);
        if (rendered === "" || rendered === "0" || rendered === "-0") continue;
        parts.push(resolvePendingSource(key, balance.label) + "|stored:-" + rendered);
    }
    if (parts.length > 1) table.sort(parts);
    return parts;
}

/** Dota 2 7.42a `Heal(float)` natively accumulates sub-1 HP in C++.
 * Bypass weak-key LuaMap heal banking and pass directly to native `Heal`,
 * keeping `WholeCredit` / `takeHealthCost` for nonlethal HP-cost debits. */
export function healFromEffect(_key: object, target: CDOTA_BaseNPC, amount: number, ability: CDOTABaseAbility | undefined,
    _hpBefore?: number, alreadyChecked = false, _label = "Heal", _targetIdx?: number): void {
    if (!IS_SRV || !(amount > 0) || target.IsNull() || !target.IsAlive()) return;
    if (!alreadyChecked && hasIceBlastHealBlock(target)) return;
    target.Heal(amount, ability);
}

export class HealCredit {
    constructor(_source?: object, _label = "Heal") {}

    reset(): void {}

    heal(target: CDOTA_BaseNPC, amount: number, ability: CDOTABaseAbility | undefined,
        _hpBefore?: number, alreadyChecked = false, _targetIdx?: number): void {
        if (!IS_SRV || !(amount > 0) || target.IsNull() || !target.IsAlive()) return;
        if (!alreadyChecked && hasIceBlastHealBlock(target)) return;
        target.Heal(amount, ability);
    }

    release(_target: CDOTA_BaseNPC): void {}
}

/** For permanent procs whose lifetime follows the ability, not a timed buff. */
export function healFromSource(source: CDOTABaseAbility, target: CDOTA_BaseNPC, amount: number): void {
    if (!IS_SRV || !(amount > 0) || !source || source.IsNull() || target.IsNull() || !target.IsAlive()) return;
    if (hasIceBlastHealBlock(target)) return;
    target.Heal(amount, source);
}

export function releaseHealCredit(effect: object, target: CDOTA_BaseNPC): void {
    if (!IS_SRV || !target) return;
    if (typeof target.IsNull === "function") {
        if (target.IsNull()) return;
    } else if (typeof target.entindex !== "function") {
        return;
    }
    const idx = typeof target.IsNull === "function" ? uEntIdx(target) : (target.entindex() as number);
    if (idx < 0) return;
    const record = UnitStateSoA.healCredits[idx];
    if (record?.body === target && record.effects.has(effect)) {
        record.effects.delete(effect);
        changed(idx);
    }
}
