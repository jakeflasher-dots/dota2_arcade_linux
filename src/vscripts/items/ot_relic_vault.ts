import { packNumbers, unpackNumbers } from "../shared/number_wire";
/** @both. Combat companions for historical items. Native actives keep their targeting and AI. */
import { registerModifier } from "../lib/dota_ts_adapter";
import { ACTIVE_ITEM_SLOTS } from "../shared/equipment_slots";
import { PassiveStatRelic, Relic } from "./ot_relic_core";
import * as Tw from "./ot_timewarped_common";

const FILE = "items/ot_relic_vault.lua";
type Unit = CDOTA_BaseNPC;
type Item = CDOTA_Item;

function distanceSq(a: Vector, b: Vector): number {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return dx * dx + dy * dy;
}

function held(t: Unit): boolean {
    return t.IsStunned() || t.IsRooted() || t.IsHexed();
}

function registerVaultTierThree(): void {
    @registerModifier(FILE, "modifier_ot_relic_flicker")
    class Flicker extends Relic {
        private origin?: Vector;
        private steadyAt = 0;

        protected reset(): void { this.origin = undefined; }
        protected cast(p: Unit, ab: CDOTABaseAbility, item: Item, now: number): void {
            if (ab !== item) return;
            this.origin = p.GetAbsOrigin();
            this.steadyAt = now + this.v("wait");
            this.wakeAt(math.min(this.steadyAt, now + 0.25));
        }
        protected tick(p: Unit, item: Item, now: number): void {
            if (this.origin === undefined) return;
            const radius = this.v("radius");
            if (distanceSq(this.origin, p.GetAbsOrigin()) > radius * radius || now > this.steadyAt + 0.5) {
                this.origin = undefined;
            } else if (now >= this.steadyAt) {
                this.origin = undefined;
                this.guard(p, item, p.GetMaxHealth() * this.v("status") * 0.01, this.v("duration"));
            } else this.wakeAt(math.min(this.steadyAt, now + 0.25));
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_ninja_gear")
    class NinjaGear extends Relic {
        private origin?: Vector;
        private expires = 0;

        protected reset(): void { this.origin = undefined; }
        protected cast(p: Unit, ab: CDOTABaseAbility, item: Item, now: number): void {
            if (ab !== item) return;
            this.origin = p.GetAbsOrigin();
            this.expires = now + this.v("window");
        }
        protected hit(p: Unit, t: Unit, item: Item, now: number): void {
            const start = this.origin;
            this.origin = undefined;
            if (start === undefined || now > this.expires) return;
            const distance = math.sqrt(distanceSq(start, p.GetAbsOrigin()));
            const steps = math.floor(distance / math.max(1, this.v("step")));
            const bonus = math.min(this.v("cap"), steps * this.v("bonus"));
            Tw.playOneShotFollowFx("particles/econ/items/bounty_hunter/bounty_hunter_ti9_immortal/bh_ti9_immortal_jinada.vpcf", t, 0.3);
            this.damage(p, t, item, this.v("hit") + bonus + (this.v("cap") > 0 ? this.attackShare(p, t) * bonus / this.v("cap") : 0), DamageTypes.PHYSICAL);
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_the_leveller")
    class Leveller extends Relic {
        protected hit(p: Unit, t: Unit, item: Item, now: number): void {
            const gap = t.GetMaxHealth() - p.GetMaxHealth();
            if (gap <= 0) return;
            this.damage(p, t, item, math.min(this.v("cap") + this.attackShare(p, t), gap * this.v("gap") * 0.01), DamageTypes.PHYSICAL);
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_havoc_hammer")
    class HavocHammer extends Relic {
        protected cast(p: Unit, ab: CDOTABaseAbility, item: Item): void {
            if (ab !== item) return;
            const limit = this.v("limit");
            let count = 0;
            for (const foe of this.near(p, p, this.v("radius"), limit)) {
                count += Tw.isHeroOrLeaderThreat(foe) ? this.v("leader") : 1;
                if (count >= limit) break;
            }
            if (count <= 0) return;
            const impact = this.v("attack") + p.GetMaxHealth() * this.v("hp_pct") * 0.01;
            this.armStrike(p, item, math.min(limit, count) * impact, this.v("duration"));
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_witless_shako")
    class WitlessShako extends Relic {
        protected hurt(p: Unit, _t: Unit, _item: Item, now: number, event: ModifierInstanceEvent): void {
            if (event.damage_type !== DamageTypes.PHYSICAL) return;
            const max = p.GetMaxMana();
            if (max <= 0 || p.GetMana() * 100 >= max * this.v("low")) return;
            p.GiveMana(max * this.v("mana") * 0.01);
            Tw.playOneShotFollowFx("particles/items_fx/arcane_boots_recipient.vpcf", p, 0.3);
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_panic_button")
    class PanicButton extends PassiveStatRelic {
        private healAmount = 0;
        private trigger = 0;
        private recovery = 0;
        private armed = true;
        private belowRecovery = false;

        protected cachePakItemSpecials(item: Item): void {
            super.cachePakItemSpecials(item);
            this.syncPassiveStats(Tw.ivAllowZero(item, "lamp_health"), 0, true);
            if (!Tw.IS_SRV) return;
            this.healAmount = Tw.ivAllowZero(item, "lamp_heal");
            this.trigger = Tw.ivAllowZero(item, "lamp_trigger_pct");
            this.recovery = Tw.ivAllowZero(item, "lamp_recovery_pct");
        }
        DeclareFunctions(): ModifierFunction[] { return [ModifierFunction.HEALTH_BONUS]; }
        GetModifierHealthBonus(): number { return this.passiveA; }

        protected reset(): void { this.armed = true; this.belowRecovery = false; }

        protected hurt(p: Unit, _t: Unit, item: Item, _now: number, event: ModifierInstanceEvent): void {
            const hp = p.GetHealth();
            if (hp <= 0 || !p.IsAlive()) return;
            const perPoint = p.GetMaxHealth() * 0.01;
            const before = hp + event.damage;
            const recover = perPoint * this.recovery;
            if (!this.armed) {
                // Observe recovery at the next hit, including a hit which
                // crosses both thresholds. The lamp cannot recharge itself.
                if (this.belowRecovery && before >= recover) this.armed = true;
                else if (hp < recover) this.belowRecovery = true;
            }
            const low = perPoint * this.v("low");
            if (hp < low && before >= low) {
                for (const enemy of this.near(p, p, this.v("radius"), this.v("limit"))) {
                    this.weaken(p, enemy, item, "speed", this.v("speed"), this.v("duration"));
                }
            }
            if (!this.armed || hp >= perPoint * this.trigger) return;
            this.armed = false;
            this.belowRecovery = false;
            p.Purge(false, true, false, true, true);
            this.heal(p, item, this.healAmount);
            this.belowRecovery = p.GetHealth() < recover;
            Tw.playOneShotFollowFx("particles/items_fx/bloodstone_heal.vpcf", p, 0.3);
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_timeless_relic")
    class TimelessRelic extends Relic {
        private marked?: Unit;
        private heldBonus = 0;

        protected reset(): void { this.marked = undefined; }
        protected hit(p: Unit, t: Unit, item: Item): void {
            if (!held(t)) return;
            if (Tw.isEligibleCombatRecipient(this.marked)) {
                this.damage(p, t, item, this.v("hit"));
                return;
            }
            this.marked = t;
            this.heldBonus = this.v("bonus") + p.GetMaxMana() * this.v("pool_pct") * 0.01;
            this.StartIntervalThink(this.v("delay"));
            Tw.playOneShotFollowFx("particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_time_dialate_v2.vpcf", t, 0.35);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            this.StartIntervalThink(-1);
            const p = this.GetParent();
            const item = this.active(p);
            const t = this.marked;
            this.marked = undefined;
            if (!item || !Tw.isEligibleCombatRecipient(t)) return;
            this.damage(p, t, item, this.v("hit") + (held(t) ? this.heldBonus : 0));
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_spell_prism")
    class SpellPrism extends Relic {
        protected cast(p: Unit, ab: CDOTABaseAbility, _item: Item, now: number): void {
            if (ab.IsItem() || p.GetMaxMana() <= 0) return;
            const count = p.GetAbilityCount();
            const limit = this.v("limit");
            let cooling = 0;
            for (let i = 0; i < count && cooling < limit; i++) {
                const other = p.GetAbilityByIndex(i);
                if (other !== undefined && other !== ab && !other.IsNull() && other.GetLevel() > 0 &&
                    !other.IsItem() && !other.IsPassive() && !other.IsHidden() && !other.IsToggle() &&
                    other.GetCooldownTimeRemaining() > 0) cooling++;
            }
            if (cooling === 0) return;
            p.GiveMana(p.GetMaxMana() * cooling * this.v("mana") * 0.01);
            Tw.playOneShotFollowFx("particles/items_fx/arcane_boots_recipient.vpcf", p, 0.3);
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_cloak_of_flames")
    class CloakOfFlames extends Relic {
        private taken = 0;
        protected reset(): void { this.taken = 0; this.showCount(0); }
        protected hurt(p: Unit, t: Unit, item: Item, now: number, event: ModifierInstanceEvent): void {
            if (event.damage_category !== DamageCategory.ATTACK) return;
            const radius = this.v("radius");
            if (distanceSq(p.GetAbsOrigin(), t.GetAbsOrigin()) > radius * radius) return;
            const heat = this.GetStackCount() + 1;
            this.taken += event.damage;
            if (heat < this.v("count")) {
                this.showCount(heat);
                return;
            }
            const damage = this.v("hit") + math.min(this.taken * this.v("return_pct"), p.GetMaxHealth() * this.v("hp_pct")) * 0.01;
            this.reset();
            Tw.playOneShotFollowFx("particles/econ/items/sand_king/sandking_ti7_arms/sandking_ti7_caustic_finale_explode.vpcf", p, 0.4);
            for (const enemy of this.near(p, p, radius, this.v("limit"))) {
                this.damage(p, enemy, item, damage);
            }
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_stormcrafter")
    class Stormcrafter extends PassiveStatRelic {
        private range = 0;
        private targets = 0;
        private shock = 0;
        private manaShare = 0;
        private slow = 0;
        private slowDuration = 0;

        protected cachePakItemSpecials(item: Item): void {
            super.cachePakItemSpecials(item);
            this.syncPassiveStats(Tw.ivAllowZero(item, "storm_regen"), Tw.ivAllowZero(item, "storm_move"));
            if (!Tw.IS_SRV) return;
            this.range = Tw.ivAllowZero(item, "storm_range");
            this.targets = Tw.ivAllowZero(item, "storm_targets");
            this.shock = Tw.ivAllowZero(item, "storm_damage");
            this.manaShare = Tw.ivAllowZero(item, "storm_cost_pct") * 0.01;
            this.slow = Tw.ivAllowZero(item, "storm_slow");
            this.slowDuration = Tw.ivAllowZero(item, "storm_duration");
        }
        DeclareFunctions(): ModifierFunction[] {
            return [ModifierFunction.MANA_REGEN_CONSTANT, ModifierFunction.MOVESPEED_BONUS_CONSTANT];
        }
        GetModifierConstantManaRegen(): number { return this.passiveA; }
        GetModifierMoveSpeedBonus_Constant(): number { return this.passiveB; }

        protected cast(p: Unit, ab: CDOTABaseAbility, item: Item): void {
            if (ab.IsItem()) return;
            const cost = Tw.itemProcManaCost(ab);
            if (cost <= 0) return;
            const amount = this.shock + cost * this.manaShare;
            for (const enemy of this.near(p, p, this.range, this.targets)) {
                this.lightning(p, enemy, item, amount, this.slow, this.slowDuration);
            }
        }

        protected hurt(p: Unit, t: Unit, item: Item, _now: number, event: ModifierInstanceEvent): void {
            const spell = event.inflictor;
            if (spell === undefined || spell.IsNull() || spell.IsItem() || spell.IsPassive() ||
                spell.IsToggle() || event.damage_category !== DamageCategory.SPELL) return;
            const range = this.v("distance");
            if (distanceSq(p.GetAbsOrigin(), t.GetAbsOrigin()) <= range * range) return;
            const cost = Tw.itemProcManaCost(spell);
            const extra = math.min(cost * this.v("cost_pct"), p.GetMaxMana() * this.v("pool_pct")) * 0.01;
            this.lightning(p, t, item, this.v("hit") + extra, this.v("move"), this.v("duration"));
        }

        private lightning(p: Unit, t: Unit, item: Item, amount: number, slow: number, duration: number): void {
            this.weaken(p, t, item, "move", slow, duration);
            Tw.playOneShotFollowFx("particles/items2_fx/ot_vanilla_stormspirit_overload_discharge.vpcf", t, 0.3);
            this.damage(p, t, item, amount);
        }
    }
}
registerVaultTierThree();

function registerVaultTierFour(): void {
    @registerModifier(FILE, "modifier_ot_relic_trident")
    class Trident extends Relic {
        private struck = -math.huge;
        private invoked = -math.huge;
        private woundedAt = -math.huge;

        protected reset(): void {
            this.struck = this.invoked = this.woundedAt = -math.huge;
        }
        protected hit(p: Unit, _t: Unit, item: Item, now: number): void {
            this.struck = now;
            this.complete(p, item, now);
        }
        protected hurt(p: Unit, _t: Unit, item: Item, now: number): void {
            this.woundedAt = now;
            this.complete(p, item, now);
        }
        protected cast(p: Unit, ab: CDOTABaseAbility, item: Item, now: number): void {
            if (ab.IsItem()) return;
            this.invoked = now;
            this.complete(p, item, now);
        }
        private complete(p: Unit, item: Item, now: number): void {
            const first = math.min(this.struck, this.invoked, this.woundedAt);
            if (now - first > this.v("window")) return;
            this.reset();
            this.heal(p, item, p.GetMaxHealth() * this.v("heal") * 0.01);
            const balanced = math.min(p.GetMaxHealth(), p.GetMaxMana()) * this.v("balance_pct") * 0.01;
            this.armStrike(p, item, this.v("speed") + balanced, this.v("duration"));
            p.GiveMana(p.GetMaxMana() * this.v("amp") * 0.01);
            Tw.playOneShotFollowFx("particles/items4_fx/combo_breaker_buff.vpcf", p, 0.3);
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_fallen_sky")
    class FallenSky extends Relic {
        private shockAt?: number;
        private impact = 0;

        protected reset(): void { this.shockAt = undefined; }
        protected cast(_p: Unit, ab: CDOTABaseAbility, item: Item, now: number): void {
            if (ab !== item) return;
            this.shockAt = now + this.v("delay");
            this.wakeAt(this.shockAt);
            this.impact = this.v("hit") + _p.GetMaxHealth() * this.v("hp_pct") * 0.01;
        }
        protected tick(p: Unit, item: Item, now: number): void {
            const at = this.shockAt;
            if (at === undefined || now < at) return;
            this.shockAt = undefined;
            if (now > at + 0.5) return;
            Tw.playOneShotFollowFx("particles/econ/items/sand_king/sandking_ti7_arms/sandking_ti7_caustic_finale_explode.vpcf", p, 0.3);
            for (const enemy of this.near(p, p, this.v("radius"), this.v("limit"))) {
                this.weaken(p, enemy, item, "move", this.v("slow"), this.v("duration"));
                this.damage(p, enemy, item, this.impact);
            }
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_ballista")
    class Ballista extends Relic {
        protected hit(p: Unit, t: Unit, item: Item, now: number): void {
            const from = p.GetAbsOrigin();
            const impact = t.GetAbsOrigin();
            const range = this.v("distance");
            if (distanceSq(from, impact) <= range * range) return;
            const dx = impact.x - from.x;
            const dy = impact.y - from.y;
            const nearby = this.near(p, t, this.v("radius"), this.v("limit"), t);
            const damage = this.v("hit") + this.attackShare(p, t);
            this.damage(p, t, item, damage, DamageTypes.PHYSICAL);
            for (const enemy of nearby) {
                if (!Tw.isEligibleCombatRecipient(enemy)) continue;
                const pos = enemy.GetAbsOrigin();
                if (dx * (pos.x - impact.x) + dy * (pos.y - impact.y) <= 0) continue;
                this.damage(p, enemy, item, damage, DamageTypes.PHYSICAL);
            }
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_apex")
    class Apex extends Relic {
        protected hit(p: Unit, t: Unit, item: Item, now: number): void {
            const max = p.GetMaxHealth();
            const missing = max - p.GetHealth();
            if (max <= 0 || missing <= 0) return;
            const peak = math.max(Tw.safeGetUnitAttr(p, "str"), Tw.safeGetUnitAttr(p, "agi"), Tw.safeGetUnitAttr(p, "int"));
            this.damage(p, t, item, math.min(this.v("cap") + peak * this.v("peak_pct") * 0.01, peak * missing / max * this.v("factor")), DamageTypes.PHYSICAL);
        }
    }

    let reflectingMirror = false;
    let mirrorFuncs: ModifierFunction[] | undefined;
    @registerModifier(FILE, "modifier_ot_relic_mirror_shield")
    class MirrorShield extends Relic {
        private attributes = 0;
        private needed = 1;
        private castCharges = 0;
        private reflectChance = 0;
        private attacker?: Unit;
        private shard = 0;

        OnCreated(params: object): void {
            if (Tw.IS_SRV) this.SetHasCustomTransmitterData(true);
            super.OnCreated(params);
        }
        protected cachePakItemSpecials(item: Item): void {
            super.cachePakItemSpecials(item);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (!p || p.IsNull()) return;
            // The native intrinsic is suppressed. One companion owns the shared block,
            // but each physical copy still supplies the same flat stats as the ledger.
            let copies = 0;
            for (const slot of ACTIVE_ITEM_SLOTS) {
                const gear = p.GetItemInSlot(slot);
                if (gear && !gear.IsNull() && gear.GetAbilityName() === "item_mirror_shield") copies++;
            }
            const attributes = copies * Tw.resolveItemKvValue("item_mirror_shield", "all_stats");
            if (attributes !== this.attributes) {
                const old = this.attributes;
                this.attributes = attributes;
                this.SendBuffRefreshToClients();
                if (old > 0 && Tw.isHeroOrSpiritBear(p)) p.CalculateStatBonus(true);
            }
            this.needed = math.max(1, Tw.ivAllowZero(item, "block_charges"));
            this.castCharges = Tw.ivAllowZero(item, "cast_charges");
            this.reflectChance = Tw.ivAllowZero(item, "reflect_chance");
            this.showCount(math.min(this.needed, this.GetStackCount()));
            this.publishReady();
        }
        AddCustomTransmitterData(): { attributes: number } {
            return packNumbers({ attributes: this.attributes });
        }
        HandleCustomTransmitterData(data: { attributes: number }): void {
            this.attributes = unpackNumbers(data).attributes;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (mirrorFuncs ??= [
                ModifierFunction.STATS_STRENGTH_BONUS, ModifierFunction.STATS_AGILITY_BONUS,
                ModifierFunction.STATS_INTELLECT_BONUS, ModifierFunction.ABSORB_SPELL,
            ]);
        }
        GetModifierBonusStats_Strength(): number { return this.attributes; }
        GetModifierBonusStats_Agility(): number { return this.attributes; }
        GetModifierBonusStats_Intellect(): number { return this.attributes; }

        protected bindPakHubSubscriptions(p: Unit, hub: Tw.LazyItemEventHub): void {
            super.bindPakHubSubscriptions(p, hub);
            hub.subscribeTarget(p, "ON_DEATH", this, this.reset);
        }
        protected reset(): void {
            this.attacker = undefined;
            this.shard = 0;
            this.showCount(0);
        }
        private publishReady(): void {
            Tw.setEntFlag2(this.GetParent(), Tw.TwUnitFlag2.MIRROR_BLOCK_READY, this.GetStackCount() >= this.needed);
        }
        OnStackCountChanged(previous: number): void {
            if (Tw.IS_SRV && (previous >= this.needed) !== (this.GetStackCount() >= this.needed)) this.publishReady();
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) Tw.setEntFlag2(this.GetParent(), Tw.TwUnitFlag2.MIRROR_BLOCK_READY, false);
            super.OnDestroy();
        }
        protected hit(): void {
            if (this.GetStackCount() < this.needed) this.showCount(this.GetStackCount() + 1);
        }
        protected hurt(p: Unit, t: Unit, _item: Item, _now: number, event: ModifierInstanceEvent): void {
            if (event.damage_type !== DamageTypes.MAGICAL || this.GetStackCount() >= this.needed) return;
            const raw = event.damage * this.v("ratio") * 0.01;
            if (raw <= this.shard) return;
            const amount = math.min(this.v("cap") + p.GetMaxMana() * this.v("pool_pct") * 0.01, raw);
            if (amount > this.shard) {
                this.shard = amount;
                this.attacker = t;
            }
        }
        protected cast(p: Unit, ab: CDOTABaseAbility, item: Item): void {
            if (ab.IsItem() || reflectingMirror) return;
            this.showCount(math.min(this.needed, this.GetStackCount() + this.castCharges));
            const t = this.attacker;
            const amount = this.shard;
            this.attacker = undefined;
            this.shard = 0;
            if (t !== undefined) this.damage(p, t, item, amount);
        }
        GetAbsorbSpell(event: ModifierAbilityEvent): 0 | 1 {
            if (!Tw.IS_SRV || !event || this.GetStackCount() < this.needed) return 0;
            const p = this.GetParent();
            const spell = event.ability;
            if (!spell || spell.IsNull()) return 0;
            const source = spell.GetCaster();
            if (!source || source.IsNull() || source.GetTeamNumber() === p.GetTeamNumber() ||
                p.HasModifier("modifier_antimage_counterspell")) return 0;
            const item = this.active(p);
            if (!item || this.GetStackCount() < this.needed) return 0;
            this.showCount(0);
            Tw.emitItemSound("DOTA_Item.LinkensSphere.Activate", p);
            Tw.playOneShotFollowFx("particles/items_fx/immunity_sphere.vpcf", p);
            // Native reflection resolves before absorb. Never replace or trigger an existing Lotus twice.
            if (!reflectingMirror && !p.HasModifier("modifier_item_lotus_orb_active") &&
                Tw.rollPrdPct(this.reflectChance, PseudoRandom.CUSTOM_GAME_9, p)) {
                const echo = p.AddNewModifier(p, item, "modifier_item_lotus_orb_active", {});
                if (echo && !echo.IsNull()) {
                    reflectingMirror = true;
                    const [ok, err] = pcall(() => p.TriggerSpellReflect(spell));
                    reflectingMirror = false;
                    if (!echo.IsNull()) echo.Destroy();
                    if (!ok) print("[Mirror Shield] " + tostring(err));
                }
            }
            return 1;
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_force_boots")
    class ForceBoots extends Relic {
        private pushed?: Unit;
        private gustAt = 0;

        protected reset(): void { this.pushed = undefined; }
        protected cast(p: Unit, ab: CDOTABaseAbility, item: Item, now: number, event: ModifierAbilityEvent): void {
            if (ab !== item) return;
            this.pushed = Tw.resolveItemCastTarget(event, true) ?? p;
            this.gustAt = now + this.v("delay");
            this.wakeAt(this.gustAt);
        }
        protected tick(p: Unit, item: Item, now: number): void {
            const center = this.pushed;
            if (center === undefined || now < this.gustAt) return;
            this.pushed = undefined;
            if (!Tw.isEligibleCombatRecipient(center) || now > this.gustAt + 0.5) return;
            for (const enemy of this.near(p, center, this.v("radius"), this.v("limit"))) {
                this.weaken(p, enemy, item, "move", this.v("slow"), this.v("duration"));
            }
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_seer_stone")
    class SeerStone extends Relic {
        private center?: Vector;
        private expires = 0;
        private seen: Unit[] = [];

        protected reset(): void {
            this.center = undefined;
            this.seen.length = 0;
        }
        protected cast(_p: Unit, ab: CDOTABaseAbility, item: Item, now: number): void {
            if (ab !== item) return;
            this.center = ab.GetCursorPosition();
            this.expires = now + Tw.ivAllowZero(item, "duration", 0);
            this.seen.length = 0;
        }
        protected hit(p: Unit, t: Unit, item: Item, now: number): void {
            if (this.center === undefined || now > this.expires || this.seen.length >= this.v("limit")) return;
            const radius = Tw.ivAllowZero(item, "radius", 0);
            if (distanceSq(t.GetAbsOrigin(), this.center) > radius * radius || this.seen.indexOf(t) >= 0) return;
            this.seen.push(t);
            Tw.playOneShotFollowFx("particles/items_fx/phylactery_target.vpcf", t, 0.3);
            this.damage(p, t, item, this.v("hit") + Tw.resolveCarrierPrimaryStat(p) * this.v("primary_pct") * 0.01);
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_book_of_shadows")
    class BookOfShadows extends Relic {
        private exiled?: Unit;
        private exileMod?: CDOTA_Buff;
        private returnAt = 0;
        private verdict = 0;

        protected reset(): void {
            this.StartIntervalThink(-1);
            this.exiled = undefined;
            this.exileMod = undefined;
            this.returnAt = 0;
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) this.reset();
            super.OnDestroy();
        }
        protected cast(_p: Unit, ab: CDOTABaseAbility, item: Item, now: number, event: ModifierAbilityEvent): void {
            if (ab !== item) return;
            this.reset();
            const target = Tw.resolveItemCastTarget(event, true);
            // A blocked enemy cast must never create a second source of damage.
            if (target === undefined) return;
            const exile = target.FindModifierByName("modifier_item_book_of_shadows_buff");
            if (exile === undefined || exile.IsNull() || exile.GetCaster() !== this.GetParent()) return;
            this.exiled = target;
            this.exileMod = exile;
            this.verdict = this.v("hit") + _p.GetMaxMana() * this.v("pool_pct") * 0.01;
            this.returnAt = now + math.max(0, exile.GetRemainingTime());
            this.wakeAt(this.returnAt + 2 * FrameTime());
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const t = this.exiled;
            if (t !== undefined) {
                const p = this.GetParent();
                if (t.IsNull() || !t.IsAlive() || !this.inCombat(p)) {
                    this.reset();
                    return;
                }
                const now = GameRules.GetGameTime();
                const exile = this.exileMod;
                const activeExile = exile !== undefined && !exile.IsNull()
                    ? exile
                    : t.FindModifierByName("modifier_item_book_of_shadows_buff");
                if (activeExile !== undefined && !activeExile.IsNull() && activeExile.GetCaster() === p) {
                    if (now < this.returnAt + 0.5) {
                        const rem = activeExile.GetRemainingTime();
                        this.wakeAt(now + (rem > FrameTime() ? math.min(0.1, rem) : FrameTime()));
                        return;
                    }
                    this.reset();
                    return;
                }
            }
            super.OnIntervalThink();
        }
        protected tick(p: Unit, item: Item, now: number): void {
            const t = this.exiled;
            if (t === undefined || now < this.returnAt) return;
            const due = this.returnAt;
            this.reset();
            if (!Tw.isEligibleCombatRecipient(t) || now > due + 0.5) return;
            if (t.GetTeamNumber() === p.GetTeamNumber()) {
                this.heal(t, item, (t.GetMaxHealth() - t.GetHealth()) * this.v("heal") * 0.01);
            } else {
                this.damage(p, t, item, this.verdict);
            }
        }
    }

    const giantsRings = Tw.IS_SRV
        ? ((globalThis as unknown as { __otGiantsRings?: Set<GiantsRing> }).__otGiantsRings ??= new Set<GiantsRing>())
        : undefined;
    if (Tw.IS_SRV) {
        Tw.registerRoundBoundaryHook("relic_giants_ring", (starting: boolean) => {
            if (giantsRings === undefined) return;
            let dead: GiantsRing[] | undefined;
            for (const ring of giantsRings) {
                if (ring.IsNull()) {
                    if (dead === undefined) dead = [];
                    dead.push(ring);
                } else {
                    ring.onCombatBoundary(starting);
                }
            }
            if (dead !== undefined) {
                for (let i = 0; i < dead.length; i++) {
                    giantsRings.delete(dead[i]);
                }
            }
        });
    }

    @registerModifier(FILE, "modifier_ot_relic_giants_ring")
    class GiantsRing extends Relic {
        private last?: Vector;
        private traveled = 0;

        protected reset(): void {
            this.last = undefined;
            this.traveled = 0;
        }
        public onCombatBoundary(starting: boolean): void {
            if (!Tw.IS_SRV) return;
            this.reset();
            const p = this.GetParent();
            const want = starting && p !== undefined && !p.IsNull() && !Tw.isWeakIllusion(p);
            this.StartIntervalThink(want ? 0.25 : -1);
        }
        // The stride is purely positional. No live attribute sampling.
        protected bindPakHubSubscriptions(p: Unit, hub: Tw.LazyItemEventHub): void {
            giantsRings?.add(this);
            const inCombat =
                (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
                hub.isUnitInActiveCombat(p);
            this.StartIntervalThink(inCombat ? 0.25 : -1);
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                giantsRings?.delete(this);
                this.StartIntervalThink(-1);
            }
            super.OnDestroy();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if ((globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true && !this.inCombat(p)) {
                this.reset();
                this.StartIntervalThink(-1);
                return;
            }
            const item = this.active(p);
            if (!item) return;
            const prior = this.last;
            const pos = p.GetAbsOrigin();
            this.last = pos;
            if (prior === undefined) return;
            const step = math.sqrt(distanceSq(prior, pos));
            if (step > this.v("jump")) return;
            this.traveled += step;
            const stride = this.v("stride");
            if (stride <= 0 || this.traveled < stride) return;
            // At high potency one sample can cross several strides. The slow
            // refreshes, so resolve once now and keep just the distance left.
            this.traveled %= stride;
            for (const enemy of this.near(p, p, this.v("radius"), this.v("limit"))) {
                this.weaken(p, enemy, item, "speed", this.v("speed"), this.v("duration"));
            }
        }
    }

    @registerModifier(FILE, "modifier_ot_relic_woodland_striders")
    class WoodlandStriders extends Relic {
        private last?: Vector;
        private expires = 0;
        private checkAt = 0;
        private healPerStep = 0;

        protected reset(): void { this.last = undefined; }
        protected cast(p: Unit, ab: CDOTABaseAbility, item: Item, now: number): void {
            if (ab !== item) return;
            this.last = p.GetAbsOrigin();
            this.healPerStep = p.GetMaxHealth() * this.v("heal") * 0.01;
            this.expires = now + Tw.ivAllowZero(item, "active_duration", 0);
            this.checkAt = now + this.v("interval");
            this.wakeAt(this.checkAt);
        }
        protected tick(p: Unit, item: Item, now: number): void {
            const prior = this.last;
            if (prior === undefined || now < this.checkAt) return;
            if (this.checkAt > this.expires || now > this.expires + 0.5) {
                this.last = undefined;
                return;
            }
            const interval = this.v("interval");
            this.checkAt = math.max(this.checkAt + interval, now + interval * 0.5);
            if (this.checkAt <= this.expires) this.wakeAt(this.checkAt);
            this.last = p.GetAbsOrigin();
            const step = this.v("step");
            if (distanceSq(prior, this.last) >= step * step) {
                this.heal(p, item, this.healPerStep);
            }
        }
    }
}
registerVaultTierFour();
