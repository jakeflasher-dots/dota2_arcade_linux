/** @both. Vanilla shop equipment and relics with overlapping native effects. */
import { registerModifier } from "../lib/dota_ts_adapter";
import { setPfxControlEntHitloc } from "../modifiers/particle_bindings";
import * as Tw from "./ot_timewarped_common";
import { PassiveStatRelic, Relic, RelicTimed } from "./ot_relic_core";

const FILE = "items/ot_relic_crossroads.lua";
type Unit = CDOTA_BaseNPC;
type Item = CDOTA_Item;
type Ability = CDOTABaseAbility;

// Dedicated companions replace the generic trait driver. Keep Maelstrom's
// authored true strike in both modifier VMs alongside its native chain lightning.
let maelstromStates: Partial<Record<ModifierState, boolean>> | undefined;

@registerModifier(FILE, "modifier_ot_relic_maelstrom")
class Maelstrom extends Relic {
    private focus?: Unit;

    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (maelstromStates ??= Tw.getItemTraitSpec("item_maelstrom")?.cannotMiss
            ? { [ModifierState.CANNOT_MISS]: true }
            : Tw.EMPTY_MOD_STATES);
    }

    protected bindPakHubSubscriptions(p: Unit, hub: Tw.LazyItemEventHub): void {
        super.bindPakHubSubscriptions(p, hub);
        hub.subscribeTarget(p, "ON_DEATH", this, this.reset);
    }

    protected reset(): void {
        this.focus = undefined;
        this.showCount(0);
    }

    protected hit(_p: Unit, t: Unit): void {
        const count = this.focus === t ? this.GetStackCount() + 1 : 1;
        this.focus = t;
        this.showCount(math.min(this.v("limit"), count));
    }

    protected cast(p: Unit, ab: Ability, item: Item): void {
        if (this.focus === undefined || ab.IsItem()) return;
        const cost = Tw.itemProcManaCost(ab);
        if (cost <= 0) return;
        const target = this.focus;
        const count = this.GetStackCount();
        this.reset();
        if (count < 1 || !Tw.isEligibleCombatRecipient(target) || target.IsMagicImmune() ||
            target.IsInvulnerable() || target.IsOutOfGame() || target.GetTeamNumber() === p.GetTeamNumber()) return;
        const amount = count * (this.attackShare(p, target) + cost * this.v("cost_pct") * 0.01);
        if (Tw.allowImpactFx(0)) {
            const arc = ParticleManager.CreateParticle(
                "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_maelstrom_v2_item.vpcf",
                ParticleAttachment.CUSTOMORIGIN, p,
            );
            setPfxControlEntHitloc(arc, 0, p);
            setPfxControlEntHitloc(arc, 1, target);
            ParticleManager.ReleaseParticleIndex(arc);
        }
        this.damage(p, target, item, amount, DamageTypes.MAGICAL, true);
    }
}

@registerModifier(FILE, "modifier_ot_relic_orb_fuse")
class DestructionMark extends RelicTimed {
    IsPurgable(): boolean { return false; }
}

@registerModifier(FILE, "modifier_ot_relic_orb_of_destruction")
class DestructionOrb extends Relic {
    private marked?: Unit;
    private fuse?: CDOTA_Buff;
    private origin?: Vector;
    private expires = 0;
    private burst = 0;
    protected reset(): void {
        this.StartIntervalThink(-1);
        if (this.fuse !== undefined && !this.fuse.IsNull()) this.fuse.Destroy();
        this.fuse = undefined;
        this.marked = undefined;
        this.origin = undefined;
    }
    OnDestroy(): void {
        if (Tw.IS_SRV) this.reset();
        super.OnDestroy();
    }

    protected hit(p: Unit, t: Unit, item: Item, now: number): void {
        if (t.IsDebuffImmune() || t.IsMagicImmune()) return;
        // Never postpone a running fuse. Extra attacks pay immediately, including on a switch.
        if (Tw.isEligibleCombatRecipient(this.marked)) {
            this.damage(p, t, item, this.v("hit"));
            return;
        }
        this.reset();
        this.marked = t;
        this.fuse = t.AddNewModifier(p, item, "modifier_ot_relic_orb_fuse", { duration: this.v("delay") });
        this.origin = t.GetAbsOrigin();
        this.burst = this.v("burst") + Tw.resolveCarrierPrimaryStat(p) * this.v("primary_pct") * 0.01;
        this.expires = now + this.v("delay");
        this.StartIntervalThink(math.min(0.25, this.v("delay")));
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const item = this.active(p);
        const now = GameRules.GetGameTime();
        const t = this.marked;
        if (!item || this.origin === undefined || !Tw.isEligibleCombatRecipient(t) ||
            t.IsInvulnerable() || t.IsOutOfGame() || t.IsDebuffImmune()) {
            this.reset();
            return;
        }
        const pos = t.GetAbsOrigin();
        const dx = pos.x - this.origin.x;
        const dy = pos.y - this.origin.y;
        const dist = this.v("distance");
        const moved = dx * dx + dy * dy >= dist * dist;
        if (!moved && now < this.expires) return;
        this.reset();
        const amount = moved ? this.burst : this.v("hit");
        const others = this.near(p, t, this.v("radius"), this.v("limit"), t);
        Tw.playOneShotFollowFx("particles/items_fx/generic_item_spell_caster_core_disperser_target_blast.vpcf", t, 0.4);
        this.damage(p, t, item, amount);
        for (const other of others) this.damage(p, other, item, amount);
    }
}

@registerModifier(FILE, "modifier_ot_relic_stygian_desolator")
class Stygian extends Relic {
    private focus?: Unit;
    private expires = 0;
    protected reset(): void {
        this.focus = undefined;
        this.showCount(0);
        this.StartIntervalThink(-1);
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const remaining = this.expires - GameRules.GetGameTime();
        if (remaining > 0 && this.GetStackCount() > 0) this.StartIntervalThink(remaining);
        else this.reset();
    }
    protected hit(p: Unit, t: Unit, item: Item, now: number): void {
        const hits = this.focus === t && now <= this.expires ? this.GetStackCount() + 1 : 1;
        this.focus = t;
        this.expires = now + this.v("gap");
        const count = this.v("count");
        if (hits < count) {
            if (hits === 1) this.StartIntervalThink(this.v("gap"));
            this.showCount(hits);
            return;
        }
        this.reset();
        const extra = (t.GetMaxHealth() - t.GetHealth()) * this.v("missing") * 0.01;
        Tw.playOneShotFollowFx("particles/econ/items/lifestealer/ls_ti9_immortal/ls_ti9_open_wounds_impact.vpcf", t, 0.4);
        this.damage(p, t, item, this.v("base") + math.min(this.v("cap") + this.attackShare(p, t), extra), DamageTypes.PHYSICAL);
    }
}

@registerModifier(FILE, "modifier_ot_relic_grove_bow")
class GroveBow extends Relic {
    protected hit(p: Unit, t: Unit, item: Item, now: number): void {
        if (t.IsDebuffImmune() || t.IsMagicImmune()) return;
        const f = t.GetForwardVector();
        const a = p.GetAbsOrigin();
        const b = t.GetAbsOrigin();
        if ((a.x - b.x) * f.x + (a.y - b.y) * f.y < 0) this.damage(p, t, item, this.v("hit") + this.attackShare(p, t));
        else this.weaken(p, t, item, "speed", this.v("speed"), this.v("duration"));
    }
}

const quiverStates = { [ModifierState.CANNOT_MISS]: true };

@registerModifier(FILE, "modifier_ot_relic_enchanted_quiver")
class Quiver extends PassiveStatRelic {
    private arrow = 0;
    private lastActive?: Item;

    protected cachePakItemSpecials(item: Item): void {
        super.cachePakItemSpecials(item);
        this.syncPassiveStats(Tw.ivAllowZero(item, "bonus_attack_range"));
        if (Tw.IS_SRV) this.arrow = Tw.ivBaseNoOverride(item, "bonus_damage", 0);
    }
    protected reset(): void { this.lastActive = undefined; }
    CheckState(): Partial<Record<ModifierState, boolean>> { return quiverStates; }
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.ATTACK_RANGE_BONUS]; }
    GetModifierAttackRangeBonus(): number { return this.passiveA; }

    protected hit(p: Unit, t: Unit, item: Item): void {
        if (!t.IsMagicImmune()) this.damage(p, t, item, this.arrow);
    }

    protected cast(p: Unit, ab: Ability, item: Item): void {
        if (ab.IsItem()) {
            this.lastActive = Tw.canRefreshItem(ab.GetAbilityName()) ? ab as Item : undefined;
            return;
        }
        // External cooldowns on the quiver still get priority. Normally the
        // reload goes to the most recently used active, without an inventory scan.
        const target = item.IsCooldownReady() ? this.lastActive : item;
        if (!target || target.IsNull() || target.GetCaster() !== p || !Tw.isEquippedItemActiveUnmuted(p, target)) return;
        if (typeof target.GetMaxAbilityCharges === "function" && target.GetMaxAbilityCharges(math.max(0, target.GetLevel() - 1)) > 0) {
            return;
        }
        const remaining = target.GetCooldownTimeRemaining();
        if (remaining <= 0) return;
        const after = remaining - this.v("refund");
        target.EndCooldown();
        if (after > 0) target.StartCooldown(after);
    }
}

@registerModifier(FILE, "modifier_ot_relic_heavy_blade")
class Witchbane extends Relic {
    protected cast(p: Unit, ab: Ability, item: Item): void {
        if (ab !== item) return;
        const radius = Tw.resolveUnitEffectiveRadius(p, Tw.ivAllowZero(item, "radius", 0));
        let remaining = this.v("limit");
        if (remaining <= 0 || radius <= 0) return;
        const enemies = Tw.queryEnemiesSpatialOrFind(p.GetTeamNumber(), item.GetCursorPosition(),
            radius, [], UnitTargetFlags.NONE, FindOrder.CLOSEST);
        const base = this.v("base");
        const step = math.max(1, this.v("step"));
        const bonus = this.v("bonus");
        for (const t of enemies) {
            if (!Tw.isEligibleCombatRecipient(t) || t.IsInvulnerable() || t.IsOther() || Tw.isBossConstructTarget(t)) continue;
            const max = t.GetMaxMana();
            const spent = max > 0 ? math.max(0, 100 - 100 * t.GetMana() / max) : 0;
            const amount = base + math.floor(spent / step) * bonus + max * spent * this.v("pool_pct") * 0.0001;
            this.damage(p, t, item, amount);
            if (--remaining <= 0) break;
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_force_field")
class ForceField extends PassiveStatRelic {
    protected cachePakItemSpecials(item: CDOTA_Item): void {
        super.cachePakItemSpecials(item);
        this.syncPassiveStats(Tw.ivAllowZero(item, "wearer_armor"), Tw.ivAllowZero(item, "wearer_mres"));
    }
    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.PHYSICAL_ARMOR_BONUS, ModifierFunction.MAGICAL_RESISTANCE_BONUS];
    }
    GetModifierPhysicalArmorBonus(): number { return this.passiveA; }
    GetModifierMagicalResistanceBonus(): number { return this.passiveB; }

    protected cast(p: Unit, ab: Ability, item: Item): void {
        if (ab !== item) return;
        const ward = p.AddNewModifier(p, item, "modifier_ot_relic_polarity", {
            duration: this.v("duration"),
        }) as AlternatingBarrier | undefined;
        if (ward && !ward.IsNull()) {
            const pool = p.GetMaxMana() * 0.01;
            ward.arm(this.v("shield") + pool * this.v("guard_pct"), this.v("block") + pool * this.v("block_pct"));
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_polarity")
class AlternatingBarrier extends RelicTimed {
    private last?: DamageTypes;
    private block = 0;
    GetAttributes(): ModifierAttribute { return ModifierAttribute.NONE; }
    public arm(amount: number, block: number): void {
        this.last = undefined;
        this.block = block;
        this.setAmount(amount, amount);
    }
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.INCOMING_DAMAGE_CONSTANT, ModifierFunction.TOOLTIP]; }
    OnTooltip(): number { return this.amount; }

    GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
        const shield = this.amount;
        if (!Tw.IS_SRV) return event?.report_max ? this.maximumAmount : shield;
        if (event === undefined || shield <= 0 || event.damage <= 0 || event.damage_type === this.last ||
            (event.damage_type !== DamageTypes.MAGICAL && event.damage_type !== DamageTypes.PHYSICAL) ||
            ((event.damage_flags ?? 0) & DamageFlag.HPLOSS) !== 0) return 0;
        const blocked = math.min(shield, event.damage, this.block);
        if (blocked <= 0) return 0;
        this.last = event.damage_type;
        const left = shield - blocked;
        this.setAmount(left);
        if (left === 0) this.Destroy();
        return -blocked;
    }
}

@registerModifier(FILE, "modifier_ot_relic_pirate_hat")
class PirateHat extends Relic {
    private stacks = 0;
    private expires = 0;
    protected reset(): void { this.stacks = 0; this.expires = 0; }

    // Only the bounty tracker may consume the limited allowances. Its one-shot stamps
    // and attempt settlement exclude routs and retries.
    // Returns -1 when inactive or allowance is exhausted; >= 0 (whole gold paid) when triggered.
    public onBounty(creep: boolean, paidCreeps: number, paidLeader: boolean): number {
        const p = this.GetParent();
        const item = this.active(p);
        if (item === undefined) return -1;
        const count = creep ? math.floor(this.v("count")) : 0;
        if (creep ? count <= 0 || paidCreeps >= count : paidLeader) return -1;
        const now = GameRules.GetGameTime();
        this.stacks = math.min(this.v("limit"), now >= this.expires ? 1 : this.stacks + 1);
        const duration = this.v("duration");
        this.expires = now + duration;
        this.armStrike(p, item, this.stacks * (this.v("speed") + this.attackShare(p)), duration);
        if (!creep) return math.max(0, math.floor(this.v("leader")));
        return paidCreeps + 1 === count ? math.max(0, math.floor(this.v("creep"))) : 0;
    }
}

const travelBootsMods = Tw.IS_SRV
    ? ((globalThis as unknown as { __otTravelBootsMods?: Set<TravelBoots> }).__otTravelBootsMods ??= new Set<TravelBoots>())
    : undefined;
if (Tw.IS_SRV) {
    Tw.registerRoundBoundaryHook("relic_travel_boots", (starting: boolean) => {
        if (travelBootsMods === undefined) return;
        let dead: TravelBoots[] | undefined;
        for (const mod of travelBootsMods) {
            if (mod.IsNull()) {
                if (dead === undefined) dead = [];
                dead.push(mod);
            } else {
                mod.onCombatBoundary(starting);
            }
        }
        if (dead !== undefined) {
            for (let i = 0; i < dead.length; i++) {
                travelBootsMods.delete(dead[i]);
            }
        }
    });
}

@registerModifier(FILE, "modifier_ot_relic_travel_boots_2")
class TravelBoots extends Relic {
    private next = 0;
    private roundEpoch = -1;
    private thinking = false;

    private clearCharges(now: number): void {
        this.showCount(0);
        this.next = now + this.v("wait");
    }

    private armThink(now: number, force = false): void {
        const wait = this.v("wait");
        if (wait <= 0 || this.GetStackCount() >= this.v("limit")) {
            this.thinking = false;
            this.StartIntervalThink(-1);
            return;
        }
        if (this.thinking && !force) return;
        if (this.next <= now) this.next = now + wait;
        this.thinking = true;
        this.StartIntervalThink(math.max(FrameTime(), this.next - now));
    }

    public onCombatBoundary(starting: boolean): void {
        if (!Tw.IS_SRV) return;
        const now = GameRules.GetGameTime();
        this.roundEpoch = Tw.itemRoundEpoch();
        this.clearCharges(now);
        const p = this.GetParent();
        if (starting && p !== undefined && !p.IsNull() && !Tw.isWeakIllusion(p)) {
            this.armThink(now, true);
        } else {
            this.thinking = false;
            this.StartIntervalThink(-1);
        }
    }

    protected cachePakItemSpecials(item: Item): void {
        super.cachePakItemSpecials(item);
        if (Tw.IS_SRV && !this.thinking && this.cachedItem !== undefined) {
            const p = this.GetParent();
            if (
                p !== undefined &&
                !p.IsNull() &&
                !Tw.isWeakIllusion(p) &&
                ((globalThis as { __otCombatActive?: boolean }).__otCombatActive === true || this.inCombat(p))
            ) {
                this.armThink(GameRules.GetGameTime());
            }
        }
    }

    protected bindPakHubSubscriptions(p: Unit, hub: Tw.LazyItemEventHub): void {
        super.bindPakHubSubscriptions(p, hub);
        travelBootsMods?.add(this);
        const inCombat =
            (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
            hub.isUnitInActiveCombat(p);
        if (inCombat && !Tw.isWeakIllusion(p)) {
            const now = GameRules.GetGameTime();
            this.roundEpoch = Tw.itemRoundEpoch();
            if (this.next <= now) this.next = now + this.v("wait");
            if (p.IsMuted() || p.PassivesDisabled() || !p.IsAlive()) {
                this.thinking = true;
                this.StartIntervalThink(0.5);
            } else {
                this.armThink(now, true);
            }
        } else {
            this.thinking = false;
            this.StartIntervalThink(-1);
        }
    }

    OnDestroy(): void {
        if (Tw.IS_SRV) {
            travelBootsMods?.delete(this);
            this.thinking = false;
            this.StartIntervalThink(-1);
        }
        super.OnDestroy();
    }

    protected reset(): void {
        const epoch = Tw.itemRoundEpoch();
        if (this.roundEpoch === epoch) return;
        this.roundEpoch = epoch;
        this.clearCharges(GameRules.GetGameTime());
    }

    protected hurt(_p: Unit, _t: Unit, _item: Item, now: number): void {
        this.next = now + this.v("wait");
        this.armThink(now);
    }

    protected cast(_p: Unit, _ab: Ability, _item: Item, now: number): void {
        this.armThink(now);
    }

    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (
            p === undefined ||
            p.IsNull() ||
            Tw.isWeakIllusion(p) ||
            ((globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true && !this.inCombat(p))
        ) {
            this.thinking = false;
            this.StartIntervalThink(-1);
            return;
        }
        if (!this.active(p)) {
            this.thinking = true;
            this.StartIntervalThink(0.5);
            return;
        }
        const now = GameRules.GetGameTime();
        const limit = this.v("limit");
        if (now >= this.next) {
            const wait = this.v("wait");
            this.next = now + wait;
            const nextCount = math.min(this.GetStackCount() + 1, limit);
            this.showCount(nextCount);
            if (nextCount >= limit || wait <= 0) {
                this.thinking = false;
                this.StartIntervalThink(-1);
                return;
            }
        }
        this.armThink(now, true);
    }

    protected hit(p: Unit, t: Unit, item: Item, now: number): void {
        const steps = this.GetStackCount();
        if (steps <= 0) {
            this.armThink(now);
            return;
        }
        this.clearCharges(now);
        this.armThink(now, true);
        this.weaken(p, t, item, "move", steps * this.v("move"), this.v("duration"));
        this.damage(p, t, item, steps * (this.v("hit") + this.attackShare(p, t)), DamageTypes.PHYSICAL);
    }
}

@registerModifier(FILE, "modifier_ot_relic_glimmer_cape")
class Glimmer extends Relic {
    private protectedAlly?: Unit;
    private expires = 0;
    protected reset(): void { this.protectedAlly = undefined; }
    protected cast(p: Unit, ab: Ability, item: Item, now: number, event: ModifierAbilityEvent): void {
        if (ab === item) {
            this.protectedAlly = Tw.resolveItemCastTarget(event, true) ?? p;
            this.expires = now + this.v("window");
        } else if (!ab.IsItem() && now <= this.expires && Tw.isEligibleCombatRecipient(this.protectedAlly)) {
            const origin = this.protectedAlly;
            const penalty = this.v("attack") + Tw.itemProcManaCost(ab) * this.v("cost_pct") * 0.01;
            this.reset();
            for (const t of this.near(p, origin, this.v("radius"), this.v("limit"))) {
                this.weaken(p, t, item, "attack", penalty, this.v("duration"));
            }
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_holy_locket")
class Locket extends Relic {
    private invested = 0;
    protected reset(): void { this.invested = 0; }
    protected cast(p: Unit, ab: Ability, item: Item): void {
        if (ab.IsItem() || p.IsIllusion()) return;
        const level = math.max(0, item.GetLevel() - 1);
        const native = typeof item.GetMaxAbilityCharges === "function" && typeof item.GetCurrentAbilityCharges === "function" &&
            typeof item.SetCurrentAbilityCharges === "function" && item.GetMaxAbilityCharges(level) > 0;
        const max = Tw.ivAllowZero(item, "max_charges", 0);
        const current = native ? item.GetCurrentAbilityCharges() : item.GetCurrentCharges();
        if (current >= max) return;
        const cost = Tw.itemProcManaCost(ab);
        if (cost <= 0) return;
        this.invested += math.min(this.v("limit"), cost);
        const step = this.v("cost");
        if (step <= 0) return;
        const amount = math.floor(this.invested / step);
        if (amount > 0) {
            this.invested -= amount * step;
            const charges = math.min(max, current + this.v("charge") * amount);
            if (native) item.SetCurrentAbilityCharges(charges);
            else item.SetCurrentCharges(charges);
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_wind_waker")
class WindWaker extends Relic {
    private eye?: Unit;
    private next = 0;
    private pulses = 0;
    private pulseDamage = 0;
    protected reset(): void { this.eye = undefined; }
    protected cast(p: Unit, ab: Ability, item: Item, now: number, event: ModifierAbilityEvent): void {
        if (ab !== item) return;
        this.eye = Tw.resolveItemCastTarget(event, true) ?? p;
        this.next = now + this.v("interval");
        this.wakeAt(this.next);
        this.pulses = this.v("count");
        this.pulseDamage = this.v("hit") + p.GetMaxMana() * this.v("pool_pct") * 0.01;
    }
    protected tick(p: Unit, item: Item, now: number): void {
        const t = this.eye;
        if (t === undefined || now < this.next) return;
        if (this.pulses <= 0 || t.IsNull() || !t.IsAlive()) {
            this.reset();
            return;
        }
        const cyclone = t.FindModifierByName("modifier_wind_waker") ?? t.FindModifierByName("modifier_eul_cyclone");
        if (cyclone === undefined || cyclone.IsNull() || cyclone.GetCaster() !== p || cyclone.GetAbility() !== item) {
            this.reset();
            return;
        }
        this.next += this.v("interval");
        if (--this.pulses <= 0) this.reset();
        else this.wakeAt(this.next);
        for (const enemy of this.near(p, t, this.v("radius"), this.v("limit"), t)) {
            this.damage(p, enemy, item, this.pulseDamage);
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_skypiercer")
class Skypiercer extends Relic {
    private opponent?: Unit;
    private disarm?: CDOTA_Buff;
    private expires = 0;
    private perHit = 0;
    protected reset(): void { this.opponent = undefined; this.disarm = undefined; this.showCount(0); }
    protected cast(p: Unit, ab: Ability, item: Item, now: number, event: ModifierAbilityEvent): void {
        if (ab !== item) return;
        this.reset();
        const t = Tw.resolveItemCastTarget(event, true);
        if (!t || !t.IsDisarmed()) return;
        // The native modifier already includes potency and status resistance.
        // A blocked cast cannot collect hits from an unrelated disarm.
        for (const effect of t.FindAllModifiers()) {
            if (effect.IsNull() || !effect.IsDebuff() || effect.GetAbility() !== item || effect.GetCaster() !== p) continue;
            this.opponent = t;
            this.perHit = this.v("hit") + this.attackShare(p, t);
            this.disarm = effect;
            this.expires = now + math.max(0, effect.GetRemainingTime());
            this.wakeAt(math.min(this.expires, now + 0.25));
            break;
        }
    }
    protected hit(_p: Unit, t: Unit): void {
        if (t === this.opponent && this.disarm !== undefined && !this.disarm.IsNull() && t.IsDisarmed()) {
            this.showCount(math.min(this.v("count"), this.GetStackCount() + 1));
        }
    }
    protected tick(p: Unit, item: Item, now: number): void {
        const t = this.opponent;
        if (t === undefined) return;
        if (now > this.expires + 0.5 || !Tw.isEligibleCombatRecipient(t)) { this.reset(); return; }
        if (this.disarm !== undefined && !this.disarm.IsNull() && t.IsDisarmed()) {
            this.wakeAt(now + 0.25);
            return;
        }
        const count = this.GetStackCount();
        this.reset();
        this.damage(p, t, item, this.perHit * count, DamageTypes.PHYSICAL);
    }
}

const FX_ORB_VENOM = "particles/items2_fx/orb_of_venom.vpcf";
const FX_ORB_VENOM_BURST = "particles/econ/items/sand_king/sandking_ti7_arms/sandking_ti7_caustic_finale_explode.vpcf";
const FX_JAVELIN_TGT = "particles/items5_fx/javelin_tgt.vpcf";
const FX_ATOS_RESONANCE = "particles/items2_fx/rod_of_atos.vpcf";
const FX_EULS_LAND = "particles/items_fx/generic_item_spell_caster_core_euls.vpcf";
const VENOM = { depth: 0, scratch: [] as Unit[] };

function findOwnModifier(t: Unit, modName: string, p: Unit, item: Item): CDOTA_Buff | undefined {
    for (const m of t.FindAllModifiersByName(modName)) {
        if (!m.IsNull() && m.GetCaster() === p && m.GetAbility() === item) return m;
    }
    return undefined;
}

function playJavelinFx(target: Unit): void {
    if (!Tw.allowImpactFx(0)) return;
    const fx = ParticleManager.CreateParticle(FX_JAVELIN_TGT, ParticleAttachment.ABSORIGIN_FOLLOW, target);
    setPfxControlEntHitloc(fx, 1, target);
    ParticleManager.ReleaseParticleIndex(fx);
}

@registerModifier(FILE, "modifier_ot_relic_orb_of_venom_poison")
class OrbOfVenomPoison extends RelicTimed {
    private owner?: OrbOfVenom;
    private ownerEpoch = 0;
    private roundEpoch = 0;
    private dmgPerStack = 0;
    private activeTickSec = 0;
    private contagionHit = 0;
    private contagionRadius = 0;
    private contagionCount = 0;
    private contagionSpreadPct = 0;

    IsDebuff(): boolean { return true; }
    IsPurgable(): boolean { return true; }
    GetEffectName(): string { return FX_ORB_VENOM; }
    GetEffectAttachType(): ParticleAttachment { return ParticleAttachment.ABSORIGIN_FOLLOW; }
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.TOOLTIP]; }
    OnTooltip(): number { return this.GetStackCount(); }

    public configure(
        owner: OrbOfVenom,
        epoch: number,
        roundEpoch: number,
        dmgPerStack: number,
        tickSec: number,
        contagionHit: number,
        contagionRadius: number,
        contagionCount: number,
        contagionSpreadPct: number,
    ): void {
        this.owner = owner;
        this.ownerEpoch = epoch;
        this.roundEpoch = roundEpoch;
        this.dmgPerStack = dmgPerStack;
        this.contagionHit = contagionHit;
        this.contagionRadius = contagionRadius;
        this.contagionCount = contagionCount;
        this.contagionSpreadPct = contagionSpreadPct;
        if (Tw.IS_SRV) {
            // Preserve the active tick cadence across stack refreshes; reschedule only on first arm or cadence change.
            const nextTick = tickSec > 0 ? math.max(0.1, tickSec) : 0;
            if (nextTick !== this.activeTickSec) {
                this.activeTickSec = nextTick;
                this.StartIntervalThink(nextTick > 0 ? nextTick : -1);
            }
        }
    }

    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetCaster();
        const t = this.GetParent();
        const item = this.GetAbility() as Item | undefined;
        const stacks = this.GetStackCount();
        const hub = Tw.getItemEventHub();
        if (
            p === undefined || p.IsNull() || !Tw.isEligibleCombatRecipient(t) ||
            item === undefined || item.IsNull() || stacks <= 0 ||
            this.roundEpoch !== Tw.itemRoundEpoch() ||
            this.owner === undefined || this.owner.IsNull() || !this.owner.isEpoch(this.ownerEpoch) ||
            hub === undefined || !hub.isUnitInActiveCombat(p)
        ) {
            this.Destroy();
            return;
        }
        if (t.IsInvulnerable() || t.IsOutOfGame() || t.IsMagicImmune() || t.IsDebuffImmune()) return;
        if (this.dmgPerStack > 0) {
            // `damage` is client_dmg -> raw base on server, scaled once by item potency with NO_SPELL_AMPLIFICATION.
            Tw.dealNoSpellAmpItemDamage(p, t, item, stacks * this.dmgPerStack, DamageTypes.MAGICAL);
        }
    }

    OnDestroy(): void {
        const stacks = Tw.IS_SRV ? this.GetStackCount() : 0;
        const t = this.GetParent();
        const p = this.GetCaster();
        const item = this.GetAbility() as Item | undefined;
        const owner = this.owner;
        const epoch = this.ownerEpoch;
        const rEpoch = this.roundEpoch;
        super.OnDestroy();
        // Death Contagion fires only on genuine combat death, never on expiry, purge, round cleanup, or dummy.
        // Uses VENOM.depth (independent of Relic R.depth) so Overdose lethal blows spread once without cascading.
        if (!Tw.IS_SRV || stacks <= 0 || VENOM.depth !== 0 || rEpoch !== Tw.itemRoundEpoch()) return;
        if (t === undefined || t.IsNull() || t.IsAlive() || t.IsReincarnating()) return;
        if (
            p === undefined || p.IsNull() || !p.IsAlive() || p.PassivesDisabled() || p.IsMuted() ||
            item === undefined || item.IsNull() || !Tw.isEquippedItemActiveUnmuted(p, item)
        ) return;
        if (owner === undefined || owner.IsNull() || !owner.isEpoch(epoch)) return;
        const hub = Tw.getItemEventHub();
        if (hub === undefined || !hub.isUnitInActiveCombat(p)) return;

        const limit = math.floor(this.contagionCount);
        const radius = Tw.resolveUnitEffectiveRadius(p, this.contagionRadius);
        if (limit <= 0 || radius <= 0) return;

        const spreadPct = math.max(0, math.min(100, this.contagionSpreadPct));
        const spreadStacks = spreadPct > 0 ? math.max(1, math.floor(stacks * spreadPct * 0.01)) : 0;
        const blast = stacks * this.contagionHit;
        const candidates = Tw.queryEnemiesSpatialOrFind(
            p.GetTeamNumber(), t.GetAbsOrigin(), radius, VENOM.scratch,
            UnitTargetFlags.NONE, FindOrder.CLOSEST,
        );
        VENOM.depth++;
        try {
            let hitCount = 0;
            for (const enemy of candidates) {
                if (
                    enemy === t || !Tw.isEligibleCombatRecipient(enemy) || enemy.IsBuilding() ||
                    enemy.IsOther() || enemy.IsInvulnerable() || enemy.IsOutOfGame() ||
                    enemy.IsMagicImmune() || enemy.IsDebuffImmune() ||
                    Tw.isBossConstructTarget(enemy) || enemy.GetTeamNumber() === p.GetTeamNumber()
                ) continue;
                if (hitCount === 0) Tw.playOneShotFollowFx(FX_ORB_VENOM_BURST, t, 0.35);
                if (blast > 0) {
                    Tw.dealNoSpellAmpItemDamage(p, enemy, item, blast, DamageTypes.MAGICAL);
                }
                if (spreadStacks > 0 && enemy.IsAlive() && !enemy.IsDebuffImmune() && !enemy.IsMagicImmune()) {
                    owner.applyStacks(p, enemy, item, spreadStacks);
                }
                if (++hitCount >= limit) break;
            }
        } finally {
            VENOM.scratch.length = 0;
            VENOM.depth--;
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_orb_of_venom")
class OrbOfVenom extends Relic {
    private epoch = 0;
    private tickDmg = 0;
    private tickSec = 0;
    private poisonDur = 0;
    private maxStacks = 0;

    protected cachePakItemSpecials(item: Item): void {
        super.cachePakItemSpecials(item);
        // `damage` is client_dmg -> raw unscaled base on server; cadence/duration/max_stacks are potency-scaled.
        this.tickDmg = Tw.ivBaseNoOverride(item, "damage", 0);
        this.tickSec = Tw.ivAllowZero(item, "tick_interval", 0);
        this.poisonDur = Tw.ivAllowZero(item, "poison_duration", 0);
        this.maxStacks = math.floor(Tw.ivAllowZero(item, "max_stacks", 0));
    }

    protected reset(): void { this.epoch++; }
    OnDestroy(): void { if (Tw.IS_SRV) this.epoch++; super.OnDestroy(); }
    public isEpoch(e: number): boolean { return this.epoch === e; }

    private findPoison(p: Unit, t: Unit): OrbOfVenomPoison | undefined {
        for (const m of t.FindAllModifiersByName("modifier_ot_relic_orb_of_venom_poison")) {
            if (!m.IsNull() && m.GetCaster() === p) return m as OrbOfVenomPoison;
        }
        return undefined;
    }

    public applyStacks(p: Unit, t: Unit, item: Item, add: number): OrbOfVenomPoison | undefined {
        if (this.maxStacks <= 0 || add <= 0) return undefined;
        const dur = Tw.scaleEnemyDebuffDur(p, t, this.poisonDur);
        if (dur <= 0.05) return undefined;
        let mod = this.findPoison(p, t);
        if (mod !== undefined && !mod.IsNull()) {
            mod.SetDuration(dur, true);
        } else {
            mod = t.AddNewModifier(p, item, "modifier_ot_relic_orb_of_venom_poison", { duration: dur }) as
                | OrbOfVenomPoison
                | undefined;
        }
        if (mod === undefined || mod.IsNull()) return undefined;
        mod.SetStackCount(math.min(this.maxStacks, math.max(0, mod.GetStackCount()) + add));
        mod.configure(
            this, this.epoch, Tw.itemRoundEpoch(), this.tickDmg, this.tickSec,
            this.v("hit"), this.v("radius"), this.v("count"), this.v("contagion_spread_pct"),
        );
        return mod;
    }

    protected hit(p: Unit, t: Unit, item: Item): void {
        if (this.maxStacks <= 0 || t.IsDebuffImmune() || t.IsMagicImmune()) return;
        const existing = this.findPoison(p, t);
        if (existing !== undefined && !existing.IsNull() && existing.GetStackCount() >= this.maxStacks) {
            const cur = existing.GetStackCount();
            const consumePct = math.max(0, math.min(100, this.v("overdose_consume_pct")));
            const consumed = math.floor(cur * consumePct * 0.01);
            const remain = math.min(this.maxStacks, math.max(0, cur - consumed));
            if (remain > 0) {
                const dur = Tw.scaleEnemyDebuffDur(p, t, this.poisonDur);
                existing.SetStackCount(remain);
                if (dur > 0.05) existing.SetDuration(dur, true);
                existing.configure(
                    this, this.epoch, Tw.itemRoundEpoch(), this.tickDmg, this.tickSec,
                    this.v("hit"), this.v("radius"), this.v("count"), this.v("contagion_spread_pct"),
                );
            } else {
                existing.SetStackCount(0);
                existing.Destroy();
            }
            Tw.playOneShotFollowFx(FX_ORB_VENOM_BURST, t, 0.3);
            this.damage(p, t, item, this.v("burst") + this.attackShare(p, t), DamageTypes.MAGICAL);
            if (t.IsAlive()) this.weaken(p, t, item, "move", this.v("slow"), this.v("duration"));
            return;
        }
        this.applyStacks(p, t, item, 1);
    }
}

@registerModifier(FILE, "modifier_ot_relic_javelin")
class Javelin extends Relic {
    protected bindPakHubSubscriptions(p: Unit, hub: Tw.LazyItemEventHub): void {
        super.bindPakHubSubscriptions(p, hub);
        hub.subscribeTarget(p, "ON_DEATH", this, this.reset);
    }

    protected reset(): void {
        this.showCount(0);
    }

    protected hit(p: Unit, t: Unit, item: Item): void {
        const need = math.floor(this.v("count"));
        if (need <= 0) return;
        const hits = this.GetStackCount() + 1;
        if (hits < need) {
            this.showCount(hits);
            return;
        }
        this.showCount(0);
        const armor = math.max(0, t.GetPhysicalArmorValue(false));
        const armorBonus = math.min(this.v("cap") + this.attackShare(p, t), armor * this.v("armor_factor"));
        playJavelinFx(t);
        // `ot_hit`, `ot_armor_factor`, `ot_cap`, `ot_attack_pct` are client_dmg/client_pct -> scaled once here.
        this.damage(p, t, item, this.v("hit") + armorBonus, DamageTypes.PURE);
    }
}

@registerModifier(FILE, "modifier_ot_relic_rod_of_atos")
class RodOfAtos extends Relic {
    private snared?: Unit;
    private boltsLeft = 0;
    private queuedCount = 0;
    private queuedCost = 0;
    private flightUntil = 0;

    protected reset(): void {
        this.StartIntervalThink(-1);
        this.snared = undefined;
        this.boltsLeft = 0;
        this.queuedCount = 0;
        this.queuedCost = 0;
        this.flightUntil = 0;
    }

    OnDestroy(): void {
        if (Tw.IS_SRV) this.reset();
        super.OnDestroy();
    }

    private fireResonance(p: Unit, t: Unit, item: Item, count: number, totalCost: number): void {
        if (
            !Tw.isEligibleCombatRecipient(t) || t.IsInvulnerable() || t.IsOutOfGame() ||
            t.IsMagicImmune() || t.IsDebuffImmune() || t.GetTeamNumber() === p.GetTeamNumber()
        ) return;
        // `ot_hit`, `ot_cost_pct`, `ot_pool_pct` are client_dmg/client_pct -> scaled once by Relic.damage (scaled=false).
        const base = count * this.v("hit") + totalCost * this.v("cost_pct") * 0.01;
        const radius = Tw.resolveUnitEffectiveRadius(p, this.v("radius"));
        const limit = math.max(0, math.floor(this.v("count")));
        const slow = this.v("slow");
        const slowDur = this.v("duration");
        const others: Unit[] = [];
        if (radius > 0 && limit > 0) {
            for (const cand of Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(), t.GetAbsOrigin(), radius, [], UnitTargetFlags.NONE, FindOrder.CLOSEST,
            )) {
                if (
                    cand === t || !Tw.isEligibleCombatRecipient(cand) || cand.IsInvulnerable() ||
                    cand.IsOutOfGame() || cand.IsBuilding() || cand.IsOther() ||
                    cand.IsDebuffImmune() || Tw.isBossConstructTarget(cand)
                ) continue;
                others.push(cand);
                if (others.length >= limit) break;
            }
        }
        if (Tw.allowImpactFx(0)) {
            const fx = ParticleManager.CreateParticle(FX_ATOS_RESONANCE, ParticleAttachment.ABSORIGIN_FOLLOW, t);
            setPfxControlEntHitloc(fx, 1, t);
            // Skywrath Arcana v2 Atos includes a continuous debuff child; tear down after the impact burst completes.
            Tw.destroyTimedParticle(fx, 0.75);
        }
        if (others.length === 0) {
            this.damage(p, t, item, base + count * p.GetMaxMana() * this.v("pool_pct") * 0.01);
            if (t.IsAlive()) this.weaken(p, t, item, "move", slow, slowDur);
            return;
        }
        this.damage(p, t, item, base);
        if (t.IsAlive()) this.weaken(p, t, item, "move", slow, slowDur);
        for (const other of others) {
            this.damage(p, other, item, base);
            if (other.IsAlive()) this.weaken(p, other, item, "move", slow, slowDur);
        }
    }

    protected cast(p: Unit, ab: Ability, item: Item, now: number, event: ModifierAbilityEvent): void {
        if (ab === item) {
            this.reset();
            const t = Tw.resolveItemCastTarget(event, true);
            if (!t || t.GetTeamNumber() === p.GetTeamNumber() || Tw.isBossConstructTarget(t)) return;
            const limit = math.floor(this.v("limit"));
            if (limit <= 0) return;
            this.snared = t;
            this.boltsLeft = limit;
            this.flightUntil = now + math.min(1.0, p.GetRangeToUnit(t) / 1500 + 0.35);
            return;
        }
        if (ab.IsItem() || this.snared === undefined || this.boltsLeft <= 0) return;
        const cost = Tw.itemProcManaCost(ab);
        if (cost <= 0) return;
        const t = this.snared;
        if (!Tw.isEligibleCombatRecipient(t)) {
            this.reset();
            return;
        }
        if (findOwnModifier(t, "modifier_rod_of_atos_debuff", p, item) !== undefined) {
            const totalCount = 1 + this.queuedCount;
            const totalCost = cost + this.queuedCost;
            this.queuedCount = 0;
            this.queuedCost = 0;
            this.StartIntervalThink(-1);
            this.boltsLeft--;
            this.fireResonance(p, t, item, totalCount, totalCost);
            if (this.boltsLeft <= 0) this.reset();
            return;
        }
        // Buffer spell cast during Atos projectile flight; Linken's/BKB blocks discard cleanly on timeout.
        if (now <= this.flightUntil) {
            this.boltsLeft--;
            this.queuedCount++;
            this.queuedCost += cost;
            if (this.queuedCount === 1) this.wakeAt(now + 0.12);
        } else {
            this.reset();
        }
    }

    protected tick(p: Unit, item: Item, now: number): void {
        const t = this.snared;
        if (t === undefined || this.queuedCount <= 0) return;
        if (!Tw.isEligibleCombatRecipient(t)) {
            this.reset();
            return;
        }
        if (findOwnModifier(t, "modifier_rod_of_atos_debuff", p, item) !== undefined) {
            const cnt = this.queuedCount;
            const cost = this.queuedCost;
            this.queuedCount = 0;
            this.queuedCost = 0;
            this.fireResonance(p, t, item, cnt, cost);
            if (this.boltsLeft <= 0) this.reset();
            return;
        }
        if (now < this.flightUntil) this.wakeAt(math.min(this.flightUntil, now + 0.12));
        else this.reset();
    }
}

@registerModifier(FILE, "modifier_ot_relic_cyclone")
class Cyclone extends Relic {
    private lifted?: Unit;
    private cycMod?: CDOTA_Buff;
    private landAt = 0;

    protected reset(): void {
        this.StartIntervalThink(-1);
        this.lifted = undefined;
        this.cycMod = undefined;
        this.landAt = 0;
    }

    OnDestroy(): void {
        if (Tw.IS_SRV) this.reset();
        super.OnDestroy();
    }

    protected cast(p: Unit, ab: Ability, item: Item, now: number, event: ModifierAbilityEvent): void {
        if (ab !== item) return;
        this.reset();
        const t = Tw.resolveItemCastTarget(event, true) ?? p;
        // Instant cast: Linken's/BKB blocks yield undefined -> zero timers, zero false triggers.
        const cyc = findOwnModifier(t, "modifier_eul_cyclone", p, item);
        if (cyc === undefined) return;
        this.lifted = t;
        this.cycMod = cyc;
        this.landAt = now + math.max(FrameTime(), cyc.GetRemainingTime());
        this.wakeAt(this.landAt + 2 * FrameTime());
    }

    protected tick(p: Unit, item: Item, now: number): void {
        const t = this.lifted;
        if (t === undefined) return;
        if (t.IsNull() || !t.IsAlive() || now > this.landAt + 0.6) {
            this.reset();
            return;
        }
        const cyc = this.cycMod;
        const activeCyc = cyc !== undefined && !cyc.IsNull() ? cyc : undefined;
        if (activeCyc !== undefined || (t !== p && t.IsInvulnerable())) {
            if (now < this.landAt + 0.5) {
                const rem = activeCyc !== undefined ? activeCyc.GetRemainingTime() : FrameTime();
                this.wakeAt(now + math.min(0.1, math.max(FrameTime(), rem)));
                return;
            }
            if (activeCyc !== undefined) {
                this.reset();
                return;
            }
        }
        this.reset();
        const refund = this.v("refund");
        if (refund > 0 && p.IsAlive()) {
            const cnt = p.GetAbilityCount();
            for (let i = 0; i < cnt; i++) {
                const sp = p.GetAbilityByIndex(i);
                if (
                    sp === undefined || sp.IsNull() || sp.GetLevel() <= 0 ||
                    sp.IsItem() || sp.IsPassive() || sp.IsHidden() || sp.IsToggle()
                ) continue;
                if (typeof sp.GetMaxAbilityCharges === "function" && sp.GetMaxAbilityCharges(math.max(0, sp.GetLevel() - 1)) > 0) {
                    continue;
                }
                const rem = sp.GetCooldownTimeRemaining();
                if (rem <= 0) continue;
                const after = rem - refund;
                sp.EndCooldown();
                if (after > 0) sp.StartCooldown(after);
            }
        }
        const maxMana = p.GetMaxMana();
        const manaPct = this.v("mana_pct");
        if (maxMana > 0 && manaPct > 0 && p.IsAlive()) {
            const restore = math.max(0, maxMana - p.GetMana()) * manaPct * 0.01;
            if (restore > 0) p.GiveMana(restore);
        }
        Tw.playOneShotFollowFx(FX_EULS_LAND, t, 0.2);
        const radius = Tw.resolveUnitEffectiveRadius(p, this.v("radius"));
        const limit = math.floor(this.v("limit"));
        const moveSlow = this.v("move");
        const atkSlow = this.v("speed");
        const dur = this.v("duration");
        if (radius > 0 && limit > 0 && dur > 0) {
            for (const enemy of this.near(p, t, radius, limit)) {
                if (moveSlow > 0) this.weaken(p, enemy, item, "move", moveSlow, dur);
                if (atkSlow > 0) this.weaken(p, enemy, item, "speed", atkSlow, dur);
            }
        }
    }
}
