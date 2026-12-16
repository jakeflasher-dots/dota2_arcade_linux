import { healthPercent } from "../shared/native_stat";
/** @both. Combat-local effects for the first three historical item tiers. */
import { registerModifier } from "../lib/dota_ts_adapter";
import * as Tw from "./ot_timewarped_common";
import { PassiveStatRelic, Relic, RelicTimed } from "./ot_relic_core";

const FILE = "items/ot_relic_openers.lua";

@registerModifier(FILE, "modifier_ot_relic_poor_mans_shield")
class PoorMansShield extends Relic {
    private impacts: number[] = [];

    protected reset(): void {
        this.impacts.length = 0;
    }

    protected hurt(p: CDOTA_BaseNPC, _t: CDOTA_BaseNPC, item: CDOTA_Item, now: number, event: ModifierInstanceEvent): void {
        if (event.damage_category !== DamageCategory.ATTACK) return;
        // The required count can change mid-fight as attributes change.
        const count = math.max(1, this.v("count"));
        this.impacts.push(now);
        while (this.impacts.length > count) this.impacts.shift();
        if (this.impacts.length === count && now - this.impacts[0] <= this.v("window")) {
            const impact = math.min(event.damage, p.GetMaxHealth() * this.v("impact_limit") * 0.01);
            this.guard(p, item, this.v("armor") + impact * this.v("impact_pct") * 0.01, this.v("duration"));
            this.impacts.length = 0;
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_iron_talon")
class IronTalon extends Relic {
    private prey?: CDOTA_BaseNPC;
    private pursuitUntil = 0;
    private quarry?: CDOTA_BaseNPC;
    private blows = 0;

    protected reset(): void {
        this.prey = undefined;
        this.pursuitUntil = 0;
        this.quarry = undefined;
        this.blows = 0;
    }

    protected cast(_p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number, event: ModifierAbilityEvent): void {
        if (ab !== item) return;
        this.prey = Tw.resolveItemCastTarget(event, true);
        this.pursuitUntil = now + this.v("window");
    }

    protected kill(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        if (now >= this.pursuitUntil || this.prey !== t) return;
        this.prey = undefined;
        this.pursue(p, item);
    }

    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item): void {
        if (t !== this.quarry) {
            this.quarry = t;
            this.blows = 0;
        }
        if (!Tw.isHeroOrLeaderThreat(t) || ++this.blows < this.v("hunt_hits")) return;
        this.blows = 0;
        this.pursue(p, item);
    }

    private pursue(p: CDOTA_BaseNPC, item: CDOTA_Item): void {
        this.heal(p, item, this.v("heal") + (p.GetMaxHealth() - p.GetHealth()) * this.v("missing_pct") * 0.01);
        this.armStrike(p, item, this.v("speed") + this.attackShare(p), this.v("duration"));
    }
}

@registerModifier(FILE, "modifier_ot_relic_ring_of_aquila")
class RingOfAquila extends PassiveStatRelic {
    protected cachePakItemSpecials(item: CDOTA_Item): void {
        super.cachePakItemSpecials(item);
        this.syncPassiveStats(Tw.ivAllowZero(item, "wearer_armor"), Tw.ivAllowZero(item, "wearer_mana_regen"));
    }
    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.PHYSICAL_ARMOR_BONUS, ModifierFunction.MANA_REGEN_CONSTANT];
    }
    GetModifierPhysicalArmorBonus(): number { return this.passiveA; }
    GetModifierConstantManaRegen(): number { return this.passiveB; }

    private focus?: CDOTA_BaseNPC;
    private sequence = 0;

    protected reset(): void {
        this.focus = undefined;
        this.sequence = 0;
    }

    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        this.sequence = t === this.focus ? this.sequence + 1 : 1;
        this.focus = t;
        if (this.sequence >= this.v("count")) {
            this.sequence = 0;
            const mana = this.v("mana") + p.GetMaxMana() * this.v("pool_pct") * 0.01;
            const surplus = mana - (p.GetMaxMana() - p.GetMana());
            p.GiveMana(mana);
            if (surplus > 0) this.guard(p, item, surplus * this.v("overflow_pct") * 0.01, this.v("duration"));
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_arcane_ring")
class ArcaneRing extends Relic {
    private refundUntil = 0;

    protected reset(): void { this.refundUntil = 0; }

    protected cast(p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number): void {
        if (ab === item) {
            this.refundUntil = now + this.v("window");
        } else if (!ab.IsItem() && now < this.refundUntil) {
            const cost = Tw.itemProcManaCost(ab);
            if (cost <= 0) return;
            this.refundUntil = 0;
            p.GiveMana(math.min(this.v("cap") + p.GetMaxMana() * this.v("pool_pct") * 0.01, cost * this.v("refund") * 0.01));
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_vambrace")
class Vambrace extends Relic {
    protected cast(p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number): void {
        if (ab.IsItem()) return;
        const low = math.min(Tw.safeGetUnitAttr(p, "str"), Tw.safeGetUnitAttr(p, "agi"), Tw.safeGetUnitAttr(p, "int"));
        const step = this.v("step");
        const bonus = step > 0 ? math.floor(low / step) * this.v("per") : 0;
        const pct = math.min(this.v("cap"), this.v("base") + bonus);
        this.guard(p, item, p.GetMaxHealth() * pct * 0.01, this.v("duration"));
    }
}

@registerModifier(FILE, "modifier_ot_relic_imp_claw")
class ImpClaw extends Relic {
    private lastPrey?: CDOTA_BaseNPC;

    protected reset(): void { this.lastPrey = undefined; }

    protected cast(_p: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        if (!ab.IsItem() && Tw.itemProcManaCost(ab) > 0) this.lastPrey = undefined;
    }

    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        if (this.lastPrey === t) return;
        this.lastPrey = t;
        if (healthPercent(t) > this.v("hp")) {
            this.damage(p, t, item, this.v("hit") + this.attackShare(p, t), DamageTypes.PHYSICAL);
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_essence_ring")
class EssenceRing extends Relic {
    private healingAt = 0;
    private reserve = 0;

    protected reset(): void { this.healingAt = 0; }

    protected cast(_p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number): void {
        if (ab !== item) return;
        this.healingAt = now + this.v("delay");
        this.wakeAt(this.healingAt);
        this.reserve = _p.GetMaxMana() * this.v("pool_pct") * 0.01;
        this.guard(_p, item, Tw.ivAllowZero(item, "essence_shield"), Tw.ivAllowZero(item, "health_gain_duration"));
    }

    protected tick(p: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        if (this.healingAt === 0 || now < this.healingAt) return;
        const due = this.healingAt;
        this.healingAt = 0;
        if (now > due + 0.5) return;
        const missing = math.max(0, p.GetMaxHealth() - p.GetHealth());
        this.heal(p, item, math.min(this.v("cap") + this.reserve, missing * this.v("heal") * 0.01));
    }
}

@registerModifier(FILE, "modifier_ot_relic_vampire_fangs")
class VampireFangs extends Relic {
    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        if (healthPercent(t) <= healthPercent(p)) return;
        const bite = this.v("hit") + (p.GetMaxHealth() - p.GetHealth()) * this.v("missing_pct") * 0.01;
        const dealt = this.damage(p, t, item, bite, DamageTypes.PHYSICAL);
        if (dealt > 0) this.heal(p, item, dealt * this.v("heal") * 0.01);
    }
}

@registerModifier(FILE, "modifier_ot_relic_craggy_coat")
class CraggyCoat extends Relic {
    private stealUntil = 0;

    protected reset(): void { this.stealUntil = 0; }

    protected cast(_p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number): void {
        if (ab !== item) return;
        this.stealUntil = now + this.v("window");
        this.guard(_p, item, Tw.ivAllowZero(item, "coat_shield"), Tw.ivAllowZero(item, "active_duration"));
    }

    protected hurt(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item, now: number, event: ModifierInstanceEvent): void {
        if (now >= this.stealUntil || event.damage_category !== DamageCategory.ATTACK || t.IsDebuffImmune() || t.IsMagicImmune() ||
            p.GetRangeToUnit(t) > this.v("radius")) return;
        this.weaken(p, t, item, "attack", this.v("attack"), this.v("duration"));
        const riposte = this.v("attack") + math.max(0, p.GetPhysicalArmorValue(false)) * this.v("armor_factor");
        this.armStrike(p, item, riposte, this.v("duration"));
    }
}

@registerModifier(FILE, "modifier_ot_relic_quickening_charm")
class QuickeningCharm extends Relic {
    private chainUntil = 0;

    protected reset(): void { this.chainUntil = 0; }

    protected cast(p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number): void {
        if (ab.IsItem()) {
            this.chainUntil = now + this.v("window");
        } else if (now < this.chainUntil) {
            this.chainUntil = 0;
            const cost = Tw.itemProcManaCost(ab);
            this.armStrike(p, item, this.v("speed") + cost * this.v("cost_pct") * 0.01, this.v("duration"));
            p.GiveMana(cost * this.v("move") * 0.01);
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_titan_sliver")
class TitanSliver extends Relic {
    private impactUntil = 0;

    protected reset(): void { this.impactUntil = 0; }

    protected hurt(_p: CDOTA_BaseNPC, _t: CDOTA_BaseNPC, _item: CDOTA_Item, now: number, event: ModifierInstanceEvent): void {
        if (event.damage_type === DamageTypes.MAGICAL) this.impactUntil = now + this.v("window");
    }

    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        if (now >= this.impactUntil) return;
        const armor = p.GetPhysicalArmorValue(false);
        if (armor <= 0) return;
        this.impactUntil = 0;
        this.damage(p, t, item, math.min(this.v("cap") + p.GetMaxHealth() * this.v("hp_pct") * 0.01, armor * this.v("factor")), DamageTypes.PHYSICAL);
    }
}

@registerModifier(FILE, "modifier_ot_relic_spider_legs")
class SpiderLegs extends Relic {
    private webUntil = 0;
    private originX = 0;
    private originY = 0;

    protected reset(): void { this.webUntil = 0; }

    protected cast(p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number): void {
        if (ab !== item) return;
        const pos = p.GetAbsOrigin();
        this.originX = pos.x;
        this.originY = pos.y;
        this.webUntil = now + this.v("window");
    }

    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        if (now >= this.webUntil || t.IsDebuffImmune() || t.IsMagicImmune()) return;
        const pos = p.GetAbsOrigin();
        const dx = pos.x - this.originX;
        const dy = pos.y - this.originY;
        const distance = this.v("distance");
        if (dx * dx + dy * dy < distance * distance) return;
        this.webUntil = 0;
        t.AddNewModifier(p, item, "modifier_rooted", { duration: Tw.scaleEnemyDebuffDur(p, t, this.v("root")) });
    }
}

@registerModifier(FILE, "modifier_ot_relic_paladin_sword")
class PaladinSword extends Relic {
    private recovering = false;

    protected reset(): void { this.recovering = false; }

    protected hurt(p: CDOTA_BaseNPC): void {
        if (healthPercent(p) <= this.v("low")) this.recovering = true;
    }

    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.ON_HEALTH_GAINED]; }
    OnHealthGained(event: ModifierHealEvent): void {
        if (!Tw.IS_SRV || !this.recovering || event.unit !== this.GetParent()) return;
        const p = event.unit;
        const item = this.active(p);
        if (!item || !this.recovering || healthPercent(p) < this.v("high")) return;
        this.recovering = false;
        const shield = p.GetMaxHealth() * this.v("status") * 0.01;
        this.armStrike(p, item, this.v("attack") + shield * this.v("shield_share") * 0.01, this.v("duration"));
        this.guard(p, item, shield, this.v("duration"));
    }
}

@registerModifier(FILE, "modifier_ot_relic_nemesis_curse")
class NemesisCurse extends Relic {
    private aggressor?: CDOTA_BaseNPC;
    private taken = 0;
    private revengeUntil = 0;

    protected reset(): void {
        this.aggressor = undefined;
        this.taken = 0;
        this.revengeUntil = 0;
    }

    protected hurt(_p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, _item: CDOTA_Item, now: number, event: ModifierInstanceEvent): void {
        this.aggressor = t;
        this.taken = event.damage;
        this.revengeUntil = now + this.v("window");
    }

    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        if (t !== this.aggressor || now >= this.revengeUntil) return;
        this.aggressor = undefined;
        const hit = math.min(this.v("cap") + p.GetMaxHealth() * this.v("hp_pct") * 0.01, this.taken * this.v("return") * 0.01);
        this.damage(p, t, item, hit, DamageTypes.PHYSICAL);
    }
}

@registerModifier(FILE, "modifier_ot_relic_helm_of_the_undying")
class HelmOfTheUndying extends Relic {
    protected hit(p: CDOTA_BaseNPC, _t: CDOTA_BaseNPC, item: CDOTA_Item): void {
        if (Tw.hasHelmWraith(p)) {
            this.armStrike(p, item, this.v("speed") + this.attackShare(p), this.v("duration"));
        }
    }
}

let helmStates: Partial<Record<ModifierState, boolean>> | undefined;
let helmFunctions: ModifierFunction[] | undefined;

@registerModifier(FILE, "modifier_ot_helm_wraith")
class HelmWraith extends RelicTimed {
    public lethalAttacker?: CDOTA_BaseNPC;
    public expiring = false;
    private epoch = -1;
    private radiusSq = 0;
    private extension = 0;

    IsPurgable(): boolean { return false; }
    GetStatusEffectName(): string { return "particles/status_fx/status_effect_wraithking_ghosts.vpcf"; }
    StatusEffectPriority(): ModifierPriority { return 20 as ModifierPriority; }
    DeclareFunctions(): ModifierFunction[] { return helmFunctions ??= [ModifierFunction.MIN_HEALTH]; }
    GetMinHealth(): number { return this.expiring ? 0 : 1; }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return helmStates ??= { [ModifierState.CANNOT_TARGET_BUILDINGS]: true, [ModifierState.NO_UNIT_COLLISION]: true };
    }

    OnCreated(): void {
        super.OnCreated();
        if (!Tw.IS_SRV) return;
        const item = this.GetAbility();
        const radius = Tw.ivAllowZero(item, "kill_radius");
        this.radiusSq = radius * radius;
        this.extension = Tw.ivAllowZero(item, "bonus_kill_duration");
        this.epoch = Tw.itemRoundEpoch();
        Tw.getItemEventHub()?.subscribeAnyDeath(this.GetParent(), this, this.onNearbyDeath);
    }
    private onNearbyDeath(dead: CDOTA_BaseNPC): void {
        if (this.expiring || !dead || dead.IsNull() || dead.IsIllusion() || this.extension <= 0) return;
        const p = this.GetParent();
        if (dead.GetTeamNumber() === p.GetTeamNumber() ||
            (!dead.IsRealHero() && !Tw.hasEntFlag(dead, Tw.TwUnitFlag.IS_ENEMY_LEADER))) return;
        const a = p.GetAbsOrigin();
        const b = dead.GetAbsOrigin();
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        if (dx * dx + dy * dy <= this.radiusSq) this.SetDuration(this.GetRemainingTime() + this.extension, true);
    }
    OnDestroy(): void {
        super.OnDestroy();
        if (!Tw.IS_SRV || this.expiring) return;
        this.expiring = true;
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        hub?.unsubscribeMod(p, this);
        // Settlement and forced teardown strip the form without a second death.
        if (this.epoch !== Tw.itemRoundEpoch() || this.GetRemainingTime() > 0 ||
            !p || p.IsNull() || !p.IsAlive() || !hub?.isUnitInActiveCombat(p)) return;
        hub.executePersistentSafeLethalKill(p, this.lethalAttacker, this.GetAbility());
    }
}

@registerModifier(FILE, "modifier_ot_relic_mind_breaker")
class MindBreaker extends PassiveStatRelic {
    protected cachePakItemSpecials(item: CDOTA_Item): void {
        super.cachePakItemSpecials(item);
        this.syncPassiveStats(Tw.ivAllowZero(item, "attack_speed"));
    }
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.ATTACKSPEED_BONUS_CONSTANT]; }
    GetModifierAttackSpeedBonus_Constant(): number { return this.passiveA; }

    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item): void {
        if (t.IsMagicImmune() || t.IsDebuffImmune()) return;
        if (!t.IsSilenced()) {
            const hits = this.GetStackCount() + 1;
            if (hits < this.v("hits")) {
                this.showCount(hits);
                return;
            }
            this.showCount(0);
            t.AddNewModifier(p, item, "modifier_silence", {
                duration: Tw.scaleEnemyDebuffDur(p, t, Tw.ivAllowZero(item, "duration")),
            });
            if (!t.IsSilenced()) return;
        }
        const stolen = math.min(t.GetMana(), this.v("mana") + t.GetMaxMana() * this.v("pool_pct") * 0.01);
        if (stolen > 0) {
            t.Script_ReduceMana(stolen, item);
            p.GiveMana(stolen);
        }
        this.damage(p, t, item, this.v("hit") + stolen * this.v("stolen_pct") * 0.01, DamageTypes.MAGICAL, true);
    }
}

@registerModifier(FILE, "modifier_ot_relic_wraith_pact")
class WraithPact extends Relic {
    private collectUntil = 0;
    private offerings = 0;

    protected reset(): void {
        this.collectUntil = 0;
        this.showCount(0);
    }

    protected cast(_p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number): void {
        if (ab === item) {
            this.offerings = 0;
            this.collectUntil = now + this.v("window");
        }
    }

    protected kill(_p: CDOTA_BaseNPC, _t: CDOTA_BaseNPC, _item: CDOTA_Item, now: number): void {
        if (now < this.collectUntil) this.showCount(math.min(this.v("limit"), this.GetStackCount() + 1));
    }

    protected hit(_p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, _item: CDOTA_Item, now: number): void {
        if (now >= this.collectUntil || !Tw.isHeroOrLeaderThreat(t) || ++this.offerings < this.v("leader_hits")) return;
        this.offerings = 0;
        this.showCount(math.min(this.v("limit"), this.GetStackCount() + 1));
    }

    protected hurt(p: CDOTA_BaseNPC, _t: CDOTA_BaseNPC, item: CDOTA_Item): void {
        if (this.GetStackCount() <= 0) return;
        this.showCount(this.GetStackCount() - 1);
        const share = this.v("missing_pct") * 0.01;
        this.heal(p, item, this.v("heal") + (p.GetMaxHealth() - p.GetHealth()) * share);
        p.GiveMana(this.v("mana") + (p.GetMaxMana() - p.GetMana()) * share);
    }
}

@registerModifier(FILE, "modifier_ot_relic_penta_edged_sword")
class PentaEdgedSword extends Relic {
    protected reset(): void { this.showCount(0); }

    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item): void {
        const swings = this.GetStackCount() + 1;
        if (swings < this.v("count")) {
            this.showCount(swings);
            return;
        }
        this.reset();
        const blades = this.v("limit");
        const extra = this.near(p, t, this.v("radius"), blades, t);
        const share = this.attackShare(p, t) / math.max(1, blades);
        for (let i = 0; i < extra.length; i++) {
            this.damage(p, extra[i], item, this.v("splash") + share, DamageTypes.PHYSICAL);
        }
        if (extra.length < blades) {
            this.damage(p, t, item, (blades - extra.length) * (this.v("hit") + share), DamageTypes.PHYSICAL);
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_minotaur_horn")
class MinotaurHorn extends Relic {
    private struck: CDOTA_BaseNPC[] = [];
    private chargeUntil = 0;
    private impact = 0;

    protected reset(): void {
        this.struck.length = 0;
        this.chargeUntil = 0;
    }

    protected cast(p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number): void {
        if (ab !== item) return;
        this.struck.length = 0;
        this.chargeUntil = now + this.v("window");
        this.impact = this.v("hit") + p.GetMaxHealth() * this.v("hp_pct") * 0.01;
        this.tick(p, item, now);
    }

    protected tick(p: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        if (now >= this.chargeUntil) return;
        const limit = this.v("limit");
        if (this.struck.length >= limit) return;
        if (now + 0.25 < this.chargeUntil) this.wakeAt(now + 0.25);
        const nearby = this.near(p, p, this.v("radius"), limit);
        for (let i = 0; i < nearby.length; i++) {
            const target = nearby[i];
            if (this.struck.indexOf(target) >= 0) continue;
            this.struck.push(target);
            this.weaken(p, target, item, "move", this.v("slow"), this.v("duration"));
            this.damage(p, target, item, this.impact, DamageTypes.PHYSICAL);
            if (this.struck.length >= limit) break;
        }
    }
}

@registerModifier(FILE, "modifier_ot_relic_princes_knife")
class PrincesKnife extends PassiveStatRelic {
    private marked?: CDOTA_BaseNPC;
    private markUntil = 0;

    protected cachePakItemSpecials(item: CDOTA_Item): void {
        super.cachePakItemSpecials(item);
        this.syncPassiveStats(Tw.ivAllowZero(item, "projectile_bonus"));
    }
    DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.PROJECTILE_SPEED_BONUS_PERCENTAGE]; }
    GetModifierProjectileSpeedBonusPercentage(): number { return this.passiveA; }

    protected reset(): void {
        this.marked = undefined;
        this.markUntil = 0;
    }

    protected hit(p: CDOTA_BaseNPC, t: CDOTA_BaseNPC, item: CDOTA_Item, now: number): void {
        if (t.IsMagicImmune() || t.IsDebuffImmune()) return;
        if (!t.IsHexed()) {
            if (this.GetStackCount() < this.v("casts")) return;
            this.showCount(0);
            t.AddNewModifier(p, item, "modifier_item_princes_knife_hex", {
                duration: Tw.scaleEnemyDebuffDur(p, t, Tw.ivAllowZero(item, "duration")),
            });
            if (!t.IsHexed()) return;
        }
        this.marked = t;
        this.markUntil = now + this.v("window");
    }

    protected cast(p: CDOTA_BaseNPC, ab: CDOTABaseAbility, item: CDOTA_Item, now: number): void {
        if (ab.IsItem()) return;
        const cost = Tw.itemProcManaCost(ab);
        if (cost > 0) this.showCount(math.min(this.v("casts"), this.GetStackCount() + 1));
        if (now >= this.markUntil) return;
        const t = this.marked;
        if (!Tw.isEligibleCombatRecipient(t) || t.GetTeamNumber() === p.GetTeamNumber() ||
            t.IsMagicImmune() || t.IsInvulnerable() || t.IsOutOfGame()) return;
        this.marked = undefined;
        this.damage(p, t, item, this.v("hit") + cost * this.v("cost_pct") * 0.01);
    }
}
