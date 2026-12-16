import { healFromEffect } from "../shared/health_credit";
import { UnitAmountModifier } from "../shared/amount_modifier";
import { packTransmitterNumbers, unpackNumbers } from "../shared/number_wire";
/** @both. Native items keep their inventory IDs and AI casts. The shop data opts
 * them into one companion per equipped name. GameMode suppresses replaced intrinsics. */
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import { NATIVE_RELIC_HOOKS } from "../shared/item_traits_generated";
import { texture as relicTexture, endTimedEffect, trackTimedEffect } from "../shared/legacy_relics";
import * as Tw from "./ot_timewarped_common";

const FILE = "items/ot_relic_core.lua";
type Unit = CDOTA_BaseNPC;
type Item = CDOTA_Item;
type Stat = "speed" | "move" | "attack" | "guard" | "strike";

interface RelicRuntime {
    epoch: number;
    depth: number;
    effects: Set<CDOTA_Buff>;
    counters: Set<CDOTA_Buff>;
}

// Reloaded modifier files must share the same recursion guard and encounter epoch.
const runtime = globalThis as { __otRelicRuntime?: RelicRuntime };
const R = (runtime.__otRelicRuntime ??= { epoch: 0, depth: 0, effects: new Set<CDOTA_Buff>(), counters: new Set<CDOTA_Buff>() });

if (Tw.IS_SRV) {
    Tw.registerPakItemHookSpecs(NATIVE_RELIC_HOOKS);
    Tw.registerRoundBoundaryHook("native_relics", () => {
        R.epoch++;
        for (const counter of R.counters) {
            if (!counter.IsNull()) counter.SetStackCount(0);
        }
        R.counters.clear();
        const expired = R.effects;
        R.effects = new Set<CDOTA_Buff>();
        for (const effect of expired) {
            if (!effect.IsNull()) effect.Destroy();
        }
    });
}

function hostile(p: Unit, t: Unit | undefined): t is Unit {
    return Tw.isEligibleCombatRecipient(t) && t.GetTeamNumber() !== p.GetTeamNumber() &&
        !t.IsBuilding() && !t.IsOther() && !t.IsInvulnerable() && !t.IsOutOfGame() && !Tw.isBossConstructTarget(t);
}

function adjust(p: Unit, t: Unit, item: Item, stat: Stat, amount: number, duration: number): CDOTA_Buff | undefined {
    if (duration <= 0 || !Tw.isEligibleCombatRecipient(t) || item.IsNull()) return;
    const value = amount;
    if (value <= 0) return;
    const name = stat === "move" && item.GetAbilityName() === "item_ot_boss_riptide_shell"
        ? "modifier_ot_riptide_shell_slow" : "modifier_ot_relic_stat_" + stat;
    const effects = t.FindAllModifiersByName(name);
    for (const existing of effects) {
        const source = existing.GetAbility();
        if (existing.GetCaster() === p && source !== undefined && !source.IsNull() &&
            source.GetAbilityName() === item.GetAbilityName()) {
            if (name === "modifier_ot_riptide_shell_slow" && source !== item) {
                // A re-equipped wearer has a fresh source. Never extend the
                // lifetime of the old source by refreshing its modifier.
                existing.Destroy();
                break;
            }
            existing.SetDuration(duration, true);
            (existing as UnitAmountModifier).setAmount(value, value);
            return existing;
        }
    }
    const effect = t.AddNewModifier(p, item, name, { duration });
    if (effect !== undefined && !effect.IsNull()) (effect as UnitAmountModifier).setAmount(value, value);
    return effect;
}

/** A new barrier from the same item replaces its remainder. Expire it on round cleanup. */
export function grantItemGuard(p: Unit, item: Item, amount: number, duration: number): void {
    adjust(p, p, item, "guard", amount, duration);
}

export abstract class Relic extends Tw.OtPakItemHookBase {
    private relicName = "";
    private values: Record<string, number | undefined> = {};
    private lastEpoch = -1;
    private wakeTime = 0;

    // Only the events implemented by a particular item are subscribed.
    protected hit?(p: Unit, t: Unit, item: Item, now: number, event: ModifierAttackEvent): void;
    protected hurt?(p: Unit, t: Unit, item: Item, now: number, event: ModifierInstanceEvent): void;
    protected cast?(p: Unit, ab: CDOTABaseAbility, item: Item, now: number, event: ModifierAbilityEvent): void;
    protected kill?(p: Unit, t: Unit, item: Item, now: number): void;
    protected tick?(p: Unit, item: Item, now: number): void;
    protected reset?(): void;
    protected allowPractice(): boolean { return false; }

    protected getPakItemName(): string { return this.relicName; }
    protected cachePakItemSpecials(item: Item): void {
        this.relicName = item.GetAbilityName();
        // Rebinding also covers a potency change on the same item handle.
        this.values = {};
    }

    protected bindPakHubSubscriptions(p: Unit, hub: Tw.LazyItemEventHub): void {
        if (this.hit !== undefined) hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.strike, this.allowPractice());
        if (this.hurt !== undefined) hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.wounded, true);
        if (this.cast !== undefined) hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.casted, this.allowPractice());
        if (this.kill !== undefined && !p.IsIllusion()) hub.subscribeAnyDeath(p, this, this.slay);
    }

    IsHidden(): boolean { return this.GetStackCount() === 0; }
    GetTexture(): string {
        const item = this.GetAbility();
        return item !== undefined && !item.IsNull() ? item.GetAbilityName() : this.relicName;
    }

    protected showCount(count: number): void {
        if (count === this.GetStackCount()) return;
        if (count > 0) R.counters.add(this);
        else R.counters.delete(this);
        this.SetStackCount(count);
    }

    OnDestroy(): void {
        if (Tw.IS_SRV) R.counters.delete(this);
        super.OnDestroy();
    }

    protected v(key: string): number {
        return (this.values[key] ??= Tw.ivAllowZero(this.cachedItem, "ot_" + key, 0));
    }

    protected inCombat(p: Unit, _target?: Unit): boolean {
        return Tw.getItemEventHub()?.isUnitInActiveCombat(p) ?? false;
    }

    protected active(p: Unit, activated?: CDOTABaseAbility, target?: Unit): Item | undefined {
        if (!Tw.IS_SRV || p === undefined || p.IsNull() || Tw.isWeakIllusion(p) ||
            !this.inCombat(p, target)) return undefined;
        // A self-banish may already have muted the caster during its own completed cast.
        const ownCast = activated !== undefined && activated.IsItem() && activated.GetAbilityName() === this.relicName;
        if (!ownCast && (p.PassivesDisabled() || p.IsMuted())) return undefined;
        const item = ownCast ? activated as Item : this.resolveActivePakItem(p);
        if (item === undefined || item.IsNull()) return undefined;
        if (ownCast && item !== this.cachedItem) this.setSyncedPakItem(item);
        if (this.lastEpoch !== R.epoch) {
            this.lastEpoch = R.epoch;
            if (this.reset !== undefined) this.reset();
        }
        return item;
    }

    private strike(event: ModifierAttackEvent): void {
        const p = this.GetParent();
        if (R.depth !== 0 || event.attacker !== p || !hostile(p, event.target)) return;
        const item = this.active(p, undefined, event.target);
        if (item !== undefined && this.hit !== undefined) this.hit(p, event.target, item, GameRules.GetGameTime(), event);
    }

    private wounded(event: ModifierInstanceEvent): void {
        const p = this.GetParent();
        if (R.depth !== 0 || event.unit !== p || event.damage <= 0 ||
            Tw.getItemEventHub()?.isReflectOrHpLoss(event.damage_flags) || !hostile(p, event.attacker)) return;
        const item = this.active(p);
        if (item !== undefined && this.hurt !== undefined) this.hurt(p, event.attacker, item, GameRules.GetGameTime(), event);
    }

    private casted(event: ModifierAbilityEvent): void {
        const p = this.GetParent();
        const ab = event.ability;
        if (R.depth !== 0 || event.unit !== p || ab === undefined || ab.IsNull() || ab.IsPassive() || ab.IsToggle()) return;
        const item = this.active(p, ab);
        if (item !== undefined && this.cast !== undefined) this.cast(p, ab, item, GameRules.GetGameTime(), event);
    }

    private slay(t: Unit, killer: Unit | undefined): void {
        const p = this.GetParent();
        if (R.depth !== 0 || !Tw.isKillCreditedToCarrier(p, t, killer)) return;
        const item = this.active(p);
        if (item !== undefined && this.kill !== undefined) this.kill(p, t, item, GameRules.GetGameTime());
    }

    // Arm only a pending effect. The next cast replaces an earlier appointment.
    // A movement effect can request another observation while its window remains open.
    protected wakeAt(when: number): void {
        this.wakeTime = when;
        this.StartIntervalThink(math.max(FrameTime(), when - GameRules.GetGameTime()));
    }

    OnIntervalThink(): void {
        if (!Tw.IS_SRV || this.tick === undefined) return;
        const now = GameRules.GetGameTime();
        if (now < this.wakeTime) {
            this.wakeAt(this.wakeTime);
            return;
        }
        this.StartIntervalThink(-1);
        this.wakeTime = 0;
        const p = this.GetParent();
        const item = this.active(p);
        if (item !== undefined) this.tick(p, item, now);
    }

    // Use client_pct for a raw hit and effect_pct for an already scaled one-use strike.
    // Snapshot once per proc, even when multiple targets share this attack.
    protected attackShare(p: Unit, target?: Unit): number {
        return math.max(0, p.GetAverageTrueAttackDamage(target)) * this.v("attack_pct") * 0.01;
    }

    protected damage(p: Unit, t: Unit, item: Item, amount: number, type = DamageTypes.MAGICAL, scaled = false): number {
        if (R.depth !== 0 || amount <= 0 || !hostile(p, t) || item.IsNull()) return 0;
        let dealt = 0;
        R.depth++;
        try {
            dealt = scaled ? Tw.dealEchoItemDamage(p, t, item, amount, type)
                : Tw.dealNoSpellAmpItemDamage(p, t, item, amount, type);
        } finally {
            R.depth--;
        }
        return dealt;
    }

    // A one-target bounce does not need a sorted and allocated list for every hit.
    protected nearestOther(p: Unit, t: Unit, radius: number, scratch: Unit[]): Unit | undefined {
        const origin = t.GetAbsOrigin();
        let best: Unit | undefined;
        let distance = radius * radius;
        const candidates = Tw.queryEnemiesSpatialOrFind(p.GetTeamNumber(), origin, radius, scratch,
            UnitTargetFlags.MAGIC_IMMUNE_ENEMIES);
        for (const candidate of candidates) {
            if (candidate === t || !hostile(p, candidate)) continue;
            const pos = candidate.GetAbsOrigin();
            const dx = pos.x - origin.x;
            const dy = pos.y - origin.y;
            const d = dx * dx + dy * dy;
            if (d < distance || (d === distance && (!best || candidate.entindex() < best.entindex()))) {
                best = candidate;
                distance = d;
            }
        }
        scratch.length = 0;
        return best;
    }

    protected near(p: Unit, center: Unit, radius: number, limit: number, exclude?: Unit): Unit[] {
        const result: Unit[] = [];
        if (center === undefined || center.IsNull() || radius <= 0 || limit < 1) return result;
        const candidates = Tw.queryEnemiesSpatialOrFind(p.GetTeamNumber(), center.GetAbsOrigin(),
            radius, [], UnitTargetFlags.MAGIC_IMMUNE_ENEMIES, FindOrder.CLOSEST);
        for (const enemy of candidates) {
            if (enemy !== exclude && hostile(p, enemy)) result.push(enemy);
            if (result.length >= limit) break;
        }
        return result;
    }

    protected heal(p: Unit, item: Item, amount: number): void {
        if (amount > 0 && Tw.isEligibleCombatRecipient(p) && !item.IsNull()) healFromEffect(this, p, amount, item);
    }

    protected guard(p: Unit, item: Item, amount: number, duration: number): void {
        grantItemGuard(p, item, amount, duration);
    }

    protected armStrike(p: Unit, item: Item, damage: number, duration: number): void {
        adjust(p, p, item, "strike", damage, duration);
    }

    protected weaken(p: Unit, t: Unit, item: Item, stat: "speed" | "move" | "attack", amount: number, duration: number): CDOTA_Buff | undefined {
        if (!hostile(p, t) || t.IsMagicImmune() || t.IsDebuffImmune()) return;
        return adjust(p, t, item, stat, amount, Tw.scaleEnemyDebuffDur(p, t, duration));
    }
}

interface RelicPassiveStatsWire {
    a: number;
    b?: number;
}

/** Relic companion whose passive modifier properties can change with item potency
 * and must stay synchronized on the Client VM after mid-run potency refreshes. */
export abstract class PassiveStatRelic extends Relic {
    protected passiveA = 0;
    protected passiveB = 0;
    private passiveTransmitter = false;

    OnCreated(params: object): void {
        if (Tw.IS_SRV && !this.passiveTransmitter) {
            this.passiveTransmitter = true;
            this.SetHasCustomTransmitterData(true);
        }
        super.OnCreated(params);
    }

    protected syncPassiveStats(a: number, b = 0, recalcHeroStats = false): void {
        if (a === this.passiveA && b === this.passiveB) return;
        const hadValue = this.passiveA !== 0 || this.passiveB !== 0;
        this.passiveA = a;
        this.passiveB = b;
        if (!Tw.IS_SRV) return;
        if (!this.passiveTransmitter) {
            this.passiveTransmitter = true;
            this.SetHasCustomTransmitterData(true);
        }
        this.SendBuffRefreshToClients();
        if (recalcHeroStats && hadValue) {
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && Tw.isHeroOrSpiritBear(p)) {
                p.CalculateStatBonus(true);
            }
        }
    }

    AddCustomTransmitterData(): RelicPassiveStatsWire {
        return packTransmitterNumbers(
            this.passiveB === 0 ? { a: this.passiveA } : { a: this.passiveA, b: this.passiveB },
        );
    }

    HandleCustomTransmitterData(data: RelicPassiveStatsWire): void {
        if (data === undefined) return;
        const values = unpackNumbers(data);
        this.passiveA = values.a ?? 0;
        this.passiveB = values.b ?? 0;
    }
}

// Track temporary debuffs, barriers and one-use strikes for round cleanup.
export abstract class RelicTimed extends UnitAmountModifier {
    private hostileSource?: boolean;
    IsPurgable(): boolean { return true; }
    IsHidden(): boolean { return false; }
    IgnoreTenacity(): boolean { return true; }
    GetAttributes(): ModifierAttribute { return ModifierAttribute.MULTIPLE; }
    IsDebuff(): boolean {
        // Preserve the sign if a strong illusion expires before its debuff.
        if (this.hostileSource !== undefined) return this.hostileSource;
        const p = this.GetCaster();
        if (p === undefined || p.IsNull()) return false;
        this.hostileSource = p.GetTeamNumber() !== this.GetParent().GetTeamNumber();
        return this.hostileSource;
    }
    OnCreated(): void {
        this.IsDebuff();
        if (Tw.IS_SRV) R.effects.add(this);
    }
    OnDestroy(): void { super.OnDestroy(); if (Tw.IS_SRV) R.effects.delete(this); }
    GetTexture(): string {
        const item = this.GetAbility();
        return item !== undefined && !item.IsNull() ? item.GetAbilityName() : "item_branches";
    }
}

abstract class RelicStat extends RelicTimed {
    OnTooltip(): number { return -this.amount; }
}

@registerModifier(FILE, "modifier_ot_relic_stat_speed")
class RelicSpeed extends RelicStat {
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.ATTACKSPEED_BONUS_CONSTANT, ModifierFunction.TOOLTIP]; }
    GetModifierAttackSpeedBonus_Constant(): number { return this.OnTooltip(); }
}

@registerModifier(FILE, "modifier_ot_relic_stat_move")
class RelicMove extends RelicStat {
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE, ModifierFunction.TOOLTIP]; }
    GetModifierMoveSpeedBonus_Percentage(): number { return this.OnTooltip(); }
}

@registerModifier(FILE, "modifier_ot_riptide_shell_slow")
class RiptideSlow extends RelicMove {
    OnCreated(): void { trackTimedEffect(this); }
    OnDestroy(): void { super.OnDestroy(); endTimedEffect(this); }
    IsDebuff(): boolean { return true; }
    GetTexture(): string { return relicTexture("riptide_shell"); }
    // The tooltip says "reduced by". Movement still receives the signed loss.
    OnTooltip(): number { return this.amount; }
    GetModifierMoveSpeedBonus_Percentage(): number { return -this.amount; }
}

const NIGHTMARE_SILENCE = { [ModifierState.SILENCED]: true };
@registerModifier(FILE, "modifier_ot_boss_nightmare_silence")
class NightmareSilence extends RelicTimed {
    OnCreated(): void { trackTimedEffect(this); }
    OnDestroy(): void { super.OnDestroy(); endTimedEffect(this); }
    IsDebuff(): boolean { return true; }
    IgnoreTenacity(): boolean { return false; }
    CheckState(): Partial<Record<ModifierState, boolean>> { return NIGHTMARE_SILENCE; }
    GetTexture(): string { return relicTexture("nightmare_glass"); }
}

@registerModifier(FILE, "modifier_ot_relic_stat_attack")
class RelicAttack extends RelicStat {
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.PREATTACK_BONUS_DAMAGE, ModifierFunction.TOOLTIP]; }
    GetModifierPreAttack_BonusDamage(): number { return this.OnTooltip(); }
}

// Each item refreshes its own barrier or strike. Neither writes a hero property.
@registerModifier(FILE, "modifier_ot_relic_stat_guard")
class RelicGuard extends RelicTimed {
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.INCOMING_DAMAGE_CONSTANT]; }
    GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
        const cur = this.amount;
        if (!Tw.IS_SRV) return event?.report_max ? this.maximumAmount : cur;
        if (cur <= 0 || event === undefined || event.damage <= 0 ||
            ((event.damage_flags ?? 0) & DamageFlag.HPLOSS) !== 0) return 0;
        const blocked = math.min(cur, event.damage);
        this.setAmount(cur - blocked);
        if (this.amount <= 0) this.Destroy();
        return -blocked;
    }
}

@registerModifier(FILE, "modifier_ot_relic_stat_strike")
class RelicStrike extends RelicTimed {
    OnCreated(): void {
        super.OnCreated();
        if (Tw.IS_SRV) Tw.getItemEventHub()?.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.consume);
    }
    OnDestroy(): void {
        if (Tw.IS_SRV) Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        super.OnDestroy();
    }
    private consume(event: ModifierAttackEvent): void {
        const p = this.GetParent();
        const item = this.GetAbility();
        if (R.depth !== 0 || event.attacker !== p || !hostile(p, event.target) ||
            item === undefined || item.IsNull() || p.PassivesDisabled() || p.IsMuted()) return;
        const amount = this.amount;
        if (amount <= 0) return;
        this.Destroy();
        R.depth++;
        try {
            Tw.dealEchoItemDamage(p, event.target, item, amount, DamageTypes.PHYSICAL);
        } finally {
            R.depth--;
        }
    }
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.TOOLTIP]; }
    OnTooltip(): number { return this.amount; }
}
