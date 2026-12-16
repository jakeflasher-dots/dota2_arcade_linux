import { healthPercent } from "../shared/native_stat";
/** @both. Combat-only extensions to native neutral items. All state belongs to
 * the equipped companion, including pending casts and targets across ticks. */
import { registerModifier } from "../lib/dota_ts_adapter";
import { PassiveStatRelic, Relic } from "./ot_relic_core";
import * as Tw from "./ot_timewarped_common";

const FILE = "items/ot_relic_outlands.lua";
type Unit = CDOTA_BaseNPC;
type Item = CDOTA_Item;
type Spell = CDOTABaseAbility;

function distanceSq(p: Unit, t: Unit): number {
    const a = p.GetAbsOrigin();
    const b = t.GetAbsOrigin();
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return dx * dx + dy * dy;
}

function enemyTarget(p: Unit, event: ModifierAbilityEvent, allowItems: boolean): Unit | undefined {
    const t = Tw.resolveItemCastTarget(event, allowItems);
    if (!t || t.GetTeamNumber() === p.GetTeamNumber() || Tw.isBossConstructTarget(t)) return undefined;
    return t;
}

@registerModifier(FILE, "modifier_ot_relic_rippers_lash")
class RippersLash extends Relic {
    private remaining = 0;
    private expires = 0;
    private isolated?: Unit;
    private streak = 0;
    private attack = 0;

    protected reset(): void { this.remaining = 0; this.isolated = undefined; }

    protected cast(p: Unit, ab: Spell, item: Item, now: number): void {
        if (ab !== item) return;
        this.isolated = undefined;
        this.attack = this.attackShare(p);
        this.remaining = this.v("count");
        this.expires = now + this.v("window");
    }

    protected hit(p: Unit, t: Unit, item: Item, now: number): void {
        if (this.remaining <= 0 || now > this.expires) return;
        this.remaining--;
        const others = this.near(p, t, this.v("radius"), this.v("limit"), t);
        if (others.length === 0) {
            this.streak = this.isolated === t ? this.streak + 1 : 1;
            this.isolated = t;
            this.damage(p, t, item, this.v("hit") + this.attack * this.streak, DamageTypes.PHYSICAL);
            return;
        }
        this.isolated = undefined;
        const damage = this.v("hit") + this.attack;
        for (const other of others) {
            this.damage(p, other, item, damage, DamageTypes.PHYSICAL);
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_psychic_headband")
class PsychicHeadband extends Relic {
    private target?: Unit;
    private initial = 0;
    private when = 0;
    private farBonus = 0;

    protected reset(): void { this.target = undefined; }

    protected cast(p: Unit, ab: Spell, item: Item, now: number, event: ModifierAbilityEvent): void {
        if (ab !== item) return;
        this.target = enemyTarget(p, event, true);
        if (this.target === undefined) return;
        this.initial = math.sqrt(distanceSq(p, this.target));
        this.farBonus = p.GetMaxMana() * this.v("mana_pct") * 0.01;
        this.when = now + this.v("delay");
        this.wakeAt(this.when);
    }

    protected tick(p: Unit, item: Item, now: number): void {
        const t = this.target;
        if (t === undefined || now < this.when) return;
        this.target = undefined;
        if (!Tw.isEligibleCombatRecipient(t) || now > this.when + 0.5) return;
        const gap = math.sqrt(distanceSq(p, t)) - this.initial;
        const steps = math.floor(gap / math.max(1, this.v("step")));
        if (steps <= 0) return;
        const bonus = gap >= this.v("far") ? this.farBonus : 0;
        this.damage(p, t, item, math.min(this.v("limit"), steps * this.v("hit")) + bonus);
    }
}

@registerModifier(FILE, "modifier_ot_relic_ogre_seal_totem")
class OgreSealTotem extends Relic {
    private landing = 0;
    private missingBonus = 0;

    protected reset(): void { this.landing = 0; }

    protected cast(p: Unit, ab: Spell, item: Item, now: number): void {
        if (ab !== item) return;
        this.missingBonus = math.max(0, p.GetMaxHealth() - p.GetHealth()) * this.v("missing_pct") * 0.01;
        this.landing = now + this.v("delay");
        this.wakeAt(this.landing);
    }

    protected tick(p: Unit, item: Item, now: number): void {
        if (this.landing === 0 || now < this.landing) return;
        // More bounces can outlast the initial delay at high potency.
        if (p.IsCurrentlyHorizontalMotionControlled() || p.IsCurrentlyVerticalMotionControlled()) {
            this.landing = now;
            this.wakeAt(now + 0.25);
            return;
        }
        const landed = this.landing;
        this.landing = 0;
        if (now > landed + 0.5) return;
        const count = this.near(p, p, this.v("radius"), this.v("limit")).length;
        if (count > 0) this.guard(p, item, count * (this.v("armor") + this.missingBonus), this.v("duration"));
    }
}

@registerModifier(FILE, "modifier_ot_relic_outworld_staff")
class OutworldStaff extends Relic {
    private expires = 0;

    protected reset(): void { this.expires = 0; }

    protected cast(p: Unit, ab: Spell, item: Item, now: number): void {
        if (ab === item) {
            this.expires = now + this.v("window");
        } else if (!ab.IsItem() && now < this.expires) {
            this.expires = 0;
            this.heal(p, item, p.GetMaxHealth() * this.v("heal") * 0.01);
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_doubloon")
class Doubloon extends Relic {
    private conversion = 0;

    protected cachePakItemSpecials(item: Item): void {
        super.cachePakItemSpecials(item);
        this.conversion = Tw.ivAllowZero(item, "missing_restore_pct") * 0.01;
    }

    protected cast(p: Unit, ab: Spell, item: Item): void {
        if (ab.IsItem()) return;
        const hp = p.GetMaxHealth();
        const mp = p.GetMaxMana();
        const health = p.GetHealth();
        const mana = p.GetMana();
        if (health >= hp && mana >= mp) return;
        const share = this.v("restore") * 0.01;
        if (mp <= 0 || health * mp < mana * hp) {
            this.heal(p, item, hp * share + (hp - health) * this.conversion);
        } else {
            p.GiveMana(mp * share + (mp - mana) * this.conversion);
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_gale_guard")
class GaleGuard extends Relic {
    private windowEnds = 0;
    private speedEnds = 0;
    private stacks = 0;
    private taken = 0;
    private hitsLeft = 0;

    protected reset(): void { this.windowEnds = 0; this.stacks = 0; }

    protected cast(_p: Unit, ab: Spell, item: Item, now: number): void {
        if (ab !== item) return;
        this.windowEnds = now + this.v("window");
        this.taken = 0;
        this.hitsLeft = this.v("guard_hits");
    }

    protected hurt(p: Unit, t: Unit, item: Item, now: number, event: ModifierInstanceEvent): void {
        if (now >= this.windowEnds || event.damage_category !== DamageCategory.ATTACK) return;
        if (now >= this.speedEnds) {
            this.stacks = 0;
            this.taken = 0;
            if (this.hitsLeft > 0) this.hitsLeft = this.v("guard_hits");
        }
        this.stacks = math.min(this.v("limit"), this.stacks + 1);
        this.speedEnds = now + this.v("duration");
        this.weaken(p, t, item, "move", this.stacks * this.v("move"), this.v("duration"));
        // A higher slow ceiling must not delay the barrier.
        if (this.hitsLeft <= 0) return;
        this.taken += event.damage;
        if (--this.hitsLeft > 0) return;
        this.guard(p, item, this.taken * this.v("return_pct") * 0.01, this.v("duration"));
    }
}

@registerModifier(FILE, "modifier_ot_relic_black_powder_bag")
class BlackPowderBag extends Relic {
    private radiusSq = 0;

    protected cachePakItemSpecials(item: Item): void {
        super.cachePakItemSpecials(item);
        const radius = Tw.ivAllowZero(item, "radius", 0);
        this.radiusSq = radius * radius;
    }

    protected hurt(p: Unit, t: Unit, item: Item, _now: number, event: ModifierInstanceEvent): void {
        if (event.damage_category !== DamageCategory.ATTACK || t.IsMagicImmune() || t.IsDebuffImmune()) return;
        // Share the native explosion's edge, so a hit can't be both near and far.
        if (distanceSq(p, t) > this.radiusSq) {
            const loss = this.v("attack") + event.damage * this.v("loss_pct") * 0.01;
            this.weaken(p, t, item, "attack", loss, this.v("duration"));
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_crippling_crossbow")
class CripplingCrossbow extends Relic {
    private target?: Unit;
    private firedBy?: Item;
    private expires = 0;
    private hits = 0;

    protected reset(): void { this.target = undefined; this.firedBy = undefined; }

    protected cast(p: Unit, ab: Spell, item: Item, now: number, event: ModifierAbilityEvent): void {
        if (ab !== item) return;
        this.target = enemyTarget(p, event, true);
        this.firedBy = this.target ? item : undefined;
        this.expires = now + this.v("window");
        this.hits = 0;
    }

    protected hit(p: Unit, t: Unit, _item: Item, now: number): void {
        const item = this.firedBy;
        if (item === undefined) return;
        if (now > this.expires || !Tw.isEquippedItemActiveUnmuted(p, item) || item.GetCaster() !== p ||
            p.GetItemInSlot(item.GetItemSlot()) !== item) {
            this.reset();
            return;
        }
        if (t !== this.target) return;
        this.hits++;
        if (this.hits < this.v("count")) return;
        this.reset();
        const remaining = item.GetCooldownTimeRemaining();
        const reduced = remaining - this.v("refund");
        if (remaining > 0) {
            item.EndCooldown();
            if (reduced > 0) item.StartCooldown(reduced);
        }
        if (reduced <= 0) {
            const bolt = p.GetAverageTrueAttackDamage(undefined) * this.v("bolt_pct") * 0.01;
            this.damage(p, t, item, bolt, DamageTypes.PHYSICAL);
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_martyrs_plate")
class MartyrsPlate extends Relic {
    private activeUntil = 0;
    private stored = 0;
    private expires = 0;
    private stacks = 0;

    protected reset(): void {
        this.activeUntil = 0;
        this.stored = 0;
        this.stacks = 0;
    }

    protected cast(_p: Unit, ab: Spell, item: Item, now: number): void {
        if (ab !== item) return;
        this.activeUntil = now + Tw.ivAllowZero(item, "duration", 0);
    }

    protected hurt(p: Unit, _t: Unit, item: Item, now: number, event: ModifierInstanceEvent): void {
        if (event.damage_type !== DamageTypes.MAGICAL) return;
        const active = now < this.activeUntil;
        this.stored += event.damage * (active ? this.v("multiplier") : 1);
        const cost = this.v("threshold");
        if (cost <= 0) return;
        if (this.stored < cost) return;
        const gained = math.floor(this.stored / cost);
        this.stored -= gained * cost;
        if (now >= this.expires) this.stacks = 0;
        this.stacks = math.min(this.v("limit"), this.stacks + gained);
        this.expires = now + this.v("duration");
        const burst = active && gained > 1 ? event.damage * this.v("burst_pct") * 0.01 : 0;
        this.heal(p, item, this.stacks * this.v("regen") + burst);
    }
}

@registerModifier(FILE, "modifier_ot_relic_pyrrhic_cloak")
class PyrrhicCloak extends Relic {
    private marked?: Unit;
    private expires = 0;

    protected reset(): void { this.marked = undefined; }

    protected cast(p: Unit, ab: Spell, item: Item, now: number, event: ModifierAbilityEvent): void {
        if (ab !== item) return;
        const t = enemyTarget(p, event, true);
        this.marked = t !== undefined && t.HasModifier("modifier_item_pyrrhic_cloak_target") ? t : undefined;
        this.expires = now + Tw.ivAllowZero(item, "damage_time", 0);
    }

    protected kill(p: Unit, t: Unit, item: Item, now: number): void {
        if (t !== this.marked || now > this.expires) return;
        this.marked = undefined;
        this.heal(p, item, (p.GetMaxHealth() - p.GetHealth()) * this.v("heal") * 0.01);
    }
}

@registerModifier(FILE, "modifier_ot_relic_ceremonial_robe")
class CeremonialRobe extends Relic {
    protected kill(p: Unit, t: Unit, item: Item): void {
        const range = this.v("dist");
        if (distanceSq(p, t) > range * range) return;
        const enemies = this.near(p, t, this.v("radius"), this.v("limit"), t);
        if (enemies.length === 0) return;
        const bonus = math.min(t.GetMaxHealth() * this.v("victim_pct"), p.GetMaxMana() * this.v("mana_pct")) * 0.01;
        const damage = this.v("hit") + bonus;
        for (const enemy of enemies) this.damage(p, enemy, item, damage);
    }
}

@registerModifier(FILE, "modifier_ot_relic_spy_gadget")
class SpyGadget extends PassiveStatRelic {
    protected cachePakItemSpecials(item: CDOTA_Item): void {
        super.cachePakItemSpecials(item);
        this.syncPassiveStats(Tw.ivAllowZero(item, "wearer_attack_range"), Tw.ivAllowZero(item, "wearer_cast_range"));
    }
    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.ATTACK_RANGE_BONUS, ModifierFunction.CAST_RANGE_BONUS_STACKING];
    }
    GetModifierAttackRangeBonus(): number { return this.GetParent().IsRangedAttacker() ? this.passiveA : 0; }
    GetModifierCastRangeBonusStacking(): number { return this.passiveB; }

    protected cast(p: Unit, _ab: Spell, item: Item, _now: number, event: ModifierAbilityEvent): void {
        const t = enemyTarget(p, event, false);
        if (t === undefined) return;
        const range = this.v("dist");
        const distSq = distanceSq(p, t);
        if (distSq < range * range) return;
        const steps = math.min(this.v("limit"), math.floor((math.sqrt(distSq) - range) / math.max(1, this.v("step"))));
        const bonus = steps > 0 ? steps * this.attackShare(p) : 0;
        this.damage(p, t, item, this.v("range") + bonus, DamageTypes.PHYSICAL, true);
        this.weaken(p, t, item, "speed", this.v("speed"), this.v("duration"));
    }
}

@registerModifier(FILE, "modifier_ot_relic_dezun_bloodrite")
class DezunBloodrite extends Relic {
    private bonus = 0;
    private expires = 0;

    protected reset(): void { this.bonus = 0; }

    protected cast(p: Unit, ab: Spell, _item: Item, now: number): void {
        if (ab.IsItem()) return;
        const cost = Tw.itemProcManaCost(ab);
        if (cost <= 0) return;
        const spent = cost * this.v("ratio") * 0.01;
        const missing = math.max(0, p.GetMaxHealth() - p.GetHealth());
        this.bonus = math.min(this.v("limit"), spent) + math.min(spent, missing * this.v("blood_pct") * 0.01);
        this.expires = now + this.v("window");
    }

    protected hit(p: Unit, t: Unit, item: Item, now: number): void {
        if (this.bonus <= 0 || now > this.expires) return;
        const bonus = this.bonus;
        this.bonus = 0;
        this.damage(p, t, item, bonus);
    }
}

@registerModifier(FILE, "modifier_ot_relic_ascetic_cap")
class AsceticCap extends Relic {
    private controlled = false;
    private wounds = 0;

    protected reset(): void { this.controlled = false; this.wounds = 0; }

    protected hurt(p: Unit, _t: Unit, _item: Item, _now: number, event: ModifierInstanceEvent): void {
        if (!p.IsStunned() && !p.IsSilenced()) return;
        this.controlled = true;
        this.wounds += event.damage;
    }

    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.ON_STATE_CHANGED]; }
    OnStateChanged(event: ModifierUnitEvent): void {
        if (!Tw.IS_SRV || event.unit !== this.GetParent()) return;
        const p = event.unit;
        const item = this.active(p);
        if (!item) return;
        const wasControlled = this.controlled;
        this.controlled = p.IsStunned() || p.IsSilenced();
        if (!wasControlled || this.controlled) return;
        const taken = this.wounds;
        this.wounds = 0;
        const guard = this.v("speed") + taken * this.v("guard_pct") * 0.01;
        const strike = this.v("attack") + taken * this.v("strike_pct") * 0.01;
        this.guard(p, item, guard, this.v("duration"));
        this.armStrike(p, item, strike, this.v("duration"));
    }
}

@registerModifier(FILE, "modifier_ot_relic_illusionsts_cape")
class IllusionistsCape extends Relic {
    protected cast(p: Unit, ab: Spell, item: Item): void {
        if (ab !== item || p.IsIllusion()) return;
        ProjectileManager.ProjectileDodge(p);
        this.guard(p, item, p.GetMaxHealth() * this.v("move") * 0.01, this.v("duration"));
    }
}

@registerModifier(FILE, "modifier_ot_relic_avianas_feather")
class AvianasFeather extends Relic {
    private takeoff?: Vector;
    private paid = false;
    private threshold = 0;

    protected cachePakItemSpecials(item: Item): void {
        super.cachePakItemSpecials(item);
        this.threshold = Tw.ivAllowZero(item, "flight_threshold");
    }

    protected reset(): void { this.takeoff = undefined; this.paid = false; }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.ON_HEALTH_GAINED, ModifierFunction.ON_STATE_CHANGED];
    }
    OnHealthGained(event: ModifierHealEvent): void {
        if (Tw.IS_SRV && this.takeoff && event.unit === this.GetParent() &&
            healthPercent(event.unit) >= this.threshold) this.reset();
    }
    OnStateChanged(event: ModifierUnitEvent): void {
        if (Tw.IS_SRV && event.unit === this.GetParent() && this.active(event.unit)) this.observe(event.unit);
    }
    protected hurt(p: Unit): void { this.observe(p); }
    private observe(p: Unit): void {
        if (healthPercent(p) >= this.threshold) this.reset();
        else if (!this.takeoff) {
            this.takeoff = p.GetAbsOrigin();
            this.wakeAt(GameRules.GetGameTime() + 0.25);
        }
    }
    protected tick(p: Unit, item: Item, now: number): void {
        if (!this.takeoff || this.paid) return;
        const pos = p.GetAbsOrigin();
        const dx = pos.x - this.takeoff.x;
        const dy = pos.y - this.takeoff.y;
        const range = this.v("dist");
        if (dx * dx + dy * dy < range * range) {
            this.wakeAt(now + 0.25);
            return;
        }
        this.paid = true;
        this.heal(p, item, p.GetMaxHealth() * this.v("heal") * 0.01);
    }
}

@registerModifier(FILE, "modifier_ot_relic_flayers_bota")
class FlayersBota extends Relic {
    private activeUntil = 0;
    private focus?: Unit;
    private hits = 0;

    protected reset(): void { this.activeUntil = 0; this.focus = undefined; this.showCount(0); }

    protected cast(p: Unit, ab: Spell, item: Item, now: number): void {
        if (ab !== item) return;
        const duration = Tw.ivAllowZero(item, "duration", 0);
        this.activeUntil = now + duration;
        this.focus = undefined;
        const strike = Tw.ivAllowZero(item, "strike_flat") + p.GetAverageTrueAttackDamage(undefined) * Tw.ivAllowZero(item, "strike_pct") * 0.01;
        this.armStrike(p, item, strike, duration);
    }

    protected kill(_p: Unit, t: Unit, _item: Item, now: number): void {
        if (now < this.activeUntil && !Tw.isHeroOrLeaderThreat(t)) {
            this.showCount(math.min(this.v("limit"), this.GetStackCount() + 1));
        }
    }

    protected hit(p: Unit, t: Unit, item: Item, now: number): void {
        const stacks = this.GetStackCount();
        const active = now < this.activeUntil;
        if (!active && stacks <= 0) return;
        if (this.focus !== t && !Tw.isHeroOrLeaderThreat(t)) {
            this.focus = undefined;
            return;
        }
        // A charge earned by this attack belongs to the next leader hit.
        let earned = 0;
        if (active) {
            this.hits = this.focus === t ? this.hits + 1 : 1;
            this.focus = t;
            if (this.hits >= this.v("focus")) {
                this.hits = 0;
                earned = 1;
            }
        }
        if (earned !== stacks) this.showCount(earned);
        if (stacks <= 0) return;
        const damage = this.v("hit") + this.attackShare(p);
        this.damage(p, t, item, stacks * damage, DamageTypes.PHYSICAL);
    }
}

@registerModifier(FILE, "modifier_ot_relic_rattlecage")
class Rattlecage extends Relic {
    // Keep at most one recent hit per attacker in a bounded rolling window.
    private sources: Unit[] = [];
    private seenAt: number[] = [];
    private leader?: Unit;
    private leaderUntil = 0;
    private damageLeft = 0;

    protected reset(): void { this.sources.length = 0; this.seenAt.length = 0; this.leader = undefined; }

    protected hurt(p: Unit, t: Unit, item: Item, now: number, event: ModifierInstanceEvent): void {
        const window = this.v("window");
        const cutoff = now - window;
        // One heavy attacker can also trigger the slow. Snapshot the health
        // threshold on its first hit and require a second hit within the window.
        let heavy = false;
        if (this.leader === t || Tw.isHeroOrLeaderThreat(t)) {
            if (this.leader !== t || now > this.leaderUntil) {
                this.leader = t;
                this.leaderUntil = now + window;
                this.damageLeft = p.GetMaxHealth() * this.v("heavy_pct") * 0.01 - event.damage;
            } else {
                this.damageLeft -= event.damage;
                heavy = this.damageLeft <= 0;
            }
        }
        let kept = 0;
        for (let i = 0; i < this.sources.length; i++) {
            const old = this.sources[i];
            if (old === t || this.seenAt[i] < cutoff || !Tw.isEligibleCombatRecipient(old)) continue;
            this.sources[kept] = old;
            this.seenAt[kept] = this.seenAt[i];
            kept++;
        }
        this.sources.length = kept;
        this.seenAt.length = kept;
        this.sources.push(t);
        this.seenAt.push(now);
        const count = math.max(1, this.v("count"));
        if (this.sources.length < count) {
            if (heavy) {
                this.weaken(p, t, item, "speed", this.v("slow"), this.v("duration"));
                this.reset();
            }
            return;
        }
        // A potency change can reduce the required count between hits.
        // Consume one group, including the current attacker, then start fresh.
        for (let i = this.sources.length - count; i < this.sources.length; i++) {
            this.weaken(p, this.sources[i], item, "speed", this.v("slow"), this.v("duration"));
        }
        this.reset();
    }
}

@registerModifier(FILE, "modifier_ot_relic_claszian_timepiece")
class ClaszianTimepiece extends Relic {
    private due = 0;

    protected reset(): void { this.due = 0; }

    protected cast(_p: Unit, ab: Spell, _item: Item, now: number): void {
        if (ab.IsItem()) return;
        this.due = now + this.v("wait");
        this.wakeAt(this.due);
    }

    protected tick(p: Unit, item: Item, now: number): void {
        if (this.due === 0 || now < this.due) return;
        const due = this.due;
        this.due = 0;
        if (now <= due + 0.5) {
            const amount = p.GetMaxMana() * this.v("amp") * 0.01;
            this.guard(p, item, amount, this.v("duration"));
        }
    }
}
