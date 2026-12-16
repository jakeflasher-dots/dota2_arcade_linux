import { healFromEffect } from "../shared/health_credit";
import { showAmount } from "../core/overhead_amount";
import { packNumbers, unpackNumbers } from "../shared/number_wire";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports) Custom `item_lua` Timewarped Shop Items (`#25..#29`):
 *  - `item_ot_tw_eternal_shroud` (Base magic resistance, mana return and threshold healing)
 *  - `item_ot_tw_butterfly` (Evasion, reduced attack time and stacking Blade Form Agility)
 *  - `item_ot_tw_monkey_king_bar` (`100%` True Strike `CANNOT_MISS` + `65%` Pierce Magical Bonus Damage & Refreshing Multiplicative `-10%` Positive-MR Shred, Max 10)
 *  - `item_ot_tw_aeon_disk` (`__otCheckItemDamageThresholdSaves` + `O(1)` `comboReady` `MIN_HEALTH` Guard + `70%` HP Strong Dispel & Combo Breaker)
 *  - `item_ot_tw_spirit_vessel` (`0`-Charge `0`-Mana Spirit Release + `25%` All-Attr On-Hit Magic Bonus + Necrophos Immortal VFX)
 */

import { setPfxControlEntHitloc } from "../modifiers/particle_bindings";
import { setUnitBatAdjust } from "../modifiers/ot_core_stat_modifiers";
import { BaseItem, BaseModifier, registerAbility, registerModifier } from "../lib/dota_ts_adapter";
import * as Tw from "./ot_timewarped_common";

const MOD_FILE = "items/ot_timewarped_items_c.lua";

/** Single consolidated module state (`1` LuaJIT upvalue across all 5 items & 10 modifiers in Part C). */
const M = {
    mkbFxNextAt: {} as Record<number, number | undefined>,
    shroudMods: Tw.IS_SRV
        ? ((globalThis as unknown as { __otShroudMods?: Set<modifier_ot_tw_eternal_shroud_passive> }).__otShroudMods ??=
              new Set<modifier_ot_tw_eternal_shroud_passive>())
        : undefined,
    shroudPassFuncs: undefined as ModifierFunction[] | undefined,
    butterflyPassFuncs: undefined as ModifierFunction[] | undefined,
    butterflyBladeFormFuncs: undefined as ModifierFunction[] | undefined,
    mkbPassFuncs: undefined as ModifierFunction[] | undefined,
    mkbPassStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    mkbShredFuncs: undefined as ModifierFunction[] | undefined,
    aeonBuffFuncs: undefined as ModifierFunction[] | undefined,
    vesselDmgFuncs: undefined as ModifierFunction[] | undefined,
    callMagicArmor(this: void, u: { Script_GetMagicalArmorValue?: (inflictor?: CDOTABaseAbility) => number }): number {
        return u.Script_GetMagicalArmorValue!(undefined);
    },
};

if (Tw.IS_SRV) {
    Tw.registerRoundBoundaryHook("ot_tw_eternal_shroud", (isStarting: boolean) => {
        const mods = M.shroudMods;
        if (mods === undefined) return;
        let dead: modifier_ot_tw_eternal_shroud_passive[] | undefined;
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
}

// ============================================================================
// 25. `item_ot_tw_eternal_shroud` (Base magic resistance, mana return and threshold healing)
// ============================================================================

@registerAbility("item_ot_tw_eternal_shroud")
export class item_ot_tw_eternal_shroud extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_eternal_shroud_passive";
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_eternal_shroud_passive")
export class modifier_ot_tw_eternal_shroud_passive extends Tw.OtItemPassiveBase {
    private baseMr = 0;
    private stackHealPct = 0;
    private maxStacks = 0;
    private stackThreshold = 0;
    private stackDuration = 0;
    private manaRestorePct = 0;
    private dispelInterval = 0;
    private nextDispelAt = 0;
    private damageAccum = 0;
    private stackExpiresAt = 0;
    private scheduledWakeAt = 0;

    IsHidden(): boolean {
        return this.GetStackCount() <= 0;
    }
    IsDebuff(): boolean {
        return false;
    }
    GetTexture(): string {
        return Tw.resolveItemStemTex("item_ot_tw_eternal_shroud", "eternal_shroud");
    }
    protected syncPrimaryStackValue(): void {
        // `StackCount` encodes `0..maxStacks` visible Shroud stacks.
    }
    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.baseMr = Tw.ivAllowZero(ab, "base_magic_resist");
        this.stackHealPct = Tw.ivAllowZero(ab, "stack_magic_resist");
        this.maxStacks = math.max(0, math.floor(Tw.ivAllowZero(ab, "max_stacks")));
        this.stackThreshold = Tw.ivAllowZero(ab, "stack_threshold");
        this.stackDuration = Tw.ivAllowZero(ab, "stack_duration");
        this.manaRestorePct = Tw.ivAllowZero(ab, "mana_restore_pct");
        this.dispelInterval = Tw.ivAllowZero(ab, "dispel_interval");
    }
    protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
        if (!Tw.isWeakIllusion(parent)) {
            hub.subscribeTarget(parent, "ON_TAKEDAMAGE", this, this.onShroudCarrierDamaged, true);
        }
    }
    private scheduleNextThink(now: number, inCombat: boolean, forceRearm = false): void {
        const p = this.GetParent();
        const canDispel =
            inCombat &&
            this.dispelInterval > 0 &&
            this.isPrimaryFast() &&
            p !== undefined &&
            !p.IsNull() &&
            !Tw.isWeakIllusion(p);
        let nextAt = 0;
        if (canDispel) {
            if (this.nextDispelAt <= 0) {
                this.nextDispelAt = now + this.dispelInterval;
            } else {
                this.nextDispelAt = math.min(this.nextDispelAt, now + this.dispelInterval);
            }
            nextAt = this.nextDispelAt;
        } else {
            this.nextDispelAt = 0;
        }
        if (this.GetStackCount() > 0 && this.stackExpiresAt > 0) {
            nextAt = nextAt > 0 ? math.min(nextAt, this.stackExpiresAt) : this.stackExpiresAt;
        }
        if (nextAt <= 0) {
            if (this.scheduledWakeAt !== 0 || forceRearm) {
                this.scheduledWakeAt = 0;
                this.StartIntervalThink(-1);
            }
            return;
        }
        if (forceRearm || this.scheduledWakeAt !== nextAt) {
            this.scheduledWakeAt = nextAt;
            this.StartIntervalThink(math.max(FrameTime(), nextAt - now));
        }
    }
    protected onPrimaryStateChanged(parent: CDOTA_BaseNPC | undefined, _isPrim: boolean): void {
        if (!Tw.IS_SRV) return;
        const hub = Tw.getItemEventHub();
        const inCombat =
            (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
            (parent !== undefined && !parent.IsNull() && hub !== undefined && hub.isUnitInActiveCombat(parent));
        this.scheduleNextThink(GameRules.GetGameTime(), inCombat);
    }
    public onRoundBoundary(isStarting: boolean): void {
        if (!Tw.IS_SRV) return;
        this.nextDispelAt = 0;
        if (!isStarting) {
            this.damageAccum = 0;
            this.stackExpiresAt = 0;
            if (this.GetStackCount() > 0) {
                this.SetStackCount(0);
            }
            this.scheduledWakeAt = 0;
            this.StartIntervalThink(-1);
            return;
        }
        this.scheduleNextThink(GameRules.GetGameTime(), true, true);
    }
    OnCreated(params: object): void {
        this.damageAccum = 0;
        this.stackExpiresAt = 0;
        this.nextDispelAt = 0;
        this.scheduledWakeAt = 0;
        if (Tw.IS_SRV) M.shroudMods?.add(this);
        super.OnCreated(params);
    }
    OnDestroy(): void {
        if (Tw.IS_SRV) {
            M.shroudMods?.delete(this);
            this.scheduledWakeAt = 0;
            this.StartIntervalThink(-1);
        }
        super.OnDestroy();
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const now = GameRules.GetGameTime();
        if (this.GetStackCount() > 0 && now >= this.stackExpiresAt) {
            this.SetStackCount(0);
            this.stackExpiresAt = 0;
        }

        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        const inCombat =
            (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
            (hub !== undefined && p !== undefined && !p.IsNull() && hub.isUnitInActiveCombat(p));
        if (!inCombat) {
            this.nextDispelAt = 0;
            this.scheduleNextThink(now, false, true);
            return;
        }
        if (
            this.dispelInterval > 0 &&
            this.isPrimaryFast() &&
            p !== undefined &&
            !p.IsNull() &&
            !Tw.isWeakIllusion(p)
        ) {
            if (this.nextDispelAt <= 0) {
                this.nextDispelAt = now + this.dispelInterval;
            } else if (now >= this.nextDispelAt) {
                this.nextDispelAt = now + this.dispelInterval;
                if (
                    p.IsAlive() &&
                    !p.IsMuted() &&
                    !p.PassivesDisabled() &&
                    Tw.isEquippedItemActiveUnmuted(p, this.GetAbility()) &&
                    !Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
                ) {
                    p.Purge(false, true, false, false, false);
                }
            }
        } else {
            this.nextDispelAt = 0;
        }

        this.scheduleNextThink(now, true, true);
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.shroudPassFuncs ??= [ModifierFunction.MAGICAL_RESISTANCE_DIRECT_MODIFICATION]);
    }
    GetModifierMagicalResistanceDirectModification(): number {
        return this.baseMr;
    }
    private onShroudCarrierDamaged(event: ModifierInstanceEvent): void {
        if (!Tw.IS_SRV || event === undefined || !this.isPrimaryFast()) return;
        const parent = this.GetParent();
        if (
            parent === undefined ||
            parent.IsNull() ||
            !parent.IsAlive() ||
            Tw.isWeakIllusion(parent) ||
            parent.IsMuted() ||
            parent.PassivesDisabled() ||
            !Tw.isEquippedItemActiveUnmuted(parent, this.GetAbility()) ||
            event.unit !== parent ||
            event.damage_type !== DamageTypes.MAGICAL
        ) {
            return;
        }
        const flags = event.damage_flags ?? 0;
        if ((flags & DamageFlag.HPLOSS) !== 0) {
            return;
        }
        const rawIncoming = event.original_damage ?? event.damage ?? 0;
        if (rawIncoming <= 0) {
            return;
        }
        if (this.manaRestorePct > 0 && parent.GetMaxMana() > 0) {
            const manaGain = rawIncoming * (this.manaRestorePct * 0.01);
            if (manaGain > 0) {
                parent.GiveMana(manaGain);
            }
        }
        if (this.stackThreshold <= 0 || this.stackDuration <= 0 || this.maxStacks <= 0) return;
        this.damageAccum += rawIncoming;
        const gained = math.floor(this.damageAccum / this.stackThreshold);
        this.damageAccum -= gained * this.stackThreshold;
        if (gained > 0) {
            const now = GameRules.GetGameTime();
            const cur = math.max(0, this.GetStackCount());
            const nextCount = math.min(this.maxStacks, cur + gained);
            if (this.stackHealPct > 0) healFromEffect(this, parent, this.stackThreshold * gained * nextCount * this.stackHealPct * 0.01, this.GetAbility());
            this.stackExpiresAt = now + this.stackDuration;
            if (cur !== nextCount) {
                this.SetStackCount(nextCount);
            }
            if (nextCount > 0) {
                const hub = Tw.getItemEventHub();
                const inCombat =
                    (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true ||
                    (hub !== undefined && hub.isUnitInActiveCombat(parent));
                this.scheduleNextThink(now, inCombat);
            }
        }
    }
}

// ============================================================================
// 26. `item_ot_tw_butterfly` (Evasion, reduced attack time and stacking Blade Form Agility)
// ============================================================================

@registerAbility("item_ot_tw_butterfly")
export class item_ot_tw_butterfly extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_butterfly_passive";
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_butterfly_passive")
export class modifier_ot_tw_butterfly_passive extends Tw.OtItemPassiveBase {
    private bonusEvasion = 0;
    private batReduction = 0;
    private bladeFormChance = 0;
    private bladeFormDur = 0;
    private appliedBatEnt?: CDOTA_BaseNPC;

    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.bonusEvasion = Tw.ivAllowZero(ab, "bonus_evasion");
        this.batReduction = Tw.ivAllowZero(ab, "bat_reduction");
        this.bladeFormChance = Tw.ivAllowZero(ab, "blade_form_max_stacks") > 0 ? Tw.ivAllowZero(ab, "blade_form_chance") : 0;
        this.bladeFormDur = Tw.ivAllowZero(ab, "blade_form_duration");
    }
    private syncButterflyBat(parent: CDOTA_BaseNPC | undefined, active: boolean): void {
        if (!Tw.IS_SRV) return;
        const want = active && parent !== undefined && !parent.IsNull() ? this.batReduction : 0;
        const target = parent !== undefined && !parent.IsNull() ? parent : this.appliedBatEnt;
        if (want !== 0 || this.appliedBatEnt !== undefined) {
            setUnitBatAdjust(target, this, want, true);
            this.appliedBatEnt = want !== 0 ? target : undefined;
        }
    }
    protected onPrimaryStateChanged(parent: CDOTA_BaseNPC | undefined, isPrim: boolean): void {
        this.syncButterflyBat(parent, isPrim);
    }
    OnDestroy(): void {
        if (Tw.IS_SRV) {
            const p = this.GetParent();
            const target = p !== undefined && !p.IsNull() ? p : this.appliedBatEnt;
            super.OnDestroy();
            if (target !== undefined) {
                setUnitBatAdjust(target, this, 0, true);
                this.appliedBatEnt = undefined;
            }
        } else {
            super.OnDestroy();
        }
    }
    protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
        if (Tw.isHeroOrSpiritBear(parent) && !Tw.isWeakIllusion(parent)) {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onButterflyAttackLanded, true);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.butterflyPassFuncs ??= [ModifierFunction.EVASION_CONSTANT]);
    }
    GetModifierEvasion_Constant(): number {
        return this.bonusEvasion;
    }
    private onButterflyAttackLanded(event: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || event === undefined || !this.isPrimaryFast() || this.bladeFormChance <= 0 || this.bladeFormDur <= 0) {
            return;
        }
        const parent = this.GetParent();
        const target = event.target;
        if (
            parent === undefined ||
            parent.IsNull() ||
            !parent.IsAlive() ||
            !Tw.isHeroOrSpiritBear(parent) ||
            Tw.isWeakIllusion(parent) ||
            parent.PassivesDisabled() ||
            parent.IsMuted() ||
            !Tw.isEquippedItemActiveUnmuted(parent, this.GetAbility()) ||
            event.attacker !== parent ||
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            target.IsBuilding() ||
            target.IsOther() ||
            target.GetTeamNumber() === parent.GetTeamNumber()
        ) {
            return;
        }
        if (!parent.IsAlive() || !Tw.rollPrdPct(this.bladeFormChance, PseudoRandom.CUSTOM_GAME_4, parent)) return;
        const existing = parent.FindModifierByName("modifier_ot_tw_butterfly_blade_form") as
            | modifier_ot_tw_butterfly_blade_form
            | undefined;
        if (existing !== undefined && !existing.IsNull()) {
            if (existing.GetStackCount() >= existing.getMaxStacks()) {
                if (existing.GetRemainingTime() < this.bladeFormDur) {
                    existing.SetDuration(this.bladeFormDur, true);
                }
                return;
            }
            if (existing.GetRemainingTime() < this.bladeFormDur) {
                existing.SetDuration(this.bladeFormDur, true);
            }
            existing.addBladeFormStack();
            return;
        }
        const mod = parent.AddNewModifier(parent, this.GetAbility(), "modifier_ot_tw_butterfly_blade_form", {
            duration: this.bladeFormDur,
        }) as modifier_ot_tw_butterfly_blade_form | undefined;
        mod?.addBladeFormStack();
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_butterfly_blade_form")
export class modifier_ot_tw_butterfly_blade_form extends BaseModifier {
    private agiPctPerStack = 0;
    private maxStacks = 0;
    private agiBasis = 0;
    private appliedAgi = 0;
    private readonly txScratch: { agi: number; pct: number } = { agi: 0, pct: 0 };

    IsHidden(): boolean {
        return this.GetStackCount() <= 0;
    }
    IsBuff(): boolean {
        return true;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        return Tw.resolveItemStemTex("item_ot_tw_butterfly", "butterfly");
    }
    GetEffectName(): string {
        return "particles/econ/items/windrunner/windranger_arcana/windranger_arcana_windrun_v2.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    public getMaxStacks(): number {
        return this.maxStacks;
    }
    public addBladeFormStack(): void {
        if (!Tw.IS_SRV) return;
        const prev = math.max(0, this.GetStackCount());
        const next = math.min(this.maxStacks, prev + 1);
        if (prev === next) return;
        this.SetStackCount(next);
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return;
        const heroOrBear = Tw.isHeroOrSpiritBear(p);
        const nextAgi = heroOrBear
            ? math.floor(this.agiBasis * (next * this.agiPctPerStack * 0.01) + 0.5)
            : 0;
        const changed = nextAgi !== this.appliedAgi;
        this.appliedAgi = nextAgi;
        let ledgerChanged = false;
        if (heroOrBear) {
            ledgerChanged = Tw.setTempAttrSource(p, "item_butterfly_bf", 0, nextAgi, 0);
        }
        this.SendBuffRefreshToClients();
        if (heroOrBear && (changed || ledgerChanged) && p.IsAlive() && typeof p.CalculateStatBonus === "function") {
            p.CalculateStatBonus(true);
        }
    }
    OnCreated(): void {
        const ab = this.GetAbility();
        this.agiPctPerStack = Tw.ivAllowZero(ab, "blade_form_agi_pct");
        this.maxStacks = math.max(0, math.floor(Tw.ivAllowZero(ab, "blade_form_max_stacks")));
        this.appliedAgi = 0;
        if (Tw.IS_SRV) {
            this.SetHasCustomTransmitterData(true);
            const p = this.GetParent();
            this.agiBasis = Tw.isHeroOrSpiritBear(p) ? Tw.getDeploymentAttrBasis(p, "agi") : 0;
        }
    }
    OnRefresh(): void {
        // Keep frozen deployment agiBasis from stack 0 -> 1; never re-read live Agility.
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const hadAgi = this.appliedAgi !== 0;
        this.appliedAgi = 0;
        this.agiBasis = 0;
        if (p === undefined || p.IsNull()) return;
        const cleared = Tw.clearTempAttrSource(p, "item_butterfly_bf");
        if ((hadAgi || cleared) && Tw.isHeroOrSpiritBear(p) && p.IsAlive() && typeof p.CalculateStatBonus === "function") {
            p.CalculateStatBonus(true);
        }
    }
    AddCustomTransmitterData(): { agi: number; pct: number } {
        this.txScratch.agi = this.appliedAgi;
        this.txScratch.pct = this.agiPctPerStack;
        return packNumbers(this.txScratch);
    }
    HandleCustomTransmitterData(data: { agi?: number; pct?: number } | undefined): void {
        if (data !== undefined) {
            const u = unpackNumbers(data);
            this.appliedAgi = u.agi ?? 0;
            if (typeof u.pct === "number" && u.pct > 0) {
                this.agiPctPerStack = u.pct;
            }
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.butterflyBladeFormFuncs ??= [
            ModifierFunction.STATS_AGILITY_BONUS,
            ModifierFunction.TOOLTIP,
        ]);
    }
    GetModifierBonusStats_Agility(): number {
        return this.appliedAgi;
    }
    OnTooltip(): number {
        return math.max(0, this.GetStackCount()) * this.agiPctPerStack;
    }
}

// ============================================================================
// 27. `item_ot_tw_monkey_king_bar` (`100%` True Strike + `65%` Pierce Magic & Refreshing `15s` Max-10 Multiplicative `-10%` Positive-MR Shred)
// ============================================================================

@registerAbility("item_ot_tw_monkey_king_bar")
export class item_ot_tw_monkey_king_bar extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_mkb_passive";
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_mkb_passive")
export class modifier_ot_tw_mkb_passive extends Tw.OtItemPassiveBase {
    private bonusDamage = 0;
    private pierceChance = 0;
    private pierceDamage = 0;
    private pierceMresRed = 0;
    private pierceMresDur = 0;
    private pierceMresMaxStacks = 0;

    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.bonusDamage = Tw.ivAllowZero(ab, "bonus_damage");
        this.pierceChance = Tw.ivAllowZero(ab, "pierce_chance");
        this.pierceDamage = Tw.ivAllowZero(ab, "pierce_damage");
        this.pierceMresRed = math.abs(Tw.ivAllowZero(ab, "pierce_mres_reduction"));
        this.pierceMresDur = Tw.ivAllowZero(ab, "pierce_mres_duration");
        this.pierceMresMaxStacks = math.max(0, math.floor(Tw.ivAllowZero(ab, "pierce_mres_max_stacks")));
    }
    protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
        if (!Tw.isWeakIllusion(parent)) {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onMkbAttackLanded, true);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.mkbPassFuncs ??= [ModifierFunction.PREATTACK_BONUS_DAMAGE]);
    }
    GetModifierPreAttack_BonusDamage(): number {
        return this.bonusDamage;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (M.mkbPassStates ??= {
            [ModifierState.CANNOT_MISS]: true,
        });
    }
    private onMkbAttackLanded(event: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || event === undefined || !this.isPrimaryFast()) return;
        const parent = this.GetParent();
        const target = event.target;
        if (
            parent === undefined ||
            parent.IsNull() ||
            Tw.isWeakIllusion(parent) ||
            parent.PassivesDisabled() ||
            event.attacker !== parent ||
            target === undefined ||
            target.IsNull() ||
            !target.IsAlive() ||
            target.IsBuilding() ||
            target.IsOther() ||
            target.GetTeamNumber() === parent.GetTeamNumber()
        ) {
            return;
        }
        const ab = this.GetAbility();
        if (parent.IsMuted() || !Tw.isEquippedItemActiveUnmuted(parent, ab) ||
            !Tw.rollPrdPct(this.pierceChance, PseudoRandom.CUSTOM_GAME_1, parent)) return;
        const tIdx = Tw.uEntIdx(target);
        const now = GameRules.GetGameTime();
        if (tIdx < 0 || now >= (M.mkbFxNextAt[tIdx] ?? -10)) {
            if (tIdx >= 0) {
                M.mkbFxNextAt[tIdx] = now + 0.25;
            }
            Tw.emitItemSound("DOTA_Item.MKB.Minibash", target);
            const strikeFx = ParticleManager.CreateParticle(
                "particles/items5_fx/monkey_king_bar_tgt.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                target,
            );
            setPfxControlEntHitloc(strikeFx, 1, target);
            ParticleManager.ReleaseParticleIndex(strikeFx);
        }

        if (!target.IsDebuffImmune() && this.pierceMresRed > 0 && this.pierceMresDur > 0 && this.pierceMresMaxStacks > 0) {
            const shredDur = Tw.scaleEnemyDebuffDur(parent, target, this.pierceMresDur);
            if (shredDur > 0.05) {
                const existing = target.FindModifierByName("modifier_ot_tw_mkb_mres_shred");
                const nextDur =
                    existing !== undefined && !existing.IsNull()
                        ? math.max(existing.GetRemainingTime(), shredDur)
                        : shredDur;
                const shred = target.AddNewModifier(parent, ab, "modifier_ot_tw_mkb_mres_shred", {
                    duration: nextDur,
                });
                if (shred !== undefined && !shred.IsNull()) {
                    const nextStacks = math.min(this.pierceMresMaxStacks, math.max(0, shred.GetStackCount()) + 1);
                    if (shred.GetStackCount() !== nextStacks) {
                        shred.SetStackCount(nextStacks);
                    }
                }
            }
        }
        const dealt = Tw.dealSpellAmpItemDamage(parent, target, ab, this.pierceDamage, DamageTypes.MAGICAL);
        if (dealt > 0 && !target.IsNull()) {
            showAmount(target, "spell", dealt);
        }
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_mkb_mres_shred")
export class modifier_ot_tw_mkb_mres_shred extends BaseModifier {
    private mresRedPerStack = 0;
    private singleKeep = 1;
    private cachedStacks = -1;
    private cachedShredFrac = 0;
    private cachedFrame = -1;
    private cachedBaseMr = 0;
    private recomputing = false;

    IsHidden(): boolean {
        return this.GetStackCount() <= 0;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        return Tw.resolveItemStemTex("item_ot_tw_monkey_king_bar", "monkey_king_bar");
    }
    private cacheMkbShred(): void {
        this.mresRedPerStack = math.abs(Tw.ivAllowZero(this.GetAbility(), "pierce_mres_reduction"));
        this.singleKeep = math.max(0, 1.0 - this.mresRedPerStack * 0.01);
        this.cachedStacks = -1;
        this.cachedShredFrac = 0;
        this.cachedFrame = -1;
        this.cachedBaseMr = 0;
    }
    private resolveBaseMr(): number {
        const frame = GetFrameCount();
        if (frame === this.cachedFrame) {
            return this.cachedBaseMr;
        }
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) {
            this.cachedFrame = frame;
            this.cachedBaseMr = 0;
            return 0;
        }
        const mrReader = p as unknown as { Script_GetMagicalArmorValue?: (inflictor?: CDOTABaseAbility) => number };
        let r0 = 0;
        if (typeof mrReader.Script_GetMagicalArmorValue === "function") {
            this.recomputing = true;
            const [ok, rawVal] = pcall(M.callMagicArmor, mrReader);
            this.recomputing = false;
            r0 =
                ok && typeof rawVal === "number"
                    ? rawVal
                    : (typeof p.GetBaseMagicalResistanceValue === "function" ? p.GetBaseMagicalResistanceValue() : 0) * 0.01;
        } else {
            r0 = (typeof p.GetBaseMagicalResistanceValue === "function" ? p.GetBaseMagicalResistanceValue() : 0) * 0.01;
        }
        const liveMr = r0 > 0 && r0 < 0.9999 ? r0 : 0;
        this.cachedFrame = frame;
        this.cachedBaseMr = liveMr;
        return liveMr;
    }
    private resolveShredFrac(stacks: number): number {
        if (stacks !== this.cachedStacks) {
            this.cachedStacks = stacks;
            this.cachedShredFrac = math.max(0, math.min(1, 1.0 - math.pow(this.singleKeep, stacks)));
        }
        return this.cachedShredFrac;
    }
    OnCreated(): void {
        this.cacheMkbShred();
    }
    OnRefresh(): void {
        this.cacheMkbShred();
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.mkbShredFuncs ??= [
            ModifierFunction.MAGICAL_RESISTANCE_BONUS,
            ModifierFunction.TOOLTIP,
        ]);
    }
    GetModifierMagicalResistanceBonus(): number {
        if (this.recomputing) return 0;
        const stacks = math.max(0, this.GetStackCount());
        if (stacks <= 0 || this.mresRedPerStack <= 0) return 0;
        const r0 = this.resolveBaseMr();
        if (r0 <= 0 || r0 >= 0.9999) return 0;
        const shredFrac = this.resolveShredFrac(stacks);
        const minBonus = (-100.0 * r0) / (1.0 - r0);
        return math.max(minBonus, math.min(0, minBonus * shredFrac));
    }
    OnTooltip(): number {
        const stacks = math.max(0, this.GetStackCount());
        if (stacks <= 0 || this.mresRedPerStack <= 0) return 0;
        return this.resolveShredFrac(stacks) * 100;
    }
}

// ============================================================================
// 28. `item_ot_tw_aeon_disk` (`CombatDamageHub` Pre-Damage Threshold Save — `0 Hz` Idle)
// ============================================================================

@registerAbility("item_ot_tw_aeon_disk")
export class item_ot_tw_aeon_disk extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_aeon_disk_passive";
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_aeon_disk_passive")
export class modifier_ot_tw_aeon_disk_passive extends Tw.OtItemPassiveBase {
    private thresholdPct = 0;
    private buffDuration = 0;
    private maxCharges = 0;
    private triggerIcdSec = 0;
    private nextTriggerAt?: number;
    private readonly thresholdSaveCb: Tw.DamageThresholdSaveFn = (victim, preHp, maxHp, dmg) =>
        this.tryTriggerFromDamageThreshold(victim, preHp, maxHp, dmg);

    private getEffectiveIcd(unit: CDOTA_BaseNPC): number {
        if (this.triggerIcdSec <= 0) return 0;
        const raw = typeof unit.GetCooldownReduction === "function" ? unit.GetCooldownReduction() : 1.0;
        const cdr = typeof raw === "number" ? math.max(0, raw) : 1.0;
        return this.triggerIcdSec * cdr;
    }

    protected cacheSpecials(): void {
        const ab = this.GetAbility();
        this.thresholdPct = Tw.ivAllowZero(ab, "health_threshold_pct");
        this.buffDuration = Tw.ivAllowZero(ab, "buff_duration");
        this.maxCharges = math.max(0, math.floor(Tw.ivAllowZero(ab, "max_charges")));
        this.triggerIcdSec = math.max(0, Tw.ivAllowZero(ab, "trigger_icd"));
    }
    private findReadyChargedItem(parent: CDOTA_BaseNPC): CDOTA_Item | undefined {
        if (this.maxCharges <= 0 || this.buffDuration <= 0) return undefined;
        const ownAb = this.GetAbility() as CDOTA_Item | undefined;
        if (ownAb !== undefined && !ownAb.IsNull() && typeof ownAb.GetCurrentCharges === "function") {
            if (Tw.isEquippedItemActiveUnmuted(parent, ownAb) && ownAb.GetCurrentCharges() > 0 && ownAb.IsCooldownReady()) {
                return ownAb;
            }
        }
        if (parent.HasInventory()) {
            for (let s = 0; s <= 16; s++) {
                if (s > 8 && s < 15) continue;
                const it = parent.GetItemInSlot(s);
                if (
                    it !== undefined &&
                    !it.IsNull() &&
                    it.GetAbilityName() === "item_ot_tw_aeon_disk" &&
                    Tw.isEquippedItemActiveUnmuted(parent, it, s) &&
                    it.GetCurrentCharges() > 0 &&
                    it.IsCooldownReady()
                ) {
                    return it;
                }
            }
        }
        return undefined;
    }
    public hasReadyLethalSave(): boolean {
        if (!Tw.IS_SRV || !this.isPrimaryFast()) return false;
        const p = this.GetParent();
        if (
            p === undefined ||
            p.IsNull() ||
            !p.IsAlive() ||
            Tw.isWeakIllusion(p) ||
            Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK) ||
            p.HasModifier("modifier_ot_tw_aeon_disk_buff")
        ) {
            return false;
        }
        const hub = Tw.getItemEventHub();
        if (hub !== undefined && !hub.isUnitInActiveCombat(p)) {
            this.nextTriggerAt = undefined;
        }
        if (this.nextTriggerAt !== undefined && GameRules.GetGameTime() < this.nextTriggerAt) {
            return false;
        }
        return this.findReadyChargedItem(p) !== undefined;
    }
    public resetRefreshablePassiveIcd(): void {
        if (!Tw.IS_SRV) return;
        this.nextTriggerAt = undefined;
        const ab = this.GetAbility();
        if (ab !== undefined && !ab.IsNull()) {
            ab.EndCooldown();
        }
    }
    protected onPrimaryStateChanged(parent: CDOTA_BaseNPC | undefined, isPrim: boolean): void {
        if (!Tw.IS_SRV) return;
        if (isPrim && parent !== undefined && !parent.IsNull() && !Tw.isWeakIllusion(parent)) {
            Tw.registerAeonThresholdSave(parent, this.thresholdSaveCb);
        } else {
            Tw.unregisterAeonThresholdSave(parent, this.thresholdSaveCb);
        }
    }
    OnCreated(params: object): void {
        if (Tw.IS_SRV) {
            this.cacheSpecials();
            const ab = this.GetAbility() as (CDOTA_Item & { __otAeonChgInit?: boolean }) | undefined;
            if (ab !== undefined && !ab.IsNull() && ab.__otAeonChgInit !== true) {
                ab.__otAeonChgInit = true;
                if (typeof ab.GetCurrentCharges === "function" && ab.GetCurrentCharges() <= 0) {
                    ab.SetCurrentCharges(this.maxCharges);
                }
            }
        }
        super.OnCreated(params);
    }
    OnDestroy(): void {
        if (Tw.IS_SRV) {
            Tw.unregisterAeonThresholdSave(this.GetParent(), this.thresholdSaveCb);
        }
        super.OnDestroy();
    }
    private tryTriggerFromDamageThreshold(
        victim: CDOTA_BaseNPC,
        preHp: number,
        maxHp: number,
        dmg: number,
    ): boolean {
        if (
            !Tw.IS_SRV ||
            !this.isPrimaryFast() ||
            dmg <= 0 ||
            maxHp <= 0 ||
            victim !== this.GetParent() ||
            victim.IsNull() ||
            !victim.IsAlive() ||
            Tw.isWeakIllusion(victim) ||
            Tw.hasEntFlag(victim, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK) ||
            victim.HasModifier("modifier_ot_tw_aeon_disk_buff")
        ) {
            return false;
        }
        const threshHp = maxHp * (this.thresholdPct * 0.01);
        if (preHp - dmg > threshHp) {
            return false;
        }
        const hub = Tw.getItemEventHub();
        if (hub !== undefined && !hub.isUnitInActiveCombat(victim)) {
            this.nextTriggerAt = undefined;
        }
        const now = GameRules.GetGameTime();
        if (this.nextTriggerAt !== undefined && now < this.nextTriggerAt) {
            return false;
        }
        const targetItem = this.findReadyChargedItem(victim);
        if (targetItem === undefined) {
            return false;
        }
        const effIcd = this.getEffectiveIcd(victim);
        targetItem.SetCurrentCharges(math.max(0, targetItem.GetCurrentCharges() - 1));
        const baseCd = targetItem.GetCooldown(math.max(0, targetItem.GetLevel() - 1));
        if (baseCd > 0) {
            targetItem.UseResources(false, false, false, true);
        } else if (effIcd > 0) {
            targetItem.StartCooldown(effIcd);
        }
        const appliedCd = targetItem.GetCooldownTimeRemaining();
        this.nextTriggerAt = now + (appliedCd > 0 ? appliedCd : effIcd);
        victim.Purge(false, true, false, true, true);
        victim.AddNewModifier(victim, targetItem, "modifier_ot_tw_aeon_disk_buff", {
            duration: this.buffDuration,
        });
        Tw.emitItemSound("DOTA_Item.AeonDisk.Activate", victim);
        return true;
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_aeon_disk_buff")
export class modifier_ot_tw_aeon_disk_buff extends BaseModifier {
    private suppression = 0;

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
        return Tw.resolveItemStemTex("item_ot_tw_aeon_disk", "aeon_disk");
    }
    GetEffectName(): string {
        return "particles/items4_fx/combo_breaker_buff.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_combo_breaker.vpcf";
    }
    StatusEffectPriority(): ModifierPriority {
        return 20 as ModifierPriority;
    }
    OnCreated(): void {
        this.suppression = Tw.ivAllowZero(this.GetAbility(), "damage_suppression_pct");
    }
    OnRefresh(): void {
        this.OnCreated();
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.aeonBuffFuncs ??= [
            ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
            ModifierFunction.TOTALDAMAGEOUTGOING_PERCENTAGE,
        ]);
    }
    GetModifierIncomingDamage_Percentage(): number {
        return -this.suppression;
    }
    GetModifierTotalDamageOutgoing_Percentage(): number {
        return -this.suppression;
    }
}

// ============================================================================
// 29. `item_ot_tw_spirit_vessel` (Free Unlimited Charge-Free Spirit Vessel)
// ============================================================================

@registerAbility("item_ot_tw_spirit_vessel")
export class item_ot_tw_spirit_vessel extends BaseItem {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_tw_spirit_vessel_passive";
    }
    CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
        return Tw.filterDualTeamUnitTarget(this.GetCaster(), target);
    }
    OnSpellStart(): void {
        if (!Tw.IS_SRV) return;
        const caster = this.GetCaster();
        const target = this.GetCursorTarget();
        if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
            return;
        }
        Tw.emitItemSound("DOTA_Item.SpiritVessel.Cast", caster);
        const castFx = ParticleManager.CreateParticle(
            "particles/items4_fx/spirit_vessel_cast.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            caster,
        );
        setPfxControlEntHitloc(castFx, 0, caster);
        setPfxControlEntHitloc(castFx, 1, target);
        Tw.destroyTimedParticle(castFx, 0.55);

        const dur = Tw.ivAllowZero(this, "duration");
        if (dur <= 0) return;
        const speed = Tw.ivAllowZero(this, "projectile_speed");
        if (target.GetTeamNumber() === caster.GetTeamNumber()) {
            Tw.emitItemSound("DOTA_Item.SpiritVessel.Target.Ally", target);
            if (speed > 0) ProjectileManager.CreateTrackingProjectile({
                EffectName: "particles/econ/items/necrolyte/necrophos_sullen_gold/necro_sullen_pulse_friend_gold.vpcf",
                Source: caster,
                Target: target,
                iMoveSpeed: speed,
                bDodgeable: false,
                bProvidesVision: false,
                iSourceAttachment: ProjectileAttachment.ATTACK_1,
            });
            target.RemoveModifierByName("modifier_ot_tw_spirit_vessel_damage");
            target.RemoveModifierByName("modifier_spirit_vessel_damage");
            target.AddNewModifier(caster, this, "modifier_ot_tw_spirit_vessel_heal", { duration: dur });
            return;
        }

        if (target.TriggerSpellAbsorb(this)) {
            return;
        }
        Tw.emitItemSound("DOTA_Item.SpiritVessel.Target.Enemy", target);
        if (speed > 0) ProjectileManager.CreateTrackingProjectile({
            EffectName: "particles/econ/items/necrolyte/necrophos_sullen/necro_sullen_pulse_enemy.vpcf",
            Source: caster,
            Target: target,
            iMoveSpeed: speed,
            bDodgeable: false,
            bProvidesVision: false,
            iSourceAttachment: ProjectileAttachment.ATTACK_1,
        });
        target.RemoveModifierByName("modifier_ot_tw_spirit_vessel_heal");
        target.RemoveModifierByName("modifier_spirit_vessel_heal");
        target.AddNewModifier(caster, this, "modifier_ot_tw_spirit_vessel_damage", {
            duration: Tw.scaleEnemyDebuffDur(caster, target, dur),
        });
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_spirit_vessel_passive")
export class modifier_ot_tw_spirit_vessel_passive extends Tw.OtItemPassiveBase {}

@registerModifier(MOD_FILE, "modifier_ot_tw_spirit_vessel_heal")
export class modifier_ot_tw_spirit_vessel_heal extends BaseModifier {
    private healPerSec = 0;
    private healAmp = 0;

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
        return Tw.resolveItemStemTex("item_ot_tw_spirit_vessel", "spirit_vessel");
    }
    GetEffectName(): string {
        return "particles/items4_fx/spirit_vessel_heal.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    private cacheVesselHeal(): void {
        const ab = this.GetAbility();
        this.healPerSec = math.max(0, Tw.ivAllowZero(ab, "soul_heal_amount"));
        this.healAmp = Tw.ivAllowZero(ab, "ally_heal_amp");
    }
    OnCreated(): void {
        this.cacheVesselHeal();
        if (Tw.IS_SRV) {
            this.StartIntervalThink(1.0);
        }
    }
    OnRefresh(): void {
        this.cacheVesselHeal();
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || !p.IsAlive()) return;
        if (this.healPerSec > 0) {
            healFromEffect(this, p, this.healPerSec * (1 + this.healAmp * 0.01), this.GetAbility());
        }
    }
}

@registerModifier(MOD_FILE, "modifier_ot_tw_spirit_vessel_damage")
export class modifier_ot_tw_spirit_vessel_damage extends BaseModifier {
    private flatDps = 0;
    private maxHpDps = 0;
    private healReduction = 0;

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
        return Tw.resolveItemStemTex("item_ot_tw_spirit_vessel", "spirit_vessel");
    }
    GetEffectName(): string {
        return "particles/items4_fx/spirit_vessel_damage.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    private cacheVesselDamage(): void {
        const ab = this.GetAbility();
        this.healReduction = math.abs(Tw.ivAllowZero(ab, "restoration_reduction_enemy"));
        if (!Tw.IS_SRV) return;
        // M29 consumes these same two packets if it resolves the burn early.
        this.flatDps = math.max(0, Tw.ivAllowZero(ab, "soul_damage_amount"));
        const drainPct = Tw.ivAllowZero(ab, "enemy_hp_drain");
        this.maxHpDps = drainPct > 0 ? this.GetParent().GetMaxHealth() * (drainPct * 0.01) : 0;
    }
    OnCreated(): void {
        this.cacheVesselDamage();
        if (Tw.IS_SRV) {
            this.StartIntervalThink(1.0);
        }
    }
    OnRefresh(): void {
        this.cacheVesselDamage();
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const victim = this.GetParent();
        const caster = this.GetCaster();
        const ab = this.GetAbility();
        if (
            victim === undefined ||
            victim.IsNull() ||
            !victim.IsAlive() ||
            victim.IsMagicImmune() ||
            ab === undefined ||
            ab.IsNull() ||
            caster === undefined ||
            caster.IsNull()
        ) {
            return;
        }
        const hub = Tw.getItemEventHub();
        const inCombat = hub !== undefined ? hub.isUnitInActiveCombat(caster, true) : true;
        if (!inCombat) {
            return;
        }
        const maxHpDps = this.maxHpDps;
        if (this.flatDps > 0) {
            Tw.dealSpellAmpItemDamage(caster, victim, ab, this.flatDps, DamageTypes.MAGICAL, undefined, Tw.itemDamageShare("item_ot_tw_spirit_vessel", "soul_damage_amount"));
        }
        if (maxHpDps > 0 && !ab.IsNull()) {
            Tw.dealNoSpellAmpItemDamage(caster, victim, ab, maxHpDps, DamageTypes.MAGICAL, Tw.itemDamageShare("item_ot_tw_spirit_vessel", "enemy_hp_drain"));
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.vesselDmgFuncs ??= [Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION]);
    }
    GetModifierPropertyRestorationAmplification(): number {
        return -this.healReduction;
    }
}
