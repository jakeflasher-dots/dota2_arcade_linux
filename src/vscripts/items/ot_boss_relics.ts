import { healthPercent } from "../shared/native_stat";
/** @both. A detached item supplies engine attribution only. All coefficients
 * and activation checks come from the committed wearer record. */
import { BaseItem, registerAbilityClass, registerModifier } from "../lib/dota_ts_adapter";
import { BOSS_RELICS, BOSS_RELIC_BY_ITEM, type BossRelic } from "../shared/boss_relics";
import { createGravityField } from "../shared/ground_telegraph";
import { texture, onTimedEffectEnded, clearTimedEffects, hasTimedSource } from "../shared/legacy_relics";
import { ITEM_BASE_VALUES } from "../shared/item_base_values_generated";
import { evalItemPotencyValue, lookupItemPotencyKeySpec, roundItemPotencyValue } from "../shared/item_potency_specials_shared";
import { UnitStateSoA, uEntIdx, UnitFlag, UnitFlag2, hasEntFlag, hasEntFlag2,
    type RelicBinding, type RelicPower } from "../core/unit_state_soa";
import { OverhaulHooks } from "../core/overhaul_hooks_bridge";
import "./ot_boss_relic_modifiers";
import { Relic } from "./ot_relic_core";
import * as Tw from "./ot_timewarped_common";

type Unit = CDOTA_BaseNPC;
type Item = CDOTA_Item;
const FILE = "items/ot_boss_relics.lua";

class BossRelicItem extends BaseItem {}
for (const relic of BOSS_RELICS) registerAbilityClass(relic.itemName, BossRelicItem);

interface Retirement {
    waiting: Set<Item>;
    queued: boolean;
}
const retirement = ((globalThis as { __otRelicRetirement?: Retirement }).__otRelicRetirement ??=
    { waiting: new Set<Item>(), queued: false });

// A death or stage transition can run inside ApplyDamage. Always unwind the
// native event before releasing even an apparently unreferenced inflictor.
function scheduleDrain(): void {
    if (retirement.queued || retirement.waiting.size === 0) return;
    retirement.queued = true;
    GameRules.GetGameModeEntity().SetContextThink("OtRetireRelicSources", () => {
        retirement.queued = false;
        // TSTL's Set iterator advances through the current key. Deleting it
        // inside the loop can truncate a multi-item drain after the first key.
        const batch = retirement.waiting;
        retirement.waiting = new Set<Item>();
        for (const item of batch) {
            if (item.IsNull()) continue;
            if (hasTimedSource(item) || item.NumModifiersUsingAbility() > 0) retirement.waiting.add(item);
            else Tw.safeRemoveItem(item);
        }
        return undefined;
    }, 0);
}

function retire(power: RelicPower): void {
    const mod = power.modifier;
    const source = power.source;
    power.modifier = undefined;
    power.source = undefined;
    if (mod && !mod.IsNull()) mod.Destroy();
    if (!source || source.IsNull()) return;
    retirement.waiting.add(source);
    scheduleDrain();
}

function release(this: RelicBinding, idx: number): void {
    if (UnitStateSoA.relicBindings[idx] !== this) return;
    UnitStateSoA.relicBindings[idx] = undefined;
    UnitStateSoA.legacyRelicFlags[idx] = 0;
    for (const [, power] of pairs(this.powers)) if (power !== undefined) retire(power);
    if (!this.wearer.IsNull()) OverhaulHooks.onPermanentSourceChanged?.(this.wearer);
}

function resolveValues(row: BossRelic, binding: RelicBinding): Record<string, number> {
    const out: Record<string, number> = {};
    const boss =
        !hasEntFlag(binding.wearer, UnitFlag.IS_COMMANDER) &&
        !hasEntFlag2(binding.wearer, UnitFlag2.MIRAGE_CLONE);
    for (const [key, base] of pairs(ITEM_BASE_VALUES[row.itemName])) {
        const spec = lookupItemPotencyKeySpec(row.itemName, key, true);
        const scaled = spec ? evalItemPotencyValue(base, binding.direct, binding.attr, spec) : base;
        const override = boss ? row.bossOverrides[key] : undefined;
        out[key] =
            override === undefined
                ? scaled
                : base === 0 || scaled === base
                  ? override
                  : spec !== undefined
                    ? roundItemPotencyValue((override * scaled) / base, spec)
                    : (override * scaled) / base;
    }
    return out;
}

function refresh(this: RelicBinding, direct: number, attr: number): void {
    if (this.direct === direct && this.attr === attr) return;
    this.direct = direct;
    this.attr = attr;
    for (const [id, power] of pairs(this.powers)) {
        const row = BOSS_RELIC_BY_ITEM["item_ot_boss_" + id];
        if (!power || !row) continue;
        power.values = resolveValues(row, this);
        if (row.legacy && power.modifier && !power.modifier.IsNull()) {
            (power.modifier as CDOTA_Modifier_Lua).SendBuffRefreshToClients();
            if (id === "fury_body" && !this.wearer.IsNull()) {
                const fury = this.wearer.FindModifierByName("modifier_ot_keystone_fury_body") as
                    | (CDOTA_Buff & { bindRelicPower?: (p: RelicPower) => void })
                    | undefined;
                if (fury !== undefined && !fury.IsNull() && fury.bindRelicPower !== undefined) {
                    fury.bindRelicPower(power);
                }
            }
        }
    }
}

export function releaseBossRelics(unit: Unit): void {
    if (!Tw.IS_SRV) return;
    const idx = uEntIdx(unit);
    const binding = UnitStateSoA.relicBindings[idx];
    if (binding?.wearer === unit) binding.release(idx);
}

function valid(power: RelicPower | undefined, row: BossRelic): boolean {
    return !!power?.attached && !!power.modifier && !power.modifier.IsNull() && (!needsSource(row) || (!!power.source && !power.source.IsNull()));
}

function needsSource(row: BossRelic): boolean {
    return !row.legacy || row.id === "giant_tread" || row.id === "armor_verdict" || row.id === "arcane_strike";
}

/** Called only by the committed Commander loadout, paired encounters and Mirage.
 * Stage every new inflictor before changing any existing power. */
export function bindBossRelics(unit: Unit, relics: readonly BossRelic[]): boolean {
    if (!Tw.IS_SRV) return false;
    const idx = uEntIdx(unit);
    if (idx < 0 || unit.IsIllusion() || hasEntFlag2(unit, UnitFlag2.STRONG_ILLUSION) ||
        hasEntFlag(unit, UnitFlag.COSMETIC_PROP | UnitFlag.OMG_PROXY)) return false;
    const prev = UnitStateSoA.relicBindings[idx];
    if (prev && prev.wearer !== unit) prev.release(idx);
    if (relics.length === 0) {
        releaseBossRelics(unit);
        return true;
    }
    if (
        !hasEntFlag(unit, UnitFlag.IS_COMMANDER | UnitFlag.IS_ENEMY_LEADER) &&
        !hasEntFlag2(unit, UnitFlag2.MIRAGE_CLONE)
    ) return false;
    const [direct, attr] = Tw.resolveStrongIllusionPotencyFracs(unit, unit);
    const state: RelicBinding = UnitStateSoA.relicBindings[idx] ?? { wearer: unit, powers: {}, direct, attr, refresh, release };
    state.refresh(direct, attr);
    const requested: Record<string, boolean> = {};
    for (const row of relics) {
        if (requested[row.id] || !BOSS_RELIC_BY_ITEM[row.itemName]) return false;
        requested[row.id] = true;
    }
    const fresh: BossRelic[] = [];
    const staged: Record<string, RelicPower> = {};
    for (const row of relics) {
        if (valid(state.powers[row.id], row)) continue;
        const power: RelicPower = { values: resolveValues(row, state) };
        if (needsSource(row)) {
            const item = CreateItem(row.itemName, undefined, unit.IsHero() ? unit as CDOTA_BaseNPC_Hero : undefined);
            if (!item || item.IsNull()) {
                for (const [, other] of pairs(staged)) retire(other);
                print("[relic] Cannot allocate " + row.relicUid);
                return false;
            }
            item.SetOwner(unit);
            item.SetAbsOrigin(unit.GetAbsOrigin());
            item.SetDroppable(false);
            item.SetSellable(false);
            item.SetShareability(ItemShareability.NOT_SHAREABLE);
            power.source = item;
        }
        staged[row.id] = power;
        fresh.push(row);
    }
    const previous = state.powers;
    let changed = fresh.length > 0;
    for (const [id] of pairs(previous)) if (!requested[id]) changed = true;
    if (!changed) return true;
    const nextPowers: RelicBinding["powers"] = {};
    for (const row of relics) nextPowers[row.id] = staged[row.id] ?? previous[row.id];
    // OnCreated reads the staged values. Keep the old modifiers alive until
    // all attachments succeed, so an allocation failure can restore the old set.
    state.powers = nextPowers;
    UnitStateSoA.relicBindings[idx] = state;
    fresh.sort((a, b) => (a.relicUid > b.relicUid ? -1 : a.relicUid < b.relicUid ? 1 : 0));
    for (const row of fresh) {
        const power = staged[row.id];
        const name = row.legacy ? "modifier_ot_legacy_boss_relic" : "modifier_ot_boss_" + row.id;
        // The listener itself does not need a replicated item. Native damage,
        // heals and debuffs keep the detached handle as their inflictor.
        const mod = unit.AddNewModifier(unit, undefined, name, { power: row.id });
        if (mod && !mod.IsNull()) power.modifier = mod;
        if (!power.modifier || !power.attached) {
            state.powers = previous;
            if (!prev || prev.wearer !== unit) UnitStateSoA.relicBindings[idx] = undefined;
            for (const [, other] of pairs(staged)) retire(other);
            print("[relic] Cannot attach " + row.relicUid);
            return false;
        }
    }
    for (const [id, power] of pairs(previous)) {
        if (power !== undefined && power !== nextPowers[id]) retire(power);
    }
    // Preserve a deterministic reverse registration order after partial swaps too.
    if (fresh.length > 0 && prev && prev.wearer === unit) {
        const hub = Tw.getItemEventHub();
        if (hub) {
            const ordered = relics.filter(r => !r.legacy).sort((a, b) => (a.relicUid > b.relicUid ? -1 : a.relicUid < b.relicUid ? 1 : 0));
            for (const row of ordered) {
                const mod = nextPowers[row.id]!.modifier as Signature;
                hub.unsubscribeMod(unit, mod);
                mod.rebindHubSubscriptions();
            }
        }
    }
    OverhaulHooks.onPermanentSourceChanged?.(unit);
    return true;
}

/** End only outgoing timed effects. The Commander's equipment and counters
 * survive the intermission, but an opening blast cannot strike the next duo. */
export function finishRelicStage(): void {
    if (!Tw.IS_SRV) return;
    clearTimedEffects();
    for (const [, state] of pairs(UnitStateSoA.relicBindings)) {
        const blast = state?.powers.collapse_core?.modifier as CollapseCore | undefined;
        if (blast && !blast.IsNull()) blast.cancelBlast();
    }
    scheduleDrain();
}

if (Tw.IS_SRV) {
    onTimedEffectEnded(scheduleDrain);
    Tw.registerRoundBoundaryHook("boss_relics", starting => {
        clearTimedEffects();
        for (const [idx, state] of pairs(UnitStateSoA.relicBindings)) {
            if (!state) continue;
            if (!starting) state.release(idx);
            else {
                state.pulseMaxHp = undefined;
                state.stompStrength = undefined;
                if (state.powers.aegis_body) state.powers.aegis_body.pulseShield = undefined;
                if (state.powers.giant_tread) state.powers.giant_tread.stompDamage = undefined;
                const feather = state.powers.featherward;
                if (feather) feather.dodgeMisses = 0;
                const blast = state.powers.collapse_core?.modifier as CollapseCore | undefined;
                if (blast && !blast.IsNull()) blast.cancelBlast();
            }
        }
        scheduleDrain();
    });
}

abstract class Signature extends Relic {
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.MULTIPLE + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    IsPermanent(): boolean { return false; }
    GetTexture(): string {
        return texture(this.GetName().substring("modifier_ot_boss_".length));
    }
    private power?: RelicPower;
    OnCreated(params: { power?: string }): void {
        if (!Tw.IS_SRV || !params.power) return;
        const p = this.GetParent();
        const state = UnitStateSoA.relicBindings[uEntIdx(p)];
        const power = state?.wearer === p ? state.powers[params.power] : undefined;
        if (!power?.source || power.source.IsNull()) return;
        const hub = Tw.getItemEventHub();
        if (!hub) return;
        this.power = power;
        this.setSyncedPakItem(power.source);
        this.bindPakHubSubscriptions(p, hub);
        power.attached = true;
    }
    protected resolveActivePakItem(parent: Unit | undefined): Item | undefined {
        const power = this.power;
        if (!power || power.modifier !== this || !power.source || power.source.IsNull() ||
            !parent || parent.IsNull() || !parent.IsAlive() || parent.IsIllusion()) return undefined;
        return power.source;
    }
    protected allowPractice(): boolean { return true; }
    protected inCombat(p: Unit, target?: Unit): boolean {
        return Tw.isCarrierActiveForHubProc(p, target);
    }
    protected v(key: string): number {
        return this.power?.values[key] ?? 0;
    }
    protected strikeDamage(p: Unit, target: Unit, item: Item, amount: number, type = DamageTypes.MAGICAL): void {
        // All damage keys, including attack coefficients, have already taken potency.
        this.damage(p, target, item, amount, type, true);
    }
}

@registerModifier(FILE, "modifier_ot_boss_duel_standard")
class DuelStandard extends Signature {
    private opponent?: Unit;
    protected reset(): void { this.opponent = undefined; }
    protected hit(p: Unit, target: Unit, item: Item, now: number): void {
        const count = this.opponent === target ? this.GetStackCount() + 1 : 1;
        this.opponent = target;
        const hits = this.v("hits");
        if (count < hits) {
            this.showCount(math.min(count, hits));
            return;
        }
        this.showCount(0);
        Tw.playOneShotFollowFx("particles/units/heroes/hero_sven/sven_spell_great_cleave_crit.vpcf", target);
        this.strikeDamage(p, target, item, p.GetAverageTrueAttackDamage(target) * this.v("attackPct") / 100,
            DamageTypes.PHYSICAL);
    }
}

@registerModifier(FILE, "modifier_ot_boss_riptide_shell")
class RiptideShell extends Signature {
    private scratch: Unit[] = [];
    protected bindPakHubSubscriptions(p: Unit, hub: Tw.LazyItemEventHub): void {
        // A shield can absorb the damage without changing whether the attack landed.
        hub.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onIncomingAttack, true);
    }
    private onIncomingAttack(event: ModifierAttackEvent): void {
        const p = this.GetParent();
        const source = event.attacker;
        if (event.target !== p || !Tw.isEligibleCombatRecipient(source) ||
            source.GetTeamNumber() === p.GetTeamNumber() || source.IsOther() || source.IsBuilding()) return;
        const item = this.active(p);
        if (!item) return;
        const count = this.GetStackCount() + 1;
        const hits = this.v("hits");
        if (count < hits) {
            this.showCount(math.min(count, hits));
            return;
        }
        this.showCount(0);
        const radius = this.v("radius");
        const slow = this.v("slowPct");
        const duration = this.v("duration");
        const damage = this.v("damage") + math.max(0, p.GetPhysicalArmorValue(false)) * this.v("armorFactor");
        const fx = ParticleManager.CreateParticle(
            "particles/econ/events/ti9/shivas_guard_ti9_active.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW, p);
        ParticleManager.SetParticleControl(fx, 1, Vector(radius, 0.4, radius / 0.4));
        Tw.destroyTimedParticle(fx, 0.55);
        const enemies = Tw.queryEnemiesSpatialOrFind(p.GetTeamNumber(), p.GetAbsOrigin(), radius, this.scratch);
        for (let i = 0; i < enemies.length; i++) {
            const enemy = enemies[i];
            if (this.IsNull() || this.resolveActivePakItem(p) !== item) break;
            this.weaken(p, enemy, item, "move", slow, duration);
            this.strikeDamage(p, enemy, item, damage);
        }
        this.scratch.length = 0;
    }
}

@registerModifier(FILE, "modifier_ot_boss_feast_fang")
class FeastFang extends Signature {
    protected hit(p: Unit, _target: Unit, item: Item, now: number): void {
        const count = math.min(this.v("charges"), this.GetStackCount() + 1);
        if (healthPercent(p) > this.v("threshold")) {
            this.showCount(count);
            return;
        }
        this.showCount(0);
        this.heal(p, item, p.GetMaxHealth() * count * this.v("healPct") / 100);
        Tw.playOneShotFollowFx("particles/econ/items/drow/drow_arcana/drow_arcana_lifesteal.vpcf", p);
    }
}

@registerModifier(FILE, "modifier_ot_boss_nether_wick")
class NetherWick extends Signature {
    private chargedUntil = 0;
    private chargedDamage = 0;
    protected reset(): void { this.chargedUntil = 0; }
    protected cast(_p: Unit, ab: CDOTABaseAbility, _item: Item, now: number): void {
        if (ab.IsItem()) return;
        this.chargedUntil = now + this.v("duration");
        this.chargedDamage = this.v("damage") + Tw.itemProcManaCost(ab) * this.v("costPct") * 0.01;
    }
    protected hit(p: Unit, target: Unit, item: Item, now: number): void {
        if (now >= this.chargedUntil || target.IsMagicImmune()) return;
        this.chargedUntil = 0;
        const amount = math.min(target.GetMana(), this.v("mana"));
        if (amount > 0) {
            target.Script_ReduceMana(amount, item);
            p.GiveMana(amount);
        }
        Tw.playOneShotFollowFx(
            "particles/econ/items/antimage/antimage_weapon_basher_ti5_gold/am_manaburn_basher_ti_5_gold.vpcf", target);
        this.strikeDamage(p, target, item, this.chargedDamage);
    }
}

@registerModifier(FILE, "modifier_ot_boss_curtain_call")
class CurtainCall extends Signature {
    private scratch: Unit[] = [];
    protected hit(p: Unit, target: Unit, item: Item): void {
        const other = this.nearestOther(p, target, this.v("radius"), this.scratch);
        const victim = other ?? target;
        const pct = this.v(other === undefined ? "soloPct" : "bouncePct");
        Tw.playOneShotFollowFx("particles/units/heroes/hero_ringmaster/ringmaster_dagger_target_impact.vpcf", victim);
        this.strikeDamage(p, victim, item, p.GetAverageTrueAttackDamage(victim) * pct / 100, DamageTypes.PHYSICAL);
    }
}

@registerModifier(FILE, "modifier_ot_boss_nightmare_glass")
class NightmareGlass extends Signature {
    private lastByInflictor: Record<number, number | undefined> = {};
    protected reset(): void {
        this.lastByInflictor = {};
    }
    protected hurt(p: Unit, source: Unit, item: Item, now: number, event: ModifierInstanceEvent): void {
        const spell = event.inflictor;
        if (spell === undefined || spell.IsNull() || spell.IsItem() || spell.IsPassive() ||
            spell.IsToggle() || event.damage_category !== DamageCategory.SPELL || source.IsMagicImmune() ||
            source.IsDebuffImmune()) return;
        const icd = this.v("procIcdSec");
        const spellIdx = Tw.uEntIdx(spell);
        if (icd > 0 && spellIdx >= 0) {
            const prev = this.lastByInflictor[spellIdx];
            if (prev !== undefined && now - prev < icd) return;
            this.lastByInflictor[spellIdx] = now;
        }
        if (!source.IsSilenced()) {
            const count = this.GetStackCount() + 1;
            if (count < this.v("hits")) this.showCount(count);
            else {
                this.showCount(0);
                source.AddNewModifier(p, item, "modifier_ot_boss_nightmare_silence", { duration: this.v("duration") });
            }
        }
        this.strikeDamage(p, source, item, this.v("damage") + p.GetMaxMana() * this.v("manaPct") * 0.01);
    }
}

@registerModifier(FILE, "modifier_ot_boss_collapse_core")
class CollapseCore extends Signature {
    // A single pending zone per item. Snapshot the ground point, never the victim handle.
    private scratch: Unit[] = [];
    private center?: Vector;
    private damageAtCast = 0;
    private radius = 0;
    private warning?: ParticleID;
    public cancelBlast(): void {
        this.StartIntervalThink(-1);
        this.center = undefined;
        if (this.warning !== undefined) {
            ParticleManager.DestroyParticle(this.warning, true);
            ParticleManager.ReleaseParticleIndex(this.warning);
            this.warning = undefined;
        }
    }
    protected reset(): void { this.cancelBlast(); }
    OnDestroy(): void {
        if (Tw.IS_SRV) this.cancelBlast();
        super.OnDestroy();
    }
    protected hit(p: Unit, target: Unit, _item: Item, now: number): void {
        if (this.center !== undefined) {
            // Keep one telegraph and one area query even at maximum attack speed.
            this.damageAtCast += p.GetAverageTrueAttackDamage(target) * this.v("extraPct") * 0.01;
            return;
        }
        this.center = target.GetAbsOrigin();
        this.damageAtCast = this.v("damage") + p.GetAverageTrueAttackDamage(target) * this.v("attackPct") / 100;
        this.radius = this.v("radius");
        const delay = this.v("delay");
        this.warning = createGravityField("gravityCore", this.center, this.radius);
        this.StartIntervalThink(delay);
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        this.StartIntervalThink(-1);
        const p = this.GetParent();
        const item = this.active(p);
        // active() resets the pending zone when combat has ended or restarted.
        const center = this.center;
        this.cancelBlast();
        if (center === undefined || item === undefined) return;
        Tw.destroyTimedParticle(createGravityField("gravityPull", center, this.radius), 0.35);
        const enemies = Tw.queryEnemiesSpatialOrFind(p.GetTeamNumber(), center, this.radius, this.scratch);
        for (let i = 0; i < enemies.length; i++) {
            const enemy = enemies[i];
            if (this.IsNull() || this.resolveActivePakItem(p) !== item) break;
            this.strikeDamage(p, enemy, item, this.damageAtCast);
        }
        this.scratch.length = 0;
    }
}
