import { UnitAmountModifier } from "../shared/amount_modifier";
import { packNumbers, unpackNumbers } from "../shared/number_wire";
import { healFromEffect, releaseHealCredit, takeHealthCost } from "../shared/health_credit";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports) Custom `item_lua` New/Overhauled Shop Items & `pak01` Companion Modifiers (`Part E`):
 *  - Custom items:
 *      1. `item_ot_tw_caster_rapier` (Fixed Spell Amp and persistent magical hit charges, drops on combat death)
 *      2. `item_ot_tw_magic_bottle` (Passive regeneration and a periodic spell-triggered recovery window)
 *      2b. `item_ot_tw_lotus_orb` (`清莲宝珠`: Permanent Echo Shell and equipped resistance)
 *      3. `item_ot_tw_investor_blessing` (`终生契约`: Flat + percentage gold/round, Commander permanent consumable blessing)
 *      4. `item_ot_tw_seed_of_growth_blessing` (`生机赐福`: `+1.5` All Attributes Growth per level, Commander permanent consumable blessing)
 *      5. `item_ot_tw_berserkers_sabatons` (Phase Unholy toggle with temp Strength/damage/armor/slow resist and frozen-basis combat drain)
 *  - `pak01` Companion Modifiers (via `OtPakItemHookBase` cached item handle):
 *      - `item_desolator` -> `modifier_ot_pak_desolator_hook` + `modifier_ot_tw_desolator_kill_stacks` + `modifier_ot_tw_desolator_corrupt_bonus`
 *      - `item_heavy_blade` native on-hit potency
 *      - `item_yasha_and_kaya` -> `modifier_ot_pak_ynk_hook` + `modifier_ot_tw_ynk_kill_stacks`
 *      - `item_bfury` -> `modifier_ot_pak_bfury_dark_energy` (shared `ActiveExpandingWave[16]` ring)
 *      - `item_harpoon` -> `modifier_ot_pak_harpoon_truestrike`
 *      - `item_hydras_breath` -> `modifier_ot_pak_hydras_spell_lifesteal`
 */

import { BaseItem, BaseModifier, registerAbility, registerModifier } from "../lib/dota_ts_adapter";
import { ITEM_BASE_VALUES } from "../shared/item_base_values_generated";
import * as Tw from "./ot_timewarped_common";
import { ACTIVE_ITEM_SLOTS } from "../shared/equipment_slots";

const MOD_FILE = "items/ot_timewarped_items_e.lua";

function requireItemBaseValue(itemName: string, key: string): number {
    const row = ITEM_BASE_VALUES[itemName] as Readonly<Record<string, number | undefined>> | undefined;
    if (row === undefined) {
        error(`Missing catalog base values for ${itemName}`);
    }
    const val = row[key];
    if (val === undefined) {
        error(`Missing catalog base value ${itemName}.${key}`);
    }
    return val;
}

interface DroppedRapierRecord {
    physEntIdx: number;
    itemEntIdx: number;
}

function getOrCreateDroppedRapiers(): DroppedRapierRecord[] {
    const g = globalThis as unknown as { __otTwDroppedRapiers?: DroppedRapierRecord[] };
    if (Tw.IS_SRV && g.__otTwDroppedRapiers !== undefined) {
        return g.__otTwDroppedRapiers;
    }
    const list: DroppedRapierRecord[] = [];
    if (Tw.IS_SRV) {
        g.__otTwDroppedRapiers = list;
    }
    return list;
}

const M = {
    desolatedUntil: {} as Record<number, number | undefined>,
    desolatedBy: {} as Record<number, number | undefined>,
    desolatedTarget: {} as Record<number, CDOTA_BaseNPC | undefined>,
    desolatedByHandle: {} as Record<number, CDOTA_BaseNPC | undefined>,
    harpoonScratch: [] as CDOTA_BaseNPC[],
    hydrasScratch: [] as CDOTA_BaseNPC[],
    droppedRapiers: getOrCreateDroppedRapiers(),
    multiplyDecimalFn: undefined as ((a: number, b: number) => number) | undefined,
    multiplyDecimalChecked: false,
    casterRapierFuncs: undefined as ModifierFunction[] | undefined,
    magicBottlePassFuncs: undefined as ModifierFunction[] | undefined,
    lotusPassFuncs: undefined as ModifierFunction[] | undefined,
    magicBottleMods: Tw.IS_SRV
        ? ((
              globalThis as unknown as {
                  __otMagicBottleMods?: Set<CDOTA_Buff & { onRoundBoundary(isStarting: boolean): void }>;
              }
          ).__otMagicBottleMods ??= new Set())
        : undefined,
    investorBlessFuncs: undefined as ModifierFunction[] | undefined,
    seedBlessFuncs: undefined as ModifierFunction[] | undefined,
    inSabatonsSync: false,
    sabatonsMods: Tw.IS_SRV
        ? ((
              globalThis as unknown as {
                  __otSabatonsMods?: Set<CDOTA_Buff & { onRoundBoundary(isStarting: boolean): void }>;
              }
          ).__otSabatonsMods ??= new Set())
        : undefined,
    sabatonsFuncs: undefined as ModifierFunction[] | undefined,
    sabatonsUnholyFuncs: undefined as ModifierFunction[] | undefined,
    sabatonsUnholyStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    desoKillFuncs: undefined as ModifierFunction[] | undefined,
    desoCorruptBonusFuncs: undefined as ModifierFunction[] | undefined,
    harpoonFuncs: undefined as ModifierFunction[] | undefined,
    hydraExtraFuncs: undefined as ModifierFunction[] | undefined,
    harpoonSlowFuncs: undefined as ModifierFunction[] | undefined,
    pakHookSpecs: [
        { itemName: "item_desolator", modName: "modifier_ot_pak_desolator_hook" },
        { itemName: "item_heavy_blade", modName: "modifier_ot_pak_heavy_blade_hook" },
        { itemName: "item_yasha_and_kaya", modName: "modifier_ot_pak_ynk_hook" },
        { itemName: "item_bfury", modName: "modifier_ot_pak_bfury_dark_energy" },
        { itemName: "item_harpoon", modName: "modifier_ot_pak_harpoon_truestrike" },
        { itemName: "item_hydras_breath", modName: "modifier_ot_pak_hydras_spell_lifesteal" },
    ] as const,
};

// The intrinsic can bind before the rest of a spawn's loadout. Accept its
// final rebind during that frame, then ignore combat-only refreshes.
abstract class PoolPassive extends Tw.OtItemPassiveBase {
    private pulseEpoch = -1;
    private pulseFrame = -1;
    protected abstract snapshotPool(parent: CDOTA_BaseNPC): void;
    public commitPulseStats(): void {
        if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
        if ((globalThis as { __otCombatActive?: boolean }).__otCombatActive) {
            const epoch = Tw.itemRoundEpoch();
            const frame = GetFrameCount();
            if (epoch === this.pulseEpoch && frame !== this.pulseFrame) return;
            this.pulseEpoch = epoch;
            this.pulseFrame = frame;
        }
        this.snapshotPool(this.GetParent());
    }
}

// ============================================================================
// Group E1: Custom `item_lua` Items (`#36..#42`, < 50 LuaJIT locals)
// ============================================================================

function registerTimewarpedItemsGroupE1(): void {
    // 1.11 `item_ot_tw_caster_rapier` (Fixed Spell Amp and persistent magical hit charges, drops on combat death)
    @registerAbility("item_ot_tw_caster_rapier")
    class item_ot_tw_caster_rapier extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_caster_rapier_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_caster_rapier_passive")
    class modifier_ot_tw_caster_rapier_passive extends Tw.OtItemPassiveBase implements Tw.RapierChargeCounter {
        private baseAmp = 0;
        private perKillHitPct = 0;
        private maxHitPct = 0;
        private bestCharges = 0;

        public syncRapierCharges(count: number): void {
            this.bestCharges = count;
        }

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.baseAmp = Tw.ivAllowZero(ab, "bonus_spell_amp");
            this.perKillHitPct = Tw.ivAllowZero(ab, "hero_kill_spell_amp");
            this.maxHitPct = Tw.ivAllowZero(ab, "hero_kill_max_extra_amp");
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!parent.IsIllusion()) {
                this.bestCharges = 0;
                for (const slot of ACTIVE_ITEM_SLOTS) {
                    const item = parent.GetItemInSlot(slot);
                    if (item !== undefined && !item.IsNull() && item.GetAbilityName() === "item_ot_tw_caster_rapier") {
                        this.bestCharges = math.max(this.bestCharges, item.GetCurrentCharges(), item.GetSecondaryCharges());
                    }
                }
                hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onChargedAttack, true);
                hub.subscribeAnyDeath(parent, this, this.onRapierAnyDeath);
                hub.subscribeTarget(parent, "ON_DEATH", this, this.onRapierCarrierDeath);
            }
        }
        OnCreated(params: object): void {
            if (Tw.IS_SRV) {
                const ab = this.GetAbility() as CDOTA_Item | undefined;
                if (ab !== undefined && !ab.IsNull()) {
                    const sec = ab.GetSecondaryCharges();
                    const cur = ab.GetCurrentCharges();
                    const best = math.max(sec, cur);
                    if (best > 0) {
                        if (cur !== best) ab.SetCurrentCharges(best);
                        if (sec !== best) ab.SetSecondaryCharges(best);
                    }
                }
            }
            super.OnCreated(params);
        }
        private onRapierAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (
                !Tw.IS_SRV ||
                (globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true ||
                !this.isPrimaryFast()
            ) {
                return;
            }
            const p = this.GetParent();
            if (
                p === undefined ||
                !p.HasInventory() ||
                p.IsMuted() ||
                !Tw.isKillCreditedToCarrier(p, deadUnit, killer) ||
                !Tw.isHeroOrLeaderThreat(deadUnit)
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(p)) {
                return;
            }
            let bestItem: CDOTA_Item | undefined;
            let bestCur = -1;
            let bestMax = 1;
            for (const s of ACTIVE_ITEM_SLOTS) {
                const it = p.GetItemInSlot(s);
                if (
                    it === undefined ||
                    it.IsNull() ||
                    it.GetAbilityName() !== "item_ot_tw_caster_rapier" ||
                    !Tw.isEquippedItemActiveUnmuted(p, it, s)
                ) {
                    continue;
                }
                const perKill = Tw.ivAllowZero(it, "hero_kill_spell_amp");
                const maxExtra = Tw.ivAllowZero(it, "hero_kill_max_extra_amp");
                if (perKill <= 0 || maxExtra <= 0) continue;
                const maxStacks = math.max(1, math.ceil(maxExtra / perKill));
                const cur = math.max(it.GetCurrentCharges(), it.GetSecondaryCharges());
                if (cur < maxStacks && cur > bestCur) {
                    bestCur = cur;
                    bestMax = maxStacks;
                    bestItem = it;
                }
            }
            if (bestItem !== undefined) {
                const next = math.min(bestMax, bestCur + 1);
                this.bestCharges = math.max(this.bestCharges, next);
                bestItem.SetCurrentCharges(next);
                bestItem.SetSecondaryCharges(next);
                Tw.emitItemSound("Item.PickUpGemWorld", p);
            }
        }
        private onRapierCarrierDeath(): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                p.IsIllusion() ||
                !p.HasInventory() ||
                p.GetTeamNumber() !== DotaTeam.GOODGUYS
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(p, true)) {
                return;
            }
            const dropOrigin = p.GetAbsOrigin();
            const prevSync = Tw.hasEntFlag(p, Tw.TwUnitFlag.ALLOW_ITEM_SYNC);
            Tw.setEntFlag(p, Tw.TwUnitFlag.ALLOW_ITEM_SYNC, true);
            for (const s of ACTIVE_ITEM_SLOTS) {
                const it = p.GetItemInSlot(s);
                if (it === undefined || it.IsNull() || it.GetAbilityName() !== "item_ot_tw_caster_rapier") {
                    continue;
                }
                if (Tw.ivAllowZero(it, "droppable_on_death") <= 0) continue;
                const itEntIdx = it.entindex() as number;
                it.SetDroppable(true);
                p.DropItemAtPositionImmediate(it, dropOrigin);
                const container = it.GetContainer();
                if (container !== undefined && !container.IsNull()) {
                    M.droppedRapiers.push({
                        physEntIdx: container.entindex() as number,
                        itemEntIdx: itEntIdx,
                    });
                }
            }
            Tw.setEntFlag(p, Tw.TwUnitFlag.ALLOW_ITEM_SYNC, prevSync);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.casterRapierFuncs ??= [ModifierFunction.SPELL_AMPLIFY_PERCENTAGE]);
        }
        GetModifierSpellAmplify_Percentage(): number {
            return this.isPrimaryFast() ? this.baseAmp : 0;
        }
        private onChargedAttack(event: ModifierAttackEvent): void {
            if (this.bestCharges <= 0 || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            const target = event.target;
            const ab = this.GetAbility();
            if (!p.IsAlive() || p.IsMuted() || p.PassivesDisabled() || event.attacker !== p ||
                !Tw.isEquippedItemActiveUnmuted(p, ab) ||
                !Tw.isEligibleCombatRecipient(target) || target.GetTeamNumber() === p.GetTeamNumber() ||
                target.IsBuilding() || target.IsOther()) return;
            const pct = math.min(this.maxHitPct, this.bestCharges * this.perKillHitPct);
            Tw.dealEchoItemDamage(p, target, ab, p.GetAverageTrueAttackDamage(target) * pct * 0.01);
        }
    }

    // Arcane Bottle restores health and mana on spell casts during each drinking window.
    @registerAbility("item_ot_tw_magic_bottle")
    class item_ot_tw_magic_bottle extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_magic_bottle_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_magic_bottle_passive")
    class modifier_ot_tw_magic_bottle_passive extends PoolPassive {
        private triggerActive = false;
        private hpFlat = 0;
        private hpMaxPct = 0;
        private mpFlat = 0;
        private mpMaxPct = 0;
        private manaRegen = 0;
        private triggerInterval = 0;
        private buffDur = 0;

        OnCreated(params: object): void {
            if (Tw.IS_SRV) {
                this.SetHasCustomTransmitterData(true);
                M.magicBottleMods?.add(this);
            }
            super.OnCreated(params);
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                M.magicBottleMods?.delete(this);
                this.triggerActive = false;
                this.StartIntervalThink(-1);
            }
            super.OnDestroy();
        }
        protected snapshotPool(parent: CDOTA_BaseNPC): void {
            const rate = this.mpFlat + parent.GetMaxMana() * this.mpMaxPct * 0.01;
            if (this.manaRegen !== rate) {
                this.manaRegen = rate;
                this.SendBuffRefreshToClients();
            }
        }
        AddCustomTransmitterData(): { regen: number } {
            return packNumbers({ regen: this.manaRegen });
        }
        HandleCustomTransmitterData(data: { regen: number }): void {
            this.manaRegen = unpackNumbers(data).regen;
        }
        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.hpFlat = Tw.ivAllowZero(ab, "hp_regen_flat");
            this.hpMaxPct = Tw.ivAllowZero(ab, "hp_regen_max_pct");
            this.mpFlat = Tw.ivAllowZero(ab, "mp_regen_flat");
            this.mpMaxPct = Tw.ivAllowZero(ab, "mp_regen_max_pct");
            this.triggerInterval = Tw.ivAllowZero(ab, "trigger_cooldown");
            this.buffDur = Tw.ivAllowZero(ab, "buff_duration");
        }
        protected onPrimaryStateChanged(parent: CDOTA_BaseNPC | undefined, isPrim: boolean): void {
            if (!Tw.IS_SRV) return;
            const hub = Tw.getItemEventHub();
            const inCombat =
                (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
                (parent !== undefined && !parent.IsNull() && hub !== undefined && hub.isUnitInActiveCombat(parent));
            const active = isPrim && parent !== undefined && !parent.IsNull() && !Tw.isWeakIllusion(parent);
            if (isPrim && parent && !parent.IsNull()) this.commitPulseStats();
            const wantThink = active && inCombat;
            if (wantThink !== this.triggerActive) {
                this.triggerActive = wantThink;
                this.StartIntervalThink(wantThink ? 0.5 : -1);
            }
        }
        public onRoundBoundary(isStarting: boolean): void {
            if (!Tw.IS_SRV) return;
            if (!isStarting) {
                this.triggerActive = false;
                this.StartIntervalThink(-1);
                return;
            }
            const p = this.GetParent();
            const active = this.isPrimaryFast() && p !== undefined && !p.IsNull() && !Tw.isWeakIllusion(p);
            this.triggerActive = active;
            this.StartIntervalThink(active ? 0.05 : -1);
        }
        public resetRefreshablePassiveIcd(): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            const inCombat =
                (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
                (p !== undefined && !p.IsNull() && hub !== undefined && hub.isUnitInActiveCombat(p));
            if (inCombat) {
                this.triggerActive = true;
                this.StartIntervalThink(0.05);
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            const ab = this.GetAbility();
            const hub = Tw.getItemEventHub();
            const inCombat =
                (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
                (hub !== undefined && p !== undefined && !p.IsNull() && hub.isUnitInActiveCombat(p));
            if (!inCombat) {
                this.triggerActive = false;
                this.StartIntervalThink(-1);
                return;
            }
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.IsMuted() ||
                p.PassivesDisabled() ||
                ab === undefined ||
                ab.IsNull() ||
                !Tw.isEquippedItemActiveUnmuted(p, ab) ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
            ) {
                this.StartIntervalThink(0.5);
                return;
            }
            if (!ab.IsCooldownReady()) {
                const rem = ab.GetCooldownTimeRemaining();
                this.StartIntervalThink(math.max(0.25, rem));
                return;
            }
            ab.UseResources(false, false, false, true);
            if (ab.IsCooldownReady()) {
                ab.StartCooldown(this.triggerInterval);
            }
            p.AddNewModifier(p, ab, "modifier_ot_tw_magic_bottle_buff", { duration: this.buffDur });
            Tw.emitItemSound("Bottle.Drink", p);
            const nextCd = ab.GetCooldownTimeRemaining();
            this.StartIntervalThink(math.max(0.5, nextCd > 0 ? nextCd : this.triggerInterval));
        }
        DeclareFunctions(): ModifierFunction[] {
            return this.mergeTraitDeclaredFuncs(
                (M.magicBottlePassFuncs ??= [
                    ModifierFunction.HEALTH_REGEN_CONSTANT,
                    ModifierFunction.HEALTH_REGEN_PERCENTAGE,
                    ModifierFunction.MANA_REGEN_CONSTANT,
                ]),
            );
        }
        GetModifierConstantHealthRegen(): number {
            return this.isPrimaryFast() ? this.hpFlat : 0;
        }
        GetModifierHealthRegenPercentage(): number {
            return this.isPrimaryFast() ? this.hpMaxPct : 0;
        }
        GetModifierConstantManaRegen(): number {
            return this.isPrimaryFast() ? this.manaRegen : 0;
        }
    }

    // 2.1b `item_ot_tw_lotus_orb` (`1.23` Permanent Echo Shell via `OtItemPassiveBase.permanentLotus`, `0 Hz` idle)
    @registerAbility("item_ot_tw_lotus_orb")
    class item_ot_tw_lotus_orb extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_lotus_orb_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_lotus_orb_passive")
    class modifier_ot_tw_lotus_orb_passive extends Tw.OtItemPassiveBase {
        private magicResist = 0;
        private regen = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.magicResist = Tw.ivAllowZero(ab, "aura_magic_resist");
            this.regen = Tw.ivAllowZero(ab, "aura_health_regen");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.lotusPassFuncs ??= this.mergeTraitDeclaredFuncs([
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.HEALTH_REGEN_CONSTANT,
            ]));
        }
        GetModifierMagicalResistanceBonus(): number { return this.isPrimaryFast() ? this.magicResist : 0; }
        GetModifierConstantHealthRegen(): number { return this.isPrimaryFast() ? this.regen : 0; }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_magic_bottle_buff")
    class modifier_ot_tw_magic_bottle_buff extends BaseModifier {
        private healPct = 0;
        private manaPct = 0;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_magic_bottle", "bottle_arcane");
        }
        GetEffectName(): string {
            return "particles/econ/events/seasonal_reward_line_fall_2025/bottle_fallrewardline_2025.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        OnCreated(): void {
            this.OnRefresh();
            if (Tw.IS_SRV) {
                Tw.getItemEventHub()?.subscribeSource(this.GetParent(), "ON_ABILITY_FULLY_CAST", this, this.onSpellCast);
            }
        }
        OnRefresh(): void {
            const ab = this.GetAbility();
            this.healPct = Tw.ivAllowZero(ab, "cast_heal_missing_pct");
            this.manaPct = Tw.ivAllowZero(ab, "cast_mana_refund_pct");
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
        private onSpellCast(event: ModifierAbilityEvent): void {
            const p = this.GetParent();
            const cast = event.ability;
            const item = this.GetAbility();
            if (event.unit !== p || !p.IsAlive() || item === undefined || item.IsNull() ||
                cast === undefined || cast.IsNull() || cast.IsItem() || cast.IsPassive() || cast.IsToggle()) return;
            const lost = math.max(0, p.GetMaxHealth() - p.GetHealth());
            const cost = Tw.itemProcManaCost(cast);
            if (lost > 0) healFromEffect(this, p, lost * this.healPct * 0.01, item);
            if (cost > 0) p.GiveMana(cost * this.manaPct * 0.01);
        }
    }

    // 2.2 `item_ot_tw_investor_blessing` (permanent Commander income blessing)
    @registerAbility("item_ot_tw_investor_blessing")
    class item_ot_tw_investor_blessing extends BaseItem {}

    @registerModifier(MOD_FILE, "modifier_ot_tw_investor_blessing")
    class modifier_ot_tw_investor_blessing extends BaseModifier {
        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_investor_blessing", "philosophers_stone");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.investorBlessFuncs ??= [ModifierFunction.TOOLTIP, ModifierFunction.TOOLTIP2]);
        }
        OnTooltip(): number {
            return math.floor(Tw.scaledItemValue(this.GetParent(), "item_ot_tw_investor_blessing", "round_gold_base"));
        }
        OnTooltip2(): number {
            return Tw.scaledItemValue(this.GetParent(), "item_ot_tw_investor_blessing", "round_gold_pct");
        }
    }

    function mulDecimalSrv(a: number, b: number): number {
        if (!Tw.IS_SRV) return a * b;
        if (!M.multiplyDecimalChecked) {
            M.multiplyDecimalChecked = true;
            const dynReq = require as unknown as (this: void, m: string) => unknown;
            const mod = dynReq("core.numeric_text") as { multiplyDecimal?: (x: number, y: number) => number };
            M.multiplyDecimalFn = mod?.multiplyDecimal;
        }
        return M.multiplyDecimalFn !== undefined ? M.multiplyDecimalFn(a, b) : a * b;
    }

    // 2.4 `item_ot_tw_seed_of_growth_blessing` (+1.5 All Stats Growth per Level, permanent Commander blessing)
    @registerAbility("item_ot_tw_seed_of_growth_blessing")
    class item_ot_tw_seed_of_growth_blessing extends BaseItem {}

    @registerModifier(MOD_FILE, "modifier_ot_tw_seed_of_growth_blessing")
    class modifier_ot_tw_seed_of_growth_blessing extends BaseModifier {
        private perLvl = 0;
        private cachedLvl = 0;
        private totalBonus = 0;
        private lastSyncedPer = -1;
        private lastSyncedTotal = -1;
        private readonly txScratch: { perLvl: number; totalBonus: number } = { perLvl: 0, totalBonus: 0 };

        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPermanent(): boolean {
            return true;
        }
        RemoveOnDeath(): boolean {
            return false;
        }
        GetAttributes(): ModifierAttribute {
            return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_seed_of_growth_blessing", "ironwood_tree");
        }
        private refreshGrowthRate(): void {
            const p = this.GetParent();
            this.perLvl = Tw.scaledItemValue(p, "item_ot_tw_seed_of_growth_blessing", "attr_growth_per_level", 0, true);
            if (Tw.IS_SRV && p !== undefined && !p.IsNull()) {
                const lvl = typeof p.GetLevel === "function" ? math.max(1, p.GetLevel()) : 1;
                this.cachedLvl = lvl;
                this.totalBonus = mulDecimalSrv(lvl, this.perLvl);
            }
        }
        OnCreated(): void {
            this.refreshGrowthRate();
            if (Tw.IS_SRV) {
                this.SetHasCustomTransmitterData(true);
                this.lastSyncedPer = this.perLvl;
                this.lastSyncedTotal = this.totalBonus;
                this.SendBuffRefreshToClients();
            }
        }
        OnRefresh(): void {
            this.refreshGrowthRate();
            if (Tw.IS_SRV && (this.perLvl !== this.lastSyncedPer || this.totalBonus !== this.lastSyncedTotal)) {
                this.lastSyncedPer = this.perLvl;
                this.lastSyncedTotal = this.totalBonus;
                this.SendBuffRefreshToClients();
                const parent = this.GetParent();
                if (Tw.isHeroOrSpiritBear(parent)) parent.CalculateStatBonus(true);
            }
        }
        AddCustomTransmitterData(): { perLvl: number; totalBonus: number } {
            this.txScratch.perLvl = this.perLvl;
            this.txScratch.totalBonus = this.totalBonus;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { perLvl?: number; totalBonus?: number } | undefined): void {
            if (data !== undefined) data = unpackNumbers(data);
            if (data !== undefined) {
                if (typeof data.perLvl === "number" && data.perLvl >= 0) {
                    this.perLvl = data.perLvl;
                    this.cachedLvl = 0;
                }
                if (typeof data.totalBonus === "number" && data.totalBonus >= 0) {
                    this.totalBonus = data.totalBonus;
                }
            }
        }
        private computeBlessGrowthStat(): number {
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return 0;
            const lvl = typeof p.GetLevel === "function" ? math.max(1, p.GetLevel()) : 1;
            if (Tw.IS_SRV) {
                if (lvl !== this.cachedLvl) {
                    this.cachedLvl = lvl;
                    this.totalBonus = mulDecimalSrv(lvl, this.perLvl);
                }
                return this.totalBonus;
            }
            if (this.perLvl <= 0) return this.totalBonus;
            if (lvl !== this.cachedLvl) {
                this.cachedLvl = lvl;
                this.totalBonus = math.floor(lvl * this.perLvl * 1000 + 0.5) / 1000;
            }
            return this.totalBonus;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.seedBlessFuncs ??= [
                ModifierFunction.STATS_STRENGTH_BONUS,
                ModifierFunction.STATS_AGILITY_BONUS,
                ModifierFunction.STATS_INTELLECT_BONUS,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierBonusStats_Strength(): number {
            return this.computeBlessGrowthStat();
        }
        GetModifierBonusStats_Agility(): number {
            return this.computeBlessGrowthStat();
        }
        GetModifierBonusStats_Intellect(): number {
            return this.computeBlessGrowthStat();
        }
        OnTooltip(): number {
            return this.computeBlessGrowthStat();
        }
        OnTooltip2(): number {
            return this.perLvl;
        }
    }
}
registerTimewarpedItemsGroupE1();

// ============================================================================
// Group E1b: `item_ot_tw_berserkers_sabatons` (Custom `item_lua` Sabatons of Mordiggian)
// ============================================================================

function registerTimewarpedSabatons(): void {
    function findOtherToggledSabatons(
        unit: CDOTA_BaseNPC,
        excludePass: modifier_ot_tw_sabatons_passive,
    ): CDOTABaseAbility | undefined {
        const mods = unit.FindAllModifiersByName("modifier_ot_tw_sabatons_passive") as modifier_ot_tw_sabatons_passive[];
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m !== undefined && !m.IsNull() && m !== excludePass) {
                const ab = m.GetAbility();
                if (Tw.isEquippedItemActiveUnmuted(unit, ab) && ab.GetToggleState()) {
                    return ab;
                }
            }
        }
        return undefined;
    }

    function findPrimarySabatonsPassive(unit: CDOTA_BaseNPC): modifier_ot_tw_sabatons_passive | undefined {
        const mods = unit.FindAllModifiersByName("modifier_ot_tw_sabatons_passive") as modifier_ot_tw_sabatons_passive[];
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m !== undefined && !m.IsNull() && m.isSabatonsPrimary()) {
                return m;
            }
        }
        return undefined;
    }

    function toggleOffAllSabatonsAbilities(unit: CDOTA_BaseNPC, fallbackAb?: CDOTA_Item): void {
        const prevSync = M.inSabatonsSync;
        M.inSabatonsSync = true;
        const mods = unit.FindAllModifiersByName("modifier_ot_tw_sabatons_passive") as modifier_ot_tw_sabatons_passive[];
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m === undefined || m.IsNull()) continue;
            const item = m.GetAbility() as CDOTA_Item | undefined;
            if (item !== undefined && !item.IsNull() && item.GetToggleState()) {
                item.ToggleAbility();
            }
        }
        if (fallbackAb !== undefined && !fallbackAb.IsNull() && fallbackAb.GetToggleState()) {
            fallbackAb.ToggleAbility();
        }
        M.inSabatonsSync = prevSync;
    }

    function syncAllSabatons(unit: CDOTA_BaseNPC, wantOn: boolean, sourceItem: CDOTABaseAbility): void {
        if (M.inSabatonsSync) return;
        M.inSabatonsSync = true;
        const toggleCd = Tw.ivAllowZero(sourceItem, "toggle_cooldown");
        const mods = unit.FindAllModifiersByName("modifier_ot_tw_sabatons_passive") as modifier_ot_tw_sabatons_passive[];
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m === undefined || m.IsNull()) continue;
            const ab = m.GetAbility() as CDOTA_Item | undefined;
            if (!wantOn) {
                if (ab !== undefined && !ab.IsNull() && ab !== sourceItem && ab.GetToggleState()) {
                    ab.ToggleAbility();
                }
                if (toggleCd > 0 && Tw.isEquippedItemActiveUnmuted(unit, ab)) {
                    ab.StartCooldown(toggleCd);
                }
                continue;
            }
            if (!Tw.isEquippedItemActiveUnmuted(unit, ab)) continue;
            if (ab !== sourceItem && ab.GetToggleState() !== wantOn) {
                ab.ToggleAbility();
            }
            if (toggleCd > 0) {
                ab.StartCooldown(toggleCd);
            }
        }
        if (wantOn) {
            unit.AddNewModifier(unit, sourceItem, "modifier_ot_tw_sabatons_unholy", {});
        } else {
            unit.RemoveModifierByName("modifier_ot_tw_sabatons_unholy");
        }
        M.inSabatonsSync = false;
    }

    @registerAbility("item_ot_tw_berserkers_sabatons")
    class item_ot_tw_berserkers_sabatons extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_sabatons_passive";
        }
        GetAbilityTextureName(): string {
            return Tw.resolveItemStemTex(
                "item_ot_tw_berserkers_sabatons",
                this.GetToggleState() ? "berserkers_sabatons_active" : "berserkers_sabatons",
            );
        }
        GetTexture(): string {
            return this.GetAbilityTextureName();
        }
        OnToggle(): void {
            if (!Tw.IS_SRV || M.inSabatonsSync) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const wantOn = this.GetToggleState();
            if (
                wantOn &&
                (
                    !caster.IsAlive() ||
                    caster.IsMuted() ||
                    Tw.isWeakIllusion(caster) ||
                    !Tw.isEquippedItemActiveUnmuted(caster, this)
                )
            ) {
                const prevSync = M.inSabatonsSync;
                M.inSabatonsSync = true;
                this.ToggleAbility();
                M.inSabatonsSync = prevSync;
                caster.RemoveModifierByName("modifier_ot_tw_sabatons_unholy");
                return;
            }
            if (!caster.IsIllusion()) {
                Tw.emitItemSound(wantOn ? "DOTA_Item.Armlet.Activate" : "DOTA_Item.Armlet.DeActivate", caster);
            }
            syncAllSabatons(caster, wantOn, this);
        }
    }

    interface SabatonsUnholyTx {
        str: number;
        nhp: number;
        dmg: number;
        arm: number;
        sr: number;
        msm: number;
        msr: number;
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_sabatons_passive")
    class modifier_ot_tw_sabatons_passive extends PoolPassive {
        private unholy?: modifier_ot_tw_sabatons_unholy;
        private drainActive = false;
        private msMelee = 0;
        private msRanged = 0;
        private healthRegenPct = 0;
        private hpRegenAmp = 0;
        private floorHp = 0;
        private passivePerSec = 0;
        private extraPerSec = 0;

        IsHidden(): boolean {
            return true;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_berserkers_sabatons", "berserkers_sabatons");
        }
        private isUnitInCombat(p: CDOTA_BaseNPC | undefined): boolean {
            const hub = Tw.getItemEventHub();
            return (
                (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
                (p !== undefined && !p.IsNull() && hub !== undefined && hub.isUnitInActiveCombat(p))
            );
        }
        private syncDrainTicker(inCombat?: boolean): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const combat = inCombat !== undefined ? inCombat : this.isUnitInCombat(p);
            const want =
                combat &&
                this.isPrimaryFast() &&
                p !== undefined &&
                !p.IsNull() &&
                p.IsAlive() &&
                !Tw.isWeakIllusion(p);
            if (want !== this.drainActive) {
                this.drainActive = want;
                this.StartIntervalThink(want ? 0.25 : -1);
            }
        }
        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.msMelee = Tw.ivAllowZero(ab, "bonus_movement_speed_melee");
            this.msRanged = Tw.ivAllowZero(ab, "bonus_movement_speed_ranged");
            this.healthRegenPct = Tw.ivAllowZero(ab, "base_regen_pct");
            this.hpRegenAmp = Tw.ivAllowZero(ab, "hp_regen_amp");
        }
        public isSabatonsPrimary(): boolean {
            return this.isPrimaryFast();
        }
        protected snapshotPool(parent: CDOTA_BaseNPC): void {
            const ab = this.GetAbility();
            const heroOrBear = Tw.isHeroOrSpiritBear(parent);
            let tempHp = 0;
            if (heroOrBear) {
                const tempStr = Tw.getUnitTempStr(parent);
                if (tempStr > 0) {
                    tempHp = tempStr * Tw.getDerivedHpPerStr();
                }
            } else {
                const activeUnholy =
                    this.unholy !== undefined && !this.unholy.IsNull() && !this.unholy.expiring
                        ? this.unholy
                        : (parent.FindModifierByName("modifier_ot_tw_sabatons_unholy") as
                              | modifier_ot_tw_sabatons_unholy
                              | undefined);
                if (activeUnholy !== undefined && !activeUnholy.IsNull() && !activeUnholy.expiring) {
                    tempHp = activeUnholy.getNonHeroHp();
                }
            }
            const baseMaxHp = math.max(1, parent.GetMaxHealth() - tempHp);
            const onePct = baseMaxHp * 0.01;
            this.floorHp = math.max(1, onePct * Tw.ivAllowZero(ab, "sac_hp_floor_pct", 0, true));
            this.passivePerSec = onePct * Tw.ivAllowZero(ab, "sac_drain_max_hp_pct", 0, true);
            this.extraPerSec = Tw.ivAllowZero(ab, "unholy_health_drain_per_second", 0, true);
        }
        public setToggle(active?: modifier_ot_tw_sabatons_unholy): void {
            if (this.unholy !== active && Tw.IS_SRV) {
                const p = this.GetParent();
                if (p !== undefined && !p.IsNull()) releaseHealCredit(this, p);
            }
            this.unholy = active;
            if (Tw.IS_SRV) this.syncDrainTicker();
        }
        protected bindPrimaryHubSubscriptions(p: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(p)) {
                hub.subscribeTarget(p, "ON_DEATH", this, this.onCarrierDeath);
            }
        }
        private onCarrierDeath(): void {
            if (!Tw.IS_SRV) return;
            this.drainActive = false;
            this.StartIntervalThink(-1);
        }
        OnCreated(params: object): void {
            if (Tw.IS_SRV) M.sabatonsMods?.add(this);
            super.OnCreated(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility() as CDOTA_Item | undefined;
            if (
                p !== undefined &&
                !p.IsNull() &&
                !Tw.isWeakIllusion(p) &&
                Tw.isEquippedItemActiveUnmuted(p, ab) &&
                ab.GetToggleState()
            ) {
                p.AddNewModifier(p, ab, "modifier_ot_tw_sabatons_unholy", {});
            }
            this.syncDrainTicker();
        }
        protected onPrimaryStateChanged(parent: CDOTA_BaseNPC | undefined, isPrim: boolean): void {
            if (!Tw.IS_SRV) return;
            if (isPrim && parent && !parent.IsNull()) {
                this.commitPulseStats();
                this.setToggle(
                    parent.FindModifierByName("modifier_ot_tw_sabatons_unholy") as
                        | modifier_ot_tw_sabatons_unholy
                        | undefined,
                );
                this.unholy?.ForceRefresh();
            } else {
                this.setToggle();
                if (parent !== undefined && !parent.IsNull()) releaseHealCredit(this, parent);
            }
            this.syncDrainTicker();
        }
        public onRoundBoundary(isStarting: boolean): void {
            if (!Tw.IS_SRV) return;
            if (!isStarting) {
                this.drainActive = false;
                this.StartIntervalThink(-1);
                const p = this.GetParent();
                if (p !== undefined && !p.IsNull()) releaseHealCredit(this, p);
                return;
            }
            if (this.isPrimaryFast()) {
                this.commitPulseStats();
            }
            this.syncDrainTicker(true);
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                M.sabatonsMods?.delete(this);
                this.drainActive = false;
                this.StartIntervalThink(-1);
                const p = this.GetParent();
                if (p !== undefined && !p.IsNull()) releaseHealCredit(this, p);
            }
            super.OnDestroy();
        }
        protected onAfterSiblingPromotion(parent: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || parent === undefined || parent.IsNull()) return;
            const otherAb = findOtherToggledSabatons(parent, this);
            if (otherAb !== undefined) {
                parent.AddNewModifier(parent, otherAb, "modifier_ot_tw_sabatons_unholy", {});
            } else {
                parent.RemoveModifierByName("modifier_ot_tw_sabatons_unholy");
            }
        }
        // Combat-only 0.25s drain ticker using deployment-frozen pool basis (zero GetMaxHealth/stat queries).
        OnIntervalThink(): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast()) {
                this.drainActive = false;
                this.StartIntervalThink(-1);
                return;
            }
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                !this.isUnitInCombat(p)
            ) {
                this.drainActive = false;
                this.StartIntervalThink(-1);
                return;
            }
            if (Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)) {
                return;
            }
            const ab = this.GetAbility() as CDOTA_Item | undefined;
            if (ab === undefined || ab.IsNull()) {
                this.drainActive = false;
                this.StartIntervalThink(-1);
                return;
            }
            if (p.IsMuted() || !Tw.isEquippedItemActiveUnmuted(p, ab)) {
                if (ab.GetToggleState() || (this.unholy !== undefined && !this.unholy.IsNull())) {
                    toggleOffAllSabatonsAbilities(p, ab);
                    p.RemoveModifierByName("modifier_ot_tw_sabatons_unholy");
                }
                return;
            }
            if (p.IsInvulnerable()) {
                return;
            }
            const unholyOn =
                this.unholy !== undefined && !this.unholy.IsNull() && !this.unholy.expiring && ab.GetToggleState();
            const curHp = p.GetHealth();
            let rawCost = 0;
            if (unholyOn && this.extraPerSec > 0) {
                rawCost += this.extraPerSec * 0.25;
            }
            if (curHp > this.floorHp && this.passivePerSec > 0) {
                rawCost += math.min(curHp - this.floorHp, this.passivePerSec * 0.25);
            }
            if (rawCost <= 0) {
                return;
            }
            const minAllowedHp = unholyOn ? 1 : math.ceil(this.floorHp);
            const room = math.max(0, curHp - minAllowedHp);
            if (room <= 0) {
                return;
            }
            const debit = takeHealthCost(this, p, rawCost, room, "Sabatons");
            if (debit > 0) {
                p.ModifyHealth(math.max(1, curHp - debit), ab, false, 0);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.sabatonsFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_UNIQUE,
                ModifierFunction.HEALTH_REGEN_PERCENTAGE,
                Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
                ModifierFunction.ON_RESPAWN,
            ]);
        }
        OnRespawn(ev: ModifierUnitEvent): void {
            if (Tw.IS_SRV && ev !== undefined && ev.unit === this.GetParent()) {
                this.syncDrainTicker();
            }
        }
        GetModifierMoveSpeedBonus_Special_Boots(): number {
            if (!this.isPrimaryFast()) return 0;
            const p = this.GetParent();
            return p !== undefined && !p.IsNull() && p.IsRangedAttacker() ? this.msRanged : this.msMelee;
        }
        GetModifierHealthRegenPercentage(): number {
            return this.healthRegenPct;
        }
        GetModifierPropertyRestorationAmplification(): number {
            return this.hpRegenAmp;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_sabatons_unholy")
    class modifier_ot_tw_sabatons_unholy extends BaseModifier {
        public expiring = false;
        private appliedStr = 0;
        private nonHeroHp = 0;
        private bonusDmg = 0;
        private bonusArmor = 0;
        private slowRes = 0;
        private msMelee = 0;
        private msRanged = 0;
        private readonly txScratch: SabatonsUnholyTx = {
            str: 0,
            nhp: 0,
            dmg: 0,
            arm: 0,
            sr: 0,
            msm: 0,
            msr: 0,
        };

        public getNonHeroHp(): number {
            return this.nonHeroHp;
        }
        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_berserkers_sabatons", "berserkers_sabatons_active");
        }
        GetEffectName(): string {
            return "particles/items_fx/armlet.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private applyUnholyState(isCreate: boolean): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const primaryPass = findPrimarySabatonsPassive(p);
            let ab = this.GetAbility();
            if (!Tw.isEquippedItemActiveUnmuted(p, ab)) {
                const primAb = primaryPass?.GetAbility();
                if (Tw.isEquippedItemActiveUnmuted(p, primAb)) {
                    ab = primAb;
                }
            }
            const heroOrBear = Tw.isHeroOrSpiritBear(p);
            const hpBefore = p.GetHealth();
            // Clear own contribution on refresh so specials always price at pre-toggle potency.
            if (!isCreate && heroOrBear && this.appliedStr > 0) {
                Tw.clearTempAttrSource(p, "item_sabatons_unholy");
            }
            // Price all special values BEFORE pushing temp Strength into temp_attr_ledger.
            const nextStr = math.max(0, Tw.ivAllowZero(ab, "unholy_bonus_strength"));
            const nextDmg = Tw.ivAllowZero(ab, "unholy_bonus_damage");
            const nextArmor = Tw.ivAllowZero(ab, "unholy_bonus_armor");
            const nextSlowRes = Tw.ivAllowZero(ab, "unholy_bonus_slow_resistance");
            const nextMsMelee = Tw.ivAllowZero(ab, "phase_movement_speed");
            const nextMsRanged = Tw.ivAllowZero(ab, "phase_movement_speed_range");
            this.appliedStr = nextStr;
            this.nonHeroHp = !heroOrBear ? nextStr * Tw.getDerivedHpPerStr() : 0;
            this.bonusDmg = nextDmg;
            this.bonusArmor = nextArmor;
            this.slowRes = nextSlowRes;
            this.msMelee = nextMsMelee;
            this.msRanged = nextMsRanged;
            if (heroOrBear) {
                Tw.setTempAttrSource(p, "item_sabatons_unholy", nextStr, 0, 0);
            }
            this.SendBuffRefreshToClients();
            if (p.IsAlive()) {
                if (heroOrBear && typeof p.CalculateStatBonus === "function") {
                    p.CalculateStatBonus(true);
                } else if (!heroOrBear) {
                    const genericP = p as CDOTA_BaseNPC & { CalculateGenericBonuses?: () => void };
                    if (typeof genericP.CalculateGenericBonuses === "function") {
                        genericP.CalculateGenericBonuses();
                    }
                }
                // Flat current-HP toggle invariant: zero free Armlet HP, nonlethal >= 1 HP.
                p.SetHealth(math.max(1, math.min(p.GetMaxHealth(), hpBefore)));
            }
            if (primaryPass !== undefined) primaryPass.setToggle(this);
        }
        OnCreated(): void {
            if (Tw.IS_SRV) {
                this.expiring = false;
                this.SetHasCustomTransmitterData(true);
                this.applyUnholyState(true);
                Tw.notifyUnitItemAmbientVfx(this.GetParent());
            }
        }
        OnRefresh(): void {
            if (Tw.IS_SRV) {
                this.expiring = false;
                this.applyUnholyState(false);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.expiring = true;
            const p = this.GetParent();
            if (!p || p.IsNull()) return;
            const hpBefore = p.GetHealth();
            const heroOrBear = Tw.isHeroOrSpiritBear(p);
            const ab = this.GetAbility() as CDOTA_Item | undefined;
            if (heroOrBear) {
                Tw.clearTempAttrSource(p, "item_sabatons_unholy");
            }
            this.appliedStr = 0;
            this.nonHeroHp = 0;
            if (p.IsAlive()) {
                if (heroOrBear && typeof p.CalculateStatBonus === "function") {
                    p.CalculateStatBonus(true);
                } else if (!heroOrBear) {
                    const genericP = p as CDOTA_BaseNPC & { CalculateGenericBonuses?: () => void };
                    if (typeof genericP.CalculateGenericBonuses === "function") {
                        genericP.CalculateGenericBonuses();
                    }
                }
                p.SetHealth(math.max(1, math.min(p.GetMaxHealth(), hpBefore)));
            } else {
                toggleOffAllSabatonsAbilities(p, ab);
            }
            const primaryPass = findPrimarySabatonsPassive(p);
            if (primaryPass !== undefined) primaryPass.setToggle();
            Tw.notifyUnitItemAmbientVfx(p);
        }
        AddCustomTransmitterData(): SabatonsUnholyTx {
            this.txScratch.str = this.appliedStr;
            this.txScratch.nhp = this.nonHeroHp;
            this.txScratch.dmg = this.bonusDmg;
            this.txScratch.arm = this.bonusArmor;
            this.txScratch.sr = this.slowRes;
            this.txScratch.msm = this.msMelee;
            this.txScratch.msr = this.msRanged;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: Partial<SabatonsUnholyTx> | undefined): void {
            if (data !== undefined) {
                const u = unpackNumbers(data);
                this.appliedStr = u.str ?? 0;
                this.nonHeroHp = u.nhp ?? 0;
                this.bonusDmg = u.dmg ?? 0;
                this.bonusArmor = u.arm ?? 0;
                this.slowRes = u.sr ?? 0;
                this.msMelee = u.msm ?? 0;
                this.msRanged = u.msr ?? 0;
            }
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.sabatonsUnholyStates ??= { [ModifierState.NO_UNIT_COLLISION]: true });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.sabatonsUnholyFuncs ??= [
                ModifierFunction.PREATTACK_BONUS_DAMAGE,
                ModifierFunction.STATS_STRENGTH_BONUS,
                ModifierFunction.HEALTH_BONUS,
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.SLOW_RESISTANCE_STACKING,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierPreAttack_BonusDamage(): number {
            return this.bonusDmg;
        }
        GetModifierBonusStats_Strength(): number {
            const p = this.GetParent();
            return Tw.isHeroOrSpiritBear(p) ? this.appliedStr : 0;
        }
        GetModifierHealthBonus(): number {
            return this.nonHeroHp;
        }
        GetModifierPhysicalArmorBonus(): number {
            return this.bonusArmor;
        }
        GetModifierSlowResistance_Stacking(): number {
            return this.slowRes;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            const p = this.GetParent();
            return p !== undefined && !p.IsNull() && p.IsRangedAttacker() ? this.msRanged : this.msMelee;
        }
        OnTooltip(): number {
            return this.appliedStr;
        }
    }
}
registerTimewarpedSabatons();

// ============================================================================
// Group E2: `pak01` Companion Modifiers (`6` items via `OtPakItemHookBase`, < 50 LuaJIT locals)
// ============================================================================

function registerTimewarpedItemsGroupE2(): void {

    // 1.10 `item_desolator` (+50 Attack Damage + -0.5 additional armor corruption per kill up to -32 via `modifier_ot_tw_desolator_corrupt_bonus`)
    @registerModifier(MOD_FILE, "modifier_ot_pak_desolator_hook")
    class modifier_ot_pak_desolator_hook extends Tw.OtPakItemHookBase {
        private baseShred = 0;
        private perKill = 0;
        private maxShred = 0;
        private corruptDur = 0;

        protected getPakItemName(): string {
            return "item_desolator";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.baseShred = math.abs(Tw.ivAllowZero(item, "corruption_armor"));
            this.perKill = Tw.ivAllowZero(item, "kill_armor_shred_per_stack");
            this.maxShred = Tw.ivAllowZero(item, "kill_armor_shred_max");
            this.corruptDur = Tw.ivAllowZero(item, "corruption_duration");
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onDesoAttackLanded, true);
            if (!parent.IsIllusion()) {
                hub.subscribeAnyDeath(parent, this, this.onDesoAnyDeath);
            }
        }
        OnDestroy(): void {
            const p = this.GetParent();
            super.OnDestroy();
            if (Tw.IS_SRV && p !== undefined && !p.IsNull()) {
                Tw.syncUnitKillStackModifiers(p);
            }
        }
        private onDesoAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                p.IsMuted() ||
                p.PassivesDisabled() ||
                params.attacker !== p ||
                tgt === undefined ||
                tgt.IsNull() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            const owner = Tw.resolveItemPotencyOwner(p) ?? p;
            const dIdx = Tw.uEntIdx(tgt);
            const oIdx = Tw.uEntIdx(owner);
            if (dIdx >= 0 && oIdx >= 0) {
                M.desolatedUntil[dIdx] = GameRules.GetGameTime() + math.max(0.5, this.corruptDur + 0.5);
                M.desolatedBy[dIdx] = oIdx;
                M.desolatedTarget[dIdx] = tgt;
                M.desolatedByHandle[dIdx] = owner;
            }
            if (!tgt.IsAlive() || Tw.isWeakIllusion(p)) return;
            const stackMod = owner.FindModifierByName("modifier_ot_tw_desolator_kill_stacks");
            const stacks = stackMod !== undefined && !stackMod.IsNull() ? math.max(0, stackMod.GetStackCount()) : 0;
            const killShred = stacks > 0 ? math.min(this.maxShred, stacks * this.perKill) : 0;
            const scaledShred = math.abs(Tw.scaledItemValue(owner, "item_desolator", "corruption_armor"));
            const totalShred = scaledShred + killShred;
            const nativeShred = this.baseShred;
            const existing = tgt.FindModifierByName("modifier_ot_tw_desolator_corrupt_bonus");
            if (!p.IsIllusion() && totalShred <= nativeShred) {
                if (existing !== undefined && !existing.IsNull() && existing.GetCaster() === owner) {
                    existing.Destroy();
                }
                return;
            }
            if (totalShred <= 0) return;
            const prevShred = existing !== undefined && !existing.IsNull() ? (existing as UnitAmountModifier).amount : 0;
            const sameOwnLive =
                existing !== undefined && !existing.IsNull() && existing.GetCaster() === owner && !p.IsIllusion();
            const nextShred = sameOwnLive ? totalShred : math.max(prevShred, totalShred);
            const effDur = Tw.scaleEnemyDebuffDur(owner, tgt, this.corruptDur);
            const debuff = tgt.AddNewModifier(owner, item, "modifier_ot_tw_desolator_corrupt_bonus", {
                duration: effDur,
            });
            if (debuff !== undefined && !debuff.IsNull()) {
                (debuff as UnitAmountModifier).setAmount(nextShred);
            }
        }
        private onDesoAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || (globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || p.IsIllusion()) return;
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            if (
                deadUnit === undefined ||
                deadUnit.IsNull() ||
                deadUnit === p ||
                deadUnit.IsIllusion() ||
                deadUnit.IsBuilding() ||
                deadUnit.IsOther() ||
                deadUnit.GetTeamNumber() === p.GetTeamNumber() ||
                Tw.hasEntFlag(deadUnit, Tw.TwUnitFlag.OMG_PROXY) ||
                Tw.hasEntFlag2(deadUnit, Tw.TwUnitFlag2.STRONG_ILLUSION)
            ) {
                return;
            }
            const dIdx = Tw.uEntIdx(deadUnit);
            const pIdx = Tw.uEntIdx(p);
            const now = GameRules.GetGameTime();
            const markedTarget = dIdx >= 0 ? M.desolatedTarget[dIdx] : undefined;
            const markedOwner = dIdx >= 0 ? M.desolatedByHandle[dIdx] : undefined;
            const markedByCarrier =
                dIdx >= 0 &&
                pIdx >= 0 &&
                M.desolatedBy[dIdx] === pIdx &&
                markedTarget === deadUnit &&
                markedOwner === p &&
                (M.desolatedUntil[dIdx] ?? 0) >= now;
            if (markedByCarrier) {
                M.desolatedUntil[dIdx] = undefined;
                M.desolatedBy[dIdx] = undefined;
                M.desolatedTarget[dIdx] = undefined;
                M.desolatedByHandle[dIdx] = undefined;
            }
            const killedByCarrier = Tw.isKillCreditedToCarrier(p, deadUnit, killer);
            const hasDesoDebuff =
                deadUnit.HasModifier("modifier_desolator_buff") ||
                deadUnit.HasModifier("modifier_ot_tw_desolator_corrupt_bonus");
            if (!markedByCarrier && !(killedByCarrier && (hasDesoDebuff || !p.PassivesDisabled()))) {
                return;
            }
            Tw.awardKillStackModifier(p, item, "modifier_ot_tw_desolator_kill_stacks", this.perKill, this.maxShred);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_desolator_kill_stacks")
    class modifier_ot_tw_desolator_kill_stacks extends Tw.OtKillStackCounterBase {
        protected getPerStackKey(): string {
            return "kill_armor_shred_per_stack";
        }
        protected getCapKey(): string {
            return "kill_armor_shred_max";
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_desolator", "desolator");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.desoKillFuncs ??= [ModifierFunction.TOOLTIP]);
        }
        OnTooltip(): number {
            const shred = this.computeKillStackBonus();
            return shred > 0 ? -shred : 0;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_desolator_corrupt_bonus")
    class modifier_ot_tw_desolator_corrupt_bonus extends UnitAmountModifier {
        private nativeShred = 0;
        private baseSynced = false;

        private cacheBase(): void {
            this.nativeShred = math.abs(requireItemBaseValue("item_desolator", "corruption_armor"));
            this.baseSynced = true;
        }
        OnCreated(): void {
            this.baseSynced = false;
            this.cacheBase();
        }
        OnRefresh(): void {
            this.baseSynced = false;
            this.cacheBase();
        }
        private effectiveShred(): number {
            if (!this.baseSynced) this.cacheBase();
            const p = this.GetParent();
            const hasNat = p !== undefined && !p.IsNull() && p.HasModifier("modifier_desolator_buff");
            return math.max(0, this.amount - (hasNat ? this.nativeShred : 0));
        }
        IsHidden(): boolean {
            return this.effectiveShred() <= 0;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_desolator", "desolator");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.desoCorruptBonusFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS]);
        }
        GetModifierPhysicalArmorBonus(): number {
            return -this.effectiveShred();
        }
    }

    // 1.15 `item_yasha_and_kaya` (+0.3% Max MP per kill, capped at +60%)
    @registerModifier(MOD_FILE, "modifier_ot_pak_ynk_hook")
    class modifier_ot_pak_ynk_hook extends Tw.OtPakItemHookBase {
        private perKill = 0;
        private capPct = 0;

        protected getPakItemName(): string {
            return "item_yasha_and_kaya";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.perKill = Tw.ivAllowZero(item, "kill_max_mp_pct");
            this.capPct = Tw.ivAllowZero(item, "kill_max_mp_cap_pct");
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!parent.IsIllusion()) {
                hub.subscribeAnyDeath(parent, this, this.onYnkAnyDeath);
            }
        }
        OnDestroy(): void {
            const p = this.GetParent();
            super.OnDestroy();
            if (Tw.IS_SRV && p !== undefined && !p.IsNull()) {
                Tw.syncUnitKillStackModifiers(p);
            }
        }
        private onYnkAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || Tw.isWeakIllusion(p)) return;
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            if (!Tw.isKillCreditedToCarrier(p, deadUnit, killer)) {
                return;
            }
            Tw.awardKillStackModifier(p, item, "modifier_ot_tw_ynk_kill_stacks", this.perKill, this.capPct);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_ynk_kill_stacks")
    class modifier_ot_tw_ynk_kill_stacks extends Tw.OtKillStackCastCounter {
        protected getPerStackKey(): string {
            return "kill_max_mp_pct";
        }
        protected getCapKey(): string {
            return "kill_max_mp_cap_pct";
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_yasha_and_kaya", "yasha_and_kaya");
        }
        protected onChargedCast(p: CDOTA_BaseNPC, _cast: CDOTABaseAbility, pct: number): void {
            const missing = math.max(0, p.GetMaxMana() - p.GetMana());
            if (missing > 0) p.GiveMana(missing * pct * 0.01);
        }
    }

    // 1.1 `item_bfury` (Forward pure wave followed by physical hits)
    @registerModifier(MOD_FILE, "modifier_ot_pak_bfury_dark_energy")
    class modifier_ot_pak_bfury_dark_energy extends Tw.OtPakItemHookBase {
        private procCd = 0;
        private asDur = 0;
        private slashLen = 0;
        private slashWidth = 0;
        private baseDmg = 0;
        private allStatMult = 0;

        protected getPakItemName(): string {
            return "item_bfury";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.procCd = Tw.ivAllowZero(item, "dark_energy_cd");
            this.asDur = Tw.ivAllowZero(item, "dark_energy_as_duration");
            this.slashLen = Tw.ivAllowZero(item, "dark_energy_length");
            this.slashWidth = Tw.ivAllowZero(item, "dark_energy_width");
            this.baseDmg = Tw.ivAllowZero(item, "dark_energy_base_dmg");
            this.allStatMult = Tw.ivAllowZero(item, "dark_energy_all_stat_pct") * 0.01;
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onBfuryAttackLanded, true);
        }
        public resetRefreshablePassiveIcd(): void {
            if (!Tw.IS_SRV) return;
            const item = this.resolveActivePakItem(this.GetParent());
            if (item !== undefined && !item.IsNull()) {
                item.EndCooldown();
            }
        }
        private onBfuryAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                params.attacker !== p ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK) ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.IsInvulnerable() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                !Tw.isCarrierActiveForHubProc(p, tgt)
            ) {
                return;
            }
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            if (!item.IsCooldownReady()) {
                return;
            }
            const cdrRaw = typeof p.GetCooldownReduction === "function" ? p.GetCooldownReduction() : 1.0;
            const cdr = typeof cdrRaw === "number" ? math.max(0, cdrRaw) : 1;
            if (this.procCd > 0 && cdr > 0) item.StartCooldown(this.procCd * cdr);

            const pPos = p.GetAbsOrigin();
            const tPos = tgt.GetAbsOrigin();
            let fx = tPos.x - pPos.x;
            let fy = tPos.y - pPos.y;
            const flen = math.sqrt(fx * fx + fy * fy);
            if (flen > 1) {
                fx /= flen;
                fy /= flen;
            } else {
                const fwd = p.GetForwardVector();
                fx = fwd.x;
                fy = fwd.y;
            }
            const slashA = Vector(pPos.x, pPos.y, pPos.z + 48);
            const slashB = Vector(pPos.x + fx * this.slashLen, pPos.y + fy * this.slashLen, pPos.z + 48);

            const riftFx = ParticleManager.CreateParticle(
                "particles/econ/items/void_spirit/void_spirit_immortal_2021/void_spirit_immortal_2021_astral_step.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(riftFx, 0, slashA);
            ParticleManager.SetParticleControl(riftFx, 1, slashB);
            ParticleManager.ReleaseParticleIndex(riftFx);
            Tw.emitItemSound("Hero_VoidSpirit.AstralStep.Target", tgt);

            const allStats = Tw.resolveCarrierAllAttrDamageBasis(p);
            const pureDmg = this.baseDmg + allStats * this.allStatMult;
            if (pureDmg > 0) {
                const victims = FindUnitsInLine(
                    p.GetTeamNumber(),
                    slashA,
                    slashB,
                    undefined,
                    this.slashWidth,
                    UnitTargetTeam.ENEMY,
                    UnitTargetType.HERO + UnitTargetType.BASIC,
                    UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
                );
                for (let j = 0; j < victims.length; j++) {
                    const v = victims[j];
                    if (v !== undefined && !v.IsNull() && v.IsAlive() && !v.IsBuilding() && !v.IsOther()) {
                        Tw.playOneShotFollowFx(
                            "particles/econ/items/void_spirit/void_spirit_immortal_2021/void_spirit_immortal_2021_astral_step_dmg.vpcf",
                            v,
                            0.08,
                            Tw.TwVfxSlot.DARK_ENERGY,
                        );
                        Tw.dealSpellAmpItemDamage(p, v, item, pureDmg, DamageTypes.PURE);
                    }
                }
            }
            if (this.asDur > 0) {
                p.AddNewModifier(p, item, "modifier_ot_bfury_frenzy", { duration: this.asDur });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_bfury_frenzy")
    class modifier_ot_bfury_frenzy extends Tw.OtItemHitWindow {
        protected strikeKey(): string { return "dark_energy_hit_damage"; }
        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_bfury", "bfury");
        }
    }

    // Harpoon's pull resets its guaranteed multi-echo sequence.
    @registerModifier(MOD_FILE, "modifier_ot_pak_harpoon_truestrike")
    class modifier_ot_pak_harpoon_truestrike extends Tw.OtPakItemHookBase {
        private echoCd = 0;
        private slowDur = 0;
        private manaFloorPct = 0;
        private manaCostPct = 0;
        private chainInterval = 0;
        private strikeLimit = 0;
        private retargetRadius = 0;
        private echoReadyAt = 0;
        private inHarpoonEcho = false;
        private echoLanded = false;
        private pendingStrikes = 0;
        private strikeCounter = 0;
        private chainTarget?: CDOTA_BaseNPC;
        private chainAnchorPos?: Vector;

        protected getPakItemName(): string {
            return "item_harpoon";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.echoCd = Tw.ivAllowZero(item, "echo_cooldown");
            this.slowDur = Tw.ivAllowZero(item, "slow_duration");
            this.manaFloorPct = Tw.ivAllowZero(item, "echo_mana_floor_pct");
            this.manaCostPct = Tw.ivAllowZero(item, "echo_mana_cost_pct");
            this.chainInterval = Tw.ivAllowZero(item, "echo_chain_interval");
            this.strikeLimit = math.max(0, math.floor(Tw.ivAllowZero(item, "echo_max_strikes")));
            this.retargetRadius = Tw.ivAllowZero(item, "echo_retarget_radius");
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onHarpoonAttackLanded, true);
        }
        private suppressNativeEchoSabre(p: CDOTA_BaseNPC | undefined, item?: CDOTA_Item): void {
            if (!Tw.IS_SRV || p === undefined || p.IsNull()) return;
            if (!p.HasModifier("modifier_item_harpoon_internal_cd")) {
                const srcItem =
                    item !== undefined && !item.IsNull()
                        ? item
                        : this.cachedItem !== undefined && !this.cachedItem.IsNull()
                          ? this.cachedItem
                          : (this.GetAbility() as CDOTA_Item | undefined);
                // The native echo stays suppressed while the configured multi-echo mechanic runs.
                const nativeCd = requireItemBaseValue("item_harpoon", "passive_cooldown");
                if (nativeCd > 0) {
                    p.AddNewModifier(p, srcItem, "modifier_item_harpoon_internal_cd", { duration: nativeCd });
                }
            }
        }
        public setSyncedPakItem(item: CDOTA_Item | undefined): void {
            super.setSyncedPakItem(item);
            this.suppressNativeEchoSabre(this.GetParent(), item);
        }
        public resetRefreshablePassiveIcd(): void {
            this.echoReadyAt = 0;
            this.stopEchoChain();
            this.suppressNativeEchoSabre(this.GetParent());
        }
        OnCreated(params: object): void {
            this.echoReadyAt = 0;
            this.inHarpoonEcho = false;
            this.echoLanded = false;
            this.pendingStrikes = 0;
            this.strikeCounter = 0;
            this.chainTarget = undefined;
            this.chainAnchorPos = undefined;
            super.OnCreated(params);
            this.suppressNativeEchoSabre(this.GetParent());
        }
        OnRefresh(params: object): void {
            super.OnRefresh(params);
            this.suppressNativeEchoSabre(this.GetParent());
        }
        OnDestroy(): void {
            this.stopEchoChain();
            super.OnDestroy();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.harpoonFuncs ??= [ModifierFunction.ON_ABILITY_FULLY_CAST]);
        }
        OnAbilityFullyCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            if (
                p !== undefined &&
                !p.IsNull() &&
                event.unit === p &&
                event.ability !== undefined &&
                !event.ability.IsNull() &&
                event.ability.GetAbilityName() === "item_harpoon"
            ) {
                this.echoReadyAt = 0;
                this.stopEchoChain();
                this.suppressNativeEchoSabre(p, event.ability as CDOTA_Item);
            }
        }
        private spawnPhantomBackstabStrike(
            p: CDOTA_BaseNPC,
            item: CDOTA_Item,
            tgt: CDOTA_BaseNPC,
            strikeIdx: number,
        ): void {
            (
                globalThis as unknown as {
                    __otSpawnAttackEchoPhantom?: (
                        o: CDOTA_BaseNPC,
                        t: CDOTA_BaseNPC,
                        idx: number,
                        dur?: number,
                    ) => void;
                }
            ).__otSpawnAttackEchoPhantom?.(p, tgt, strikeIdx, 0.55);

            const tgtPos = tgt.GetAbsOrigin();
            const impactFx = ParticleManager.CreateParticle(
                "particles/items_fx/harpoon_projectile_impact.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                tgt,
            );
            ParticleManager.SetParticleControl(impactFx, 0, tgtPos);
            ParticleManager.ReleaseParticleIndex(impactFx);

            const dmgFx = ParticleManager.CreateParticle(
                "particles/econ/items/ursa/ursa_swift_claw/ursa_swift_fury_sweep_dim.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                tgt,
            );
            ParticleManager.SetParticleControl(dmgFx, 0, tgtPos);
            ParticleManager.ReleaseParticleIndex(dmgFx);

            Tw.emitItemSound("Hero_PhantomAssassin.Strike.End", tgt);
            if (!tgt.IsDebuffImmune() && this.slowDur > 0) {
                tgt.AddNewModifier(p, item, "modifier_ot_harpoon_echo_slow", {
                    duration: Tw.scaleEnemyDebuffDur(p, tgt, this.slowDur),
                });
            }
            this.inHarpoonEcho = true;
            try {
                p.PerformAttack(tgt, true, true, true, false, false, false, true);
            } finally {
                this.inHarpoonEcho = false;
            }
        }
        private stopEchoChain(): void {
            this.pendingStrikes = 0;
            this.strikeCounter = 0;
            this.chainTarget = undefined;
            this.chainAnchorPos = undefined;
            if (Tw.IS_SRV && !this.IsNull()) {
                this.StartIntervalThink(-1);
            }
        }
        private onHarpoonAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            if (this.inHarpoonEcho) {
                if (params.attacker === this.GetParent()) {
                    this.echoLanded = true;
                }
                return;
            }
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                params.attacker !== p ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK) ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.IsAttackImmune() ||
                tgt.IsInvulnerable() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                !Tw.isCarrierActiveForHubProc(p, tgt)
            ) {
                return;
            }
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            this.suppressNativeEchoSabre(p, item);
            const now = GameRules.GetGameTime();
            if (this.strikeLimit <= 0 || now < this.echoReadyAt || this.pendingStrikes > 0) {
                return;
            }
            const cdrRaw = typeof p.GetCooldownReduction === "function" ? p.GetCooldownReduction() : 1.0;
            const cdr = typeof cdrRaw === "number" ? math.max(0, cdrRaw) : 1;
            this.echoReadyAt = now + math.max(0, this.echoCd * cdr);

            this.echoLanded = false;
            this.strikeCounter = 0;
            const preAnchor = tgt.GetAbsOrigin();
            this.spawnPhantomBackstabStrike(p, item, tgt, 0);
            if (this.IsNull() || p.IsNull() || !p.IsAlive()) {
                return;
            }
            const firstHitOk = this.echoLanded;
            const liveItem = this.resolveActivePakItem(p);
            if (liveItem === undefined) {
                return;
            }

            const maxMana = typeof p.GetMaxMana === "function" ? p.GetMaxMana() : 0;
            const curMana = typeof p.GetMana === "function" ? p.GetMana() : 0;
            const floorFrac = this.manaFloorPct * 0.01;
            const costFrac = math.max(0, this.manaCostPct * 0.01);
            if (
                firstHitOk &&
                this.pendingStrikes <= 0 &&
                maxMana > 0 &&
                this.strikeLimit > 1 &&
                curMana > floorFrac * maxMana
            ) {
                const remaining = this.strikeLimit - 1;
                const extraStrikes = costFrac === 0 ? remaining : math.min(
                    remaining,
                    math.max(1, math.ceil((curMana - floorFrac * maxMana) / (costFrac * maxMana))),
                );
                const spendAmt = math.min(curMana, extraStrikes * costFrac * maxMana);
                if (spendAmt > 0) {
                    if (typeof p.Script_ReduceMana === "function") {
                        p.Script_ReduceMana(spendAmt, liveItem);
                    } else {
                        p.SetMana(math.max(0, curMana - spendAmt));
                    }
                }
                this.pendingStrikes = extraStrikes;
                this.chainTarget = !tgt.IsNull() && tgt.IsAlive() ? tgt : undefined;
                this.chainAnchorPos = !tgt.IsNull() ? tgt.GetAbsOrigin() : preAnchor;
                this.StartIntervalThink(math.max(FrameTime(), this.chainInterval));
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV || this.pendingStrikes <= 0) {
                this.stopEchoChain();
                return;
            }
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.IsOutOfGame() ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
            ) {
                this.stopEchoChain();
                return;
            }
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                this.stopEchoChain();
                return;
            }
            let tgt = this.chainTarget;
            if (
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsInvulnerable() ||
                tgt.IsAttackImmune()
            ) {
                if (this.retargetRadius <= 0) {
                    this.stopEchoChain();
                    return;
                }
                const anchor = this.chainAnchorPos ?? p.GetAbsOrigin();
                const near = Tw.queryEnemiesSpatialOrFind(p.GetTeamNumber(), anchor, this.retargetRadius, M.harpoonScratch);
                let best: CDOTA_BaseNPC | undefined;
                let bestDist2 = 1e18;
                for (let i = 0; i < near.length; i++) {
                    const e = near[i];
                    if (
                        e === undefined ||
                        e.IsNull() ||
                        !e.IsAlive() ||
                        e.IsBuilding() ||
                        e.IsOther() ||
                        e.IsInvulnerable() ||
                        e.IsAttackImmune()
                    ) {
                        continue;
                    }
                    const ePos = e.GetAbsOrigin();
                    const dx = ePos.x - anchor.x;
                    const dy = ePos.y - anchor.y;
                    const d2 = dx * dx + dy * dy;
                    if (d2 < bestDist2) {
                        bestDist2 = d2;
                        best = e;
                    }
                }
                tgt = best;
            }
            if (tgt === undefined || !Tw.isCarrierActiveForHubProc(p, tgt)) {
                this.stopEchoChain();
                return;
            }
            this.chainTarget = tgt;
            this.chainAnchorPos = tgt.GetAbsOrigin();
            this.pendingStrikes -= 1;
            this.strikeCounter += 1;
            this.spawnPhantomBackstabStrike(p, item, tgt, this.strikeCounter);
            if (this.IsNull()) return;
            if (this.pendingStrikes <= 0 || p.IsNull() || !p.IsAlive()) {
                this.stopEchoChain();
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_harpoon_echo_slow")
    class modifier_ot_harpoon_echo_slow extends BaseModifier {
        private slowPct = 0;

        OnCreated(): void {
            this.OnRefresh();
        }
        OnRefresh(): void {
            this.slowPct = -math.abs(Tw.ivAllowZero(this.GetAbility(), "movement_slow"));
        }
        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_harpoon", "harpoon");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.harpoonSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.slowPct;
        }
    }

    // 1.8 `item_hydras_breath` (+20% SoA Spell Lifesteal + 30% PRD 100%-Dmg Extra Attack vs Additional Enemy)
    @registerModifier(MOD_FILE, "modifier_ot_pak_hydras_spell_lifesteal")
    class modifier_ot_pak_hydras_spell_lifesteal extends Tw.OtPakItemHookBase {
        private spellLsPct = 0;
        private extraChance = 0;
        private appliedLsEnt?: CDOTA_BaseNPC;
        private inHydraExtra = false;
        private extraPct = 0;
        private minRange = 0;
        private bonusRange = 0;

        DeclareFunctions(): ModifierFunction[] {
            return (M.hydraExtraFuncs ??= [ModifierFunction.DAMAGEOUTGOING_PERCENTAGE]);
        }
        GetModifierDamageOutgoing_Percentage(): number {
            // PerformAttack is synchronous (no real projectile). Its normal
            // attack damage uses this coefficient and bypasses the spell path.
            return this.inHydraExtra ? this.extraPct - 100 : 0;
        }

        protected getPakItemName(): string {
            return "item_hydras_breath";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.spellLsPct = Tw.ivAllowZero(item, "spell_lifesteal_pct");
            this.extraChance = Tw.ivAllowZero(item, "extra_attack_chance");
            this.extraPct = Tw.ivAllowZero(item, "extra_attack_dmg_pct");
            this.bonusRange = Tw.ivAllowZero(item, "secondary_target_range_bonus");
            this.minRange = Tw.ivAllowZero(item, "extra_min_range");
        }
        private syncHydrasLifesteal(active: boolean): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ok = active && p !== undefined && !p.IsNull() && !Tw.isWeakIllusion(p);
            const want = ok ? math.max(0, this.spellLsPct) : 0;
            const target = p !== undefined && !p.IsNull() ? p : this.appliedLsEnt;
            Tw.setUnitLifesteal(target, this, 0, want);
            if (ok && p !== undefined && !p.IsNull()) {
                this.appliedLsEnt = p;
            }
        }
        public setSyncedPakItem(item: CDOTA_Item | undefined): void {
            super.setSyncedPakItem(item);
            this.syncHydrasLifesteal(item !== undefined);
        }
        OnCreated(params: object): void {
            this.inHydraExtra = false;
            super.OnCreated(params);
            this.syncHydrasLifesteal(this.resolveActivePakItem(this.GetParent()) !== undefined);
        }
        OnRefresh(params: object): void {
            super.OnRefresh(params);
            this.syncHydrasLifesteal(this.resolveActivePakItem(this.GetParent()) !== undefined);
        }
        OnDestroy(): void {
            this.syncHydrasLifesteal(false);
            this.appliedLsEnt = undefined;
            super.OnDestroy();
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onHydrasAttackLanded, true);
        }
        private onHydrasAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || this.inHydraExtra || this.extraChance <= 0) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                params.attacker !== p ||
                tgt === undefined ||
                tgt.IsNull() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            if (!Tw.rollPrdPct(this.extraChance, PseudoRandom.CUSTOM_GAME_5, p)) {
                return;
            }
            const searchRad = math.max(
                this.minRange,
                (typeof p.Script_GetAttackRange === "function" ? p.Script_GetAttackRange() : 0) + this.bonusRange,
            );
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                p.GetAbsOrigin(),
                searchRad,
                M.hydrasScratch,
            );
            let extraTarget: CDOTA_BaseNPC | undefined;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (
                    e !== undefined &&
                    e !== tgt &&
                    !e.IsNull() &&
                    e.IsAlive() &&
                    !e.IsBuilding() &&
                    !e.IsOther() &&
                    !e.IsInvulnerable() &&
                    !e.IsAttackImmune()
                ) {
                    extraTarget = e;
                    break;
                }
            }
            if (extraTarget === undefined) {
                return;
            }
            ProjectileManager.CreateTrackingProjectile({
                EffectName: "particles/econ/items/medusa/medusa_ti10_immortal_tail/medusa_ti10_projectile.vpcf",
                Source: p,
                Target: extraTarget,
                iMoveSpeed: math.max(900, typeof p.GetProjectileSpeed === "function" ? p.GetProjectileSpeed() : 1200),
                bDodgeable: false,
                bProvidesVision: false,
                iSourceAttachment: ProjectileAttachment.ATTACK_1,
            });
            this.inHydraExtra = true;
            try {
                p.PerformAttack(extraTarget, true, true, true, false, false, false, false);
            } finally {
                this.inHydraExtra = false;
            }
        }
    }
}
registerTimewarpedItemsGroupE2();

// ============================================================================
// Group E3: extra potency for native attack procs whose damage carries no item inflictor.
// ============================================================================

function registerTimewarpedItemsGroupE3(): void {
    // Witchbane: native attacks deal a portion of maximum mana, strong illusions skip the native proc.
    @registerModifier(MOD_FILE, "modifier_ot_pak_heavy_blade_hook")
    class modifier_ot_pak_heavy_blade_hook extends Tw.OtPakItemHookBase {
        private maxManaPct = 0;

        protected getPakItemName(): string {
            return "item_heavy_blade";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.maxManaPct = Tw.ivBaseNoOverride(item, "damage", 0);
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onHeavyBladeAttackLanded, true);
        }
        private onHeavyBladeAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || this.maxManaPct <= 0) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.PassivesDisabled() ||
                params.attacker !== p ||
                Tw.isWeakIllusion(p) ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.IsMagicImmune() ||
                tgt.GetTeamNumber() === p.GetTeamNumber() ||
                tgt.GetMaxMana() <= 0 ||
                !Tw.isCarrierActiveForHubProc(p, tgt)
            ) {
                return;
            }
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            const totalPct = Tw.scaledItemValue(p, this.getPakItemName(), "damage", this.maxManaPct);
            const bonusDmg = tgt.GetMaxMana() * (totalPct - (p.IsIllusion() ? 0 : this.maxManaPct)) * 0.01;
            if (bonusDmg > 0) {
                Tw.dealEchoItemDamage(
                    p,
                    tgt,
                    item,
                    bonusDmg,
                    DamageTypes.MAGICAL,
                    DamageFlag.NO_SPELL_LIFESTEAL,
                );
            }
        }
    }
}
registerTimewarpedItemsGroupE3();

// ============================================================================
// Server bridge for dropped rapiers
// ============================================================================

if (Tw.IS_SRV) {
    Tw.registerPakItemHookSpecs(M.pakHookSpecs);
    Tw.registerRoundBoundaryHook("ot_tw_magic_bottle", (isStarting: boolean) => {
        const mods = M.magicBottleMods;
        if (mods === undefined) return;
        let dead: (CDOTA_Buff & { onRoundBoundary(isStarting: boolean): void })[] | undefined;
        for (const mod of mods) {
            if (mod.IsNull()) {
                if (dead === undefined) dead = [];
                dead.push(mod);
            } else {
                mod.onRoundBoundary(isStarting);
            }
        }
        if (dead !== undefined) {
            for (let i = 0; i < dead.length; i++) mods.delete(dead[i]);
        }
    });
    Tw.registerRoundBoundaryHook("ot_tw_sabatons", (isStarting: boolean) => {
        const mods = M.sabatonsMods;
        if (mods === undefined) return;
        let dead: (CDOTA_Buff & { onRoundBoundary(isStarting: boolean): void })[] | undefined;
        for (const mod of mods) {
            if (mod.IsNull()) {
                if (dead === undefined) dead = [];
                dead.push(mod);
            } else {
                mod.onRoundBoundary(isStarting);
            }
        }
        if (dead !== undefined) {
            for (let i = 0; i < dead.length; i++) mods.delete(dead[i]);
        }
    });

    const gBridge = globalThis as unknown as {
        __otSweepDroppedCombatRapiers?: () => CDOTA_Item[];
    };

    gBridge.__otSweepDroppedCombatRapiers = (): CDOTA_Item[] => {
        const recovered: CDOTA_Item[] = [];
        const list = M.droppedRapiers;
        if (list.length === 0) return recovered;
        for (let i = 0; i < list.length; i++) {
            const rec = list[i];
            const phys = EntIndexToHScript(rec.physEntIdx as EntityIndex) as CDOTA_Item_Physical | undefined;
            const item = EntIndexToHScript(rec.itemEntIdx as EntityIndex) as CDOTA_Item | undefined;
            if (phys !== undefined && !phys.IsNull()) {
                const contained = phys.GetContainedItem();
                if (contained !== undefined && !contained.IsNull()) {
                    contained.SetDroppable(false);
                    recovered.push(contained);
                } else {
                    Tw.setEntFlag(phys, Tw.TwUnitFlag.BANISHED, false);
                    Tw.safeRemoveEntity(phys);
                }
            } else if (item !== undefined && !item.IsNull()) {
                item.SetDroppable(false);
                recovered.push(item);
            }
        }
        list.length = 0;
        return recovered;
    };
}
