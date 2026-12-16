import { healFromEffect, releaseHealCredit, takeHealthCost } from "../shared/health_credit";
import { showAmount } from "../core/overhead_amount";
import { UnitAmountModifier } from "../shared/amount_modifier";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { setPfxControlEntHitloc } from "../modifiers/particle_bindings";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports)
 * 5 Olden Era / Custom `[F4]` Items (`items/ot_timewarped_items_g.lua`):
 *  1. `item_ot_tw_reality_hourglass` (`时空沙漏`, Rarity 4, Active 30s CD) — Damage escrow, cast debt erasure and delayed nonlethal payment
 *  2. `item_ot_tw_vortex_vestments` (`漩涡魔袍`, Rarity 3, Passive Armor) — Enemy CM/EB cast restores 8% mana, shaves 0.75s own CDs, inflates enemy CD +30%..+90%
 *  3. `item_ot_tw_duelist_riposte` (`先制决斗剑`) counters attack windups and rewards an interrupted swing.
 *  4. `item_ot_tw_triumvirate_seal` (Switch-triggered strikes, healing, barrier and enemy penalties)
 *  5. `item_ot_tw_hand_of_midas` (`迈达斯之手`) — Creep execute / Hero-Boss Pure burst, Midas Surge buff, and escrowed per-round-capped combat gold (0 XP)
 */

import { BaseItem, BaseModifier, registerAbility, registerModifier } from "../lib/dota_ts_adapter";
import { ITEM_BASE_VALUES } from "../shared/item_base_values_generated";
import * as Tw from "./ot_timewarped_common";

const MOD_FILE = "items/ot_timewarped_items_g.lua";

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

const enum TriStance {
    NONE = 0,
    MINOTAUR = 1,
    DARK_ELF = 2,
    DRAGON = 3,
}

/** Compile-time inlined `UnitFlag2` bits not mirrored in `Tw.TwUnitFlag2` (`0` server imports). */
const enum MidasFlag2 {
    ENEMY_CM_HERO = 1 << 9,
    SPIRIT_BEAR = 1 << 22,
}

interface MidasGoldCapState {
    seed: number;
    round: number;
    paid: number;
}

function getMidasCapState(): MidasGoldCapState {
    const g = globalThis as unknown as { __otMidasGoldCap?: MidasGoldCapState };
    if (g.__otMidasGoldCap === undefined) {
        g.__otMidasGoldCap = { seed: -1, round: -1, paid: 0 };
    }
    return g.__otMidasGoldCap;
}

function resetMidasRoundCapOnBoundary(isStarting: boolean): void {
    const cap = getMidasCapState();
    if (!isStarting) {
        cap.paid = 0;
        return;
    }
    const host = Tw.getLazyRuntimeHost();
    if (host === undefined) return;
    cap.seed = host.runSeed ?? 0;
    cap.round = host.getRound();
    cap.paid = 0;
}

interface RoundResettableItemMod extends CDOTA_Buff {
    resetRoundCombatState(): void;
}

interface ItemsGServerState {
    activeMods: Record<number, RoundResettableItemMod | undefined>;
    nextRegId: number;
}

function createItemsGServerState(): ItemsGServerState {
    return {
        activeMods: {},
        nextRegId: 1,
    };
}

const gItemsG = globalThis as unknown as { __otTwItemsGState?: ItemsGServerState };
const G_SRV: ItemsGServerState = Tw.IS_SRV
    ? (gItemsG.__otTwItemsGState ??= createItemsGServerState())
    : createItemsGServerState();

function registerGResettable(mod: RoundResettableItemMod): number {
    if (!Tw.IS_SRV) return 0;
    const id = G_SRV.nextRegId;
    G_SRV.nextRegId += 1;
    G_SRV.activeMods[id] = mod;
    return id;
}

function unregisterGResettable(id: number): void {
    if (!Tw.IS_SRV || id <= 0) return;
    G_SRV.activeMods[id] = undefined;
}

if (Tw.IS_SRV) {
    Tw.registerRoundBoundaryHook("ot_timewarped_items_g", (isStarting: boolean) => {
        for (const [id, mod] of pairs(G_SRV.activeMods)) {
            if (mod === undefined || mod.IsNull()) {
                G_SRV.activeMods[id] = undefined;
            } else {
                mod.resetRoundCombatState();
            }
        }
        resetMidasRoundCapOnBoundary(isStarting);
    });
}

/** Consolidated single module state (`1` LuaJIT upvalue across all Part G items & modifiers). */
const M = {
    enemyScratch: [] as CDOTA_BaseNPC[],
    hourglassPassFuncs: undefined as ModifierFunction[] | undefined,
    vortexPassFuncs: undefined as ModifierFunction[] | undefined,
    duelistPassFuncs: undefined as ModifierFunction[] | undefined,
    triPassFuncs: undefined as ModifierFunction[] | undefined,
    triShieldFuncs: undefined as ModifierFunction[] | undefined,
    triDrainFuncs: undefined as ModifierFunction[] | undefined,
    midasPassFuncs: undefined as ModifierFunction[] | undefined,
    midasSurgeFuncs: undefined as ModifierFunction[] | undefined,
    triDarkElfKeywords: [
        "heal",
        "shield",
        "guard",
        "armor",
        "aura",
        "bless",
        "shell",
        "buff",
        "surge",
        "shroud",
        "grace",
        "attendant",
        "living",
        "shallow",
        "frenzy",
        "warcry",
        "overcharge",
        "refraction",
        "meld",
        "purification",
        "aphotic",
        "bloodlust",
        "alacrity",
        "press_the_attack",
        "guardian_angel",
        "hand_of_god",
        "tether",
    ] as readonly string[],
    triMinotaurKeywords: [
        "blink",
        "leap",
        "dash",
        "charge",
        "pounce",
        "waveform",
        "skewer",
        "strike",
        "slash",
        "cleave",
        "bash",
        "stomp",
        "slam",
        "hook",
        "roll",
        "trample",
        "rush",
        "toss",
        "step",
        "walk",
        "jump",
        "sprint",
        "rage",
        "quill",
        "anchor_smash",
        "swashbuckle",
        "burrowstrike",
        "timber_chain",
        "omnislash",
        "sleight",
    ] as readonly string[],
    triKeywordStanceCache: {} as Record<string, TriStance | undefined>,
};

for (let i = 0; i < M.triMinotaurKeywords.length; i++) {
    M.triKeywordStanceCache[M.triMinotaurKeywords[i]] = TriStance.MINOTAUR;
}
for (let i = 0; i < M.triDarkElfKeywords.length; i++) {
    M.triKeywordStanceCache[M.triDarkElfKeywords[i]] = TriStance.DARK_ELF;
}

function hasKeywordInList(low: string, list: readonly string[]): boolean {
    for (let i = 0; i < list.length; i++) {
        const [idx] = string.find(low, list[i], 1, true);
        if (idx !== undefined) return true;
    }
    return false;
}

function resolveTriumvirateKeywordStance(abName: string): TriStance {
    const cached = M.triKeywordStanceCache[abName];
    if (cached !== undefined) return cached;
    const low = string.lower(abName);
    let stance: TriStance = M.triKeywordStanceCache[low] ?? TriStance.NONE;
    if (stance === TriStance.NONE) {
        if (hasKeywordInList(low, M.triDarkElfKeywords)) {
            stance = TriStance.DARK_ELF;
        } else if (hasKeywordInList(low, M.triMinotaurKeywords)) {
            stance = TriStance.MINOTAUR;
        }
    }
    M.triKeywordStanceCache[abName] = stance;
    return stance;
}

function classifyTriumvirateStance(ab: CDOTABaseAbility): TriStance {
    const tTeam = ab.GetAbilityTargetTeam();
    const friendlyOnly =
        (tTeam & UnitTargetTeam.FRIENDLY) !== 0 && (tTeam & UnitTargetTeam.ENEMY) === 0;
    if (friendlyOnly) {
        return TriStance.DARK_ELF;
    }
    const kwStance = resolveTriumvirateKeywordStance(ab.GetAbilityName());
    if (kwStance === TriStance.DARK_ELF) {
        return TriStance.DARK_ELF;
    }
    const dmgType = ab.GetAbilityDamageType();
    const isDash = (getSafeBehaviorBits(ab) & AbilityBehavior.ROOT_DISABLES) !== 0;
    if (dmgType === DamageTypes.PHYSICAL || isDash || kwStance === TriStance.MINOTAUR) {
        return TriStance.MINOTAUR;
    }
    if (dmgType === DamageTypes.NONE) {
        return TriStance.DARK_ELF;
    }
    return TriStance.DRAGON;
}

interface TriumvirateShieldHandle extends CDOTA_Buff {
    setBarrierMax(amount: number): void;
}

// ============================================================================
// Group G1: Reality Hourglass & Vortex Vestments (< 55 LuaJIT locals)
// ============================================================================

function registerTimewarpedItemsGroupG1(): void {
    // 1. `item_ot_tw_reality_hourglass` (`时空沙漏`, Rarity 4, Active 30s CD)
    @registerAbility("item_ot_tw_reality_hourglass")
    class item_ot_tw_reality_hourglass extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_reality_hourglass_passive";
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
            const dur = Tw.ivAllowZero(this, "escrow_duration");
            caster.AddNewModifier(caster, this, "modifier_ot_tw_reality_hourglass_escrow", {
                duration: dur,
            });
            Tw.emitItemSound("Hero_Oracle.FalsePromise.Cast", caster);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_reality_hourglass_passive")
    class modifier_ot_tw_reality_hourglass_passive extends Tw.OtItemPassiveBase {
        private bonusAllStats = 0;
        private bonusArmor = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.bonusAllStats = Tw.ivAllowZero(ab, "bonus_all_stats");
            this.bonusArmor = Tw.ivAllowZero(ab, "bonus_armor");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.hourglassPassFuncs ??= this.mergeTraitDeclaredFuncs([
                ModifierFunction.STATS_STRENGTH_BONUS,
                ModifierFunction.STATS_AGILITY_BONUS,
                ModifierFunction.STATS_INTELLECT_BONUS,
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
            ]));
        }
        GetModifierBonusStats_Strength(): number {
            return this.isPrimaryFast() ? this.bonusAllStats : 0;
        }
        GetModifierBonusStats_Agility(): number {
            return this.isPrimaryFast() ? this.bonusAllStats : 0;
        }
        GetModifierBonusStats_Intellect(): number {
            return this.isPrimaryFast() ? this.bonusAllStats : 0;
        }
        GetModifierPhysicalArmorBonus(): number {
            return this.bonusArmor;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_reality_hourglass_escrow")
    class modifier_ot_tw_reality_hourglass_escrow extends UnitAmountModifier {
        private settlePct = 0;
        private castErasePct = 0;
        private minSettlePct = 0;
        private settleDur = 0;
        private clearedByRoundEnd = false;
        private regId = 0;
        private interceptCb: Tw.RealityEscrowInterceptFn | undefined;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_reality_hourglass", "claszian_timepiece");
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            this.settlePct = Tw.ivAllowZero(ab, "settle_pct");
            this.castErasePct = Tw.ivAllowZero(ab, "cast_erase_pct");
            this.minSettlePct = Tw.ivAllowZero(ab, "min_settle_pct");
            this.settleDur = Tw.ivAllowZero(ab, "settle_duration");
        }
        public resetRoundCombatState(): void {
            if (!Tw.IS_SRV) return;
            this.clearedByRoundEnd = true;
            this.setAmount(0);
            this.Destroy();
        }
        private onEscrowOwnerCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            const ab = event.ability;
            if (
                p === undefined ||
                p.IsNull() ||
                event.unit !== p ||
                ab === undefined ||
                ab.IsNull() ||
                ab.IsItem() ||
                ab.IsPassive() ||
                ab.IsToggle()
            ) {
                return;
            }
            if (this.settlePct > this.minSettlePct) {
                this.settlePct = math.max(this.minSettlePct, this.settlePct - this.castErasePct);
                Tw.playOneShotFollowFx(
                    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_time_walk_v2_preimage.vpcf",
                    p,
                    0.2,
                );
            }
        }
        OnCreated(): void {
            this.cacheVals();
            if (!Tw.IS_SRV) return;
            this.setAmount(0);
            this.clearedByRoundEnd = false;
            super.OnCreated();
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            this.regId = registerGResettable(this);
            this.interceptCb = (_v: CDOTA_BaseNPC, dmg: number): boolean => {
                if (this.IsNull() || this.clearedByRoundEnd || dmg <= 0) return false;
                this.setAmount(this.amount + dmg);
                return true;
            };
            Tw.registerRealityEscrow(p, this.interceptCb);
            Tw.getItemEventHub()?.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onEscrowOwnerCast, true);
            const fx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_oracle/oracle_false_promise.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
            );
            this.AddParticle(fx, false, false, -1, false, false);
        }
        OnRefresh(): void {
            const prevSettle = this.settlePct;
            this.cacheVals();
            if (prevSettle > 0 && prevSettle < this.settlePct) {
                this.settlePct = prevSettle;
            }
        }
        OnDestroy(): void {
            super.OnDestroy();
            if (!Tw.IS_SRV) return;
            unregisterGResettable(this.regId);
            this.regId = 0;
            const p = this.GetParent();
            if (this.interceptCb !== undefined) {
                Tw.unregisterRealityEscrow(p, this.interceptCb);
                this.interceptCb = undefined;
            }
            Tw.getItemEventHub()?.unsubscribeMod(p, this);
            if (
                this.clearedByRoundEnd ||
                this.amount <= 0 ||
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive()
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(p)) {
                return;
            }
            const debt = this.amount * (this.settlePct * 0.01);
            if (debt > 0) {
                const settle = p.AddNewModifier(p, this.GetAbility(), "modifier_ot_tw_reality_hourglass_settle", {
                    duration: this.settleDur,
                }) as UnitAmountModifier | undefined;
                if (settle && !settle.IsNull()) settle.setAmount(debt);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_reality_hourglass_settle")
    class modifier_ot_tw_reality_hourglass_settle extends UnitAmountModifier {
        private cancelled = false;
        private regId = 0;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_reality_hourglass", "claszian_timepiece");
        }
        GetAttributes(): ModifierAttribute {
            // A cooldown reset can create two independent debts.
            return ModifierAttribute.MULTIPLE;
        }
        public resetRoundCombatState(): void {
            if (!Tw.IS_SRV) return;
            this.cancelled = true;
            this.Destroy();
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.regId = registerGResettable(this);
            super.OnCreated();
        }
        OnDestroy(): void {
            super.OnDestroy();
            if (!Tw.IS_SRV) return;
            unregisterGResettable(this.regId);
            this.regId = 0;
            const p = this.GetParent();
            if (this.cancelled || this.GetRemainingTime() > 0) {
                if (p && !p.IsNull()) releaseHealCredit(this, p);
                return;
            }
            if (!p || p.IsNull() || !p.IsAlive() || !Tw.getItemEventHub()?.isUnitInActiveCombat(p)) {
                if (p && !p.IsNull()) releaseHealCredit(this, p);
                return;
            }
            const hp = p.GetHealth();
            if (hp <= 1) {
                releaseHealCredit(this, p);
                return;
            }
            const ab = this.GetAbility();
            const debit = takeHealthCost(this, p, this.amount, math.max(0, hp - 1), "Hourglass");
            releaseHealCredit(this, p);
            if (debit > 0) {
                p.ModifyHealth(math.max(1, hp - debit), ab && !ab.IsNull() ? ab : undefined, false, 0);
                Tw.playOneShotFollowFx("particles/units/heroes/hero_oracle/oracle_false_promise_dmg.vpcf", p, 0.35);
            }
        }
    }

    // 2. `item_ot_tw_vortex_vestments` (`漩涡魔袍`, Rarity 3, Passive Armor)
    @registerAbility("item_ot_tw_vortex_vestments")
    class item_ot_tw_vortex_vestments extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_vortex_vestments_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_vortex_vestments_passive")
    class modifier_ot_tw_vortex_vestments_passive extends Tw.OtItemPassiveBase {
        private bonusArmor = 0;
        private bonusMr = 0;
        private bonusInt = 0;
        private triggerRad = 0;
        private manaRestorePct = 0;
        private ownCdShave = 0;
        private enemyInflateBase = 0;
        private enemyInflateStep = 0;
        private enemyInflateCap = 0;
        private repeatsByAbIdx: Record<number, number | undefined> = {};
        private regId = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.bonusArmor = Tw.ivAllowZero(ab, "bonus_armor");
            this.bonusMr = Tw.ivAllowZero(ab, "bonus_spell_resist");
            this.bonusInt = Tw.ivAllowZero(ab, "bonus_intellect");
            this.triggerRad = Tw.ivAllowZero(ab, "trigger_radius");
            this.manaRestorePct = Tw.ivAllowZero(ab, "mana_restore_pct");
            this.ownCdShave = Tw.ivAllowZero(ab, "own_cd_shave_sec");
            this.enemyInflateBase = Tw.ivAllowZero(ab, "enemy_cd_inflate_base_pct");
            this.enemyInflateStep = Tw.ivAllowZero(ab, "enemy_cd_inflate_step_pct");
            this.enemyInflateCap = Tw.ivAllowZero(ab, "enemy_cd_inflate_cap_pct");
        }
        public resetRoundCombatState(): void {
            this.repeatsByAbIdx = {};
        }
        OnCreated(params: object): void {
            super.OnCreated(params);
            if (Tw.IS_SRV) {
                this.regId = registerGResettable(this);
            }
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                unregisterGResettable(this.regId);
                this.regId = 0;
                this.repeatsByAbIdx = {};
            }
            super.OnDestroy();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.vortexPassFuncs ??= this.mergeTraitDeclaredFuncs([
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.MAGICAL_RESISTANCE_BONUS,
                ModifierFunction.STATS_INTELLECT_BONUS,
                ModifierFunction.ON_ABILITY_FULLY_CAST,
            ]));
        }
        GetModifierPhysicalArmorBonus(): number {
            return this.bonusArmor;
        }
        GetModifierMagicalResistanceBonus(): number {
            return this.bonusMr;
        }
        GetModifierBonusStats_Intellect(): number {
            return this.bonusInt;
        }
        OnAbilityFullyCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || event === undefined || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            const itemAb = this.GetAbility();
            const caster = event.unit;
            const ab = event.ability;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                p.IsMuted() ||
                itemAb === undefined ||
                itemAb.IsNull() ||
                !Tw.isEquippedItemActiveUnmuted(p, itemAb) ||
                caster === undefined ||
                caster.IsNull() ||
                caster === p ||
                caster.GetTeamNumber() === p.GetTeamNumber() ||
                ab === undefined ||
                ab.IsNull() ||
                ab.IsItem() ||
                ab.IsPassive() ||
                ab.IsToggle() ||
                !Tw.isHeroOrLeaderThreat(caster) ||
                !Tw.isCarrierActiveForHubProc(p)
            ) {
                return;
            }
            const pPos = p.GetAbsOrigin();
            const cPos = caster.GetAbsOrigin();
            const dx = cPos.x - pPos.x;
            const dy = cPos.y - pPos.y;
            if (dx * dx + dy * dy > this.triggerRad * this.triggerRad) {
                return;
            }
            if (p.GetMaxMana() > 0) {
                p.GiveMana(p.GetMaxMana() * (this.manaRestorePct * 0.01));
            }
            const ownCnt = math.min(16, p.GetAbilityCount());
            for (let i = 0; i < ownCnt; i++) {
                const ownAb = p.GetAbilityByIndex(i);
                if (
                    ownAb === undefined ||
                    ownAb.IsNull() ||
                    ownAb.IsItem() ||
                    ownAb.IsPassive() ||
                    ownAb.IsHidden() ||
                    ownAb.GetLevel() <= 0
                ) {
                    continue;
                }
                const ownLv = math.max(0, ownAb.GetLevel() - 1);
                if (typeof ownAb.GetMaxAbilityCharges === "function" && ownAb.GetMaxAbilityCharges(ownLv) > 0) {
                    continue;
                }
                const rem = ownAb.GetCooldownTimeRemaining();
                if (rem > 0.05) {
                    ownAb.EndCooldown();
                    if (rem > this.ownCdShave) {
                        ownAb.StartCooldown(rem - this.ownCdShave);
                    }
                }
            }
            const abIdx = Tw.uEntIdx(ab);
            const prevRepeats = abIdx >= 0 ? (this.repeatsByAbIdx[abIdx] ?? 0) : 0;
            if (abIdx >= 0) {
                this.repeatsByAbIdx[abIdx] = prevRepeats + 1;
            }
            const inflatePct = math.min(
                this.enemyInflateCap,
                this.enemyInflateBase + prevRepeats * this.enemyInflateStep,
            );
            const enemyLv = math.max(0, ab.GetLevel() - 1);
            const enemyHasCharges =
                typeof ab.GetMaxAbilityCharges === "function" && ab.GetMaxAbilityCharges(enemyLv) > 0;
            if (!enemyHasCharges) {
                const curEnemyCd = ab.GetCooldownTimeRemaining();
                if (curEnemyCd > 0.05) {
                    ab.EndCooldown();
                    ab.StartCooldown(curEnemyCd * (1.0 + inflatePct * 0.01));
                }
            }
            Tw.playOneShotFollowFx("particles/items_fx/arcane_boots_recipient.vpcf", p, 0.3);
            Tw.playOneShotFollowFx(
                "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_time_dialate_v2.vpcf",
                caster,
                0.35,
            );
        }
    }
}

// ============================================================================
// Group G2: Duelist Riposte & Triumvirate Seal (< 55 LuaJIT locals)
// ============================================================================

function registerTimewarpedItemsGroupG2(): void {
    // 3. `item_ot_tw_duelist_riposte` (`先制决斗剑`, Rarity 3, Passive Weapon)
    @registerAbility("item_ot_tw_duelist_riposte")
    class item_ot_tw_duelist_riposte extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_duelist_riposte_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_duelist_riposte_passive")
    class modifier_ot_tw_duelist_riposte_passive extends Tw.OtItemPassiveBase {
        private bonusDmg = 0;
        private bonusAs = 0;
        private bonusEva = 0;
        private riposteRange = 0;
        private parryBonus = 0;
        private parryWindow = 0;
        private riposteDmgPct = 0;
        private riposteIcd = 0;
        private nextRiposteAt = 0;
        private interruptedAttIdx = -1;
        private interruptedUntil = 0;
        private inRiposte = false;
        private riposteBonusActive = false;
        private regId = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.bonusDmg = Tw.ivAllowZero(ab, "bonus_damage");
            this.bonusAs = Tw.ivAllowZero(ab, "bonus_attack_speed");
            this.bonusEva = Tw.ivAllowZero(ab, "bonus_evasion");
            this.riposteRange = Tw.ivAllowZero(ab, "riposte_range");
            this.parryBonus = Tw.ivAllowZero(ab, "parry_bonus_pct");
            this.parryWindow = math.max(0, Tw.ivAllowZero(ab, "parry_window"));
            this.riposteDmgPct = Tw.ivAllowZero(ab, "riposte_dmg_pct");
            this.riposteIcd = math.max(0, Tw.ivAllowZero(ab, "riposte_icd"));
        }
        public resetRoundCombatState(): void {
            this.nextRiposteAt = 0;
            this.interruptedAttIdx = -1;
            this.interruptedUntil = 0;
            this.inRiposte = false;
            this.riposteBonusActive = false;
        }
        OnCreated(params: object): void {
            super.OnCreated(params);
            if (Tw.IS_SRV) {
                this.regId = registerGResettable(this);
            }
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                unregisterGResettable(this.regId);
                this.regId = 0;
            }
            super.OnDestroy();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.duelistPassFuncs ??= this.mergeTraitDeclaredFuncs([
                ModifierFunction.PREATTACK_BONUS_DAMAGE,
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.EVASION_CONSTANT,
                ModifierFunction.DAMAGEOUTGOING_PERCENTAGE,
                ModifierFunction.ON_ATTACK_START,
            ]));
        }
        GetModifierPreAttack_BonusDamage(): number {
            return this.bonusDmg;
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return this.bonusAs;
        }
        GetModifierEvasion_Constant(): number {
            return this.bonusEva;
        }
        GetModifierDamageOutgoing_Percentage(): number {
            return this.inRiposte
                ? math.max(0, this.riposteDmgPct - 100) + (this.riposteBonusActive ? this.parryBonus : 0)
                : 0;
        }
        OnAttackStart(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined || !this.isPrimaryFast() || this.inRiposte) {
                return;
            }
            const p = this.GetParent();
            const itemAb = this.GetAbility();
            const att = event.attacker;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                event.target !== p ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                p.IsMuted() ||
                p.IsDisarmed() ||
                p.IsStunned() ||
                p.IsHexed() ||
                p.IsOutOfGame() ||
                itemAb === undefined ||
                itemAb.IsNull() ||
                !Tw.isEquippedItemActiveUnmuted(p, itemAb) ||
                att === undefined ||
                att.IsNull() ||
                att === p ||
                !att.IsAlive() ||
                att.GetTeamNumber() === p.GetTeamNumber() ||
                att.IsBuilding() ||
                att.IsOther() ||
                att.IsInvulnerable() ||
                !Tw.isCarrierActiveForHubProc(p, att)
            ) {
                return;
            }
            const pPos = p.GetAbsOrigin();
            const aPos = att.GetAbsOrigin();
            const dx = aPos.x - pPos.x;
            const dy = aPos.y - pPos.y;
            if (dx * dx + dy * dy > this.riposteRange * this.riposteRange) {
                return;
            }
            const now = GameRules.GetGameTime();
            if (this.riposteIcd > 0 && now < this.nextRiposteAt) {
                return;
            }
            this.nextRiposteAt = now + this.riposteIcd;
            const attIdx = Tw.uEntIdx(att);
            const hasBonus =
                now < this.interruptedUntil &&
                (this.interruptedAttIdx === 0 || (attIdx >= 0 && attIdx === this.interruptedAttIdx));
            this.interruptedAttIdx = -1;
            this.interruptedUntil = 0;
            this.riposteBonusActive = hasBonus;
            this.inRiposte = true;
            try {
                Tw.emitItemSound("Hero_LegionCommander.Courage", p);
                Tw.playOneShotFollowFx(
                    "particles/units/heroes/hero_legion_commander/legion_commander_courage_tgt.vpcf",
                    att,
                    0.12,
                );
                p.PerformAttack(att, true, true, true, false, false, false, true);
            } finally {
                this.inRiposte = false;
                this.riposteBonusActive = false;
            }
            const killed = att.IsNull() || !att.IsAlive();
            const didInterrupt = killed || att.IsOutOfGame() || att.IsStunned() || att.IsDisarmed();
            if (didInterrupt) {
                if (!killed) att.Stop();
                if (this.parryWindow > 0) {
                    this.interruptedAttIdx = killed ? 0 : attIdx;
                    this.interruptedUntil = now + this.parryWindow;
                }
            }
        }
    }

    // 4. `item_ot_tw_triumvirate_seal` (Switch-triggered strikes, healing, barrier and enemy penalties)
    @registerAbility("item_ot_tw_triumvirate_seal")
    class item_ot_tw_triumvirate_seal extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_triumvirate_seal_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_triumvirate_seal_passive")
    class modifier_ot_tw_triumvirate_seal_passive extends Tw.OtItemPassiveBase {
        private bonusAllStats = 0;
        private stanceDur = 0;
        private shieldHpPct = 0;
        private debuffRad = 0;
        private debuffDur = 0;
        private maxSwaps = 0;
        private curStance: TriStance = TriStance.NONE;
        private regId = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.bonusAllStats = Tw.ivAllowZero(ab, "bonus_all_stats");
            this.stanceDur = Tw.ivAllowZero(ab, "stance_duration");
            this.shieldHpPct = Tw.ivAllowZero(ab, "dark_elf_shield_hp_pct");
            this.debuffRad = Tw.ivAllowZero(ab, "debuff_radius");
            this.debuffDur = Tw.ivAllowZero(ab, "debuff_duration");
            this.maxSwaps = math.max(0, math.floor(Tw.ivAllowZero(ab, "max_swaps")));
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onOwnerCast, true);
            }
        }
        public resetRoundCombatState(): void {
            if (!Tw.IS_SRV) return;
            this.curStance = TriStance.NONE;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                p.RemoveModifierByName("modifier_ot_tw_triumvirate_stance");
                p.RemoveModifierByName("modifier_ot_tw_triumvirate_shield");
                p.RemoveModifierByName("modifier_ot_tw_triumvirate_mastery");
            }
        }
        OnCreated(params: object): void {
            super.OnCreated(params);
            if (Tw.IS_SRV) {
                this.regId = registerGResettable(this);
            }
        }
        protected onPrimaryStateChanged(_parent: CDOTA_BaseNPC | undefined, isPrim: boolean): void {
            if (Tw.IS_SRV && !isPrim) {
                this.curStance = TriStance.NONE;
            }
        }
        protected override onAfterSiblingPromotion(
            parent: CDOTA_BaseNPC | undefined,
            promoted: Tw.PromoteableItemModifier | undefined,
        ): void {
            if (Tw.IS_SRV && promoted === undefined && parent !== undefined && !parent.IsNull()) {
                parent.RemoveModifierByName("modifier_ot_tw_triumvirate_stance");
                parent.RemoveModifierByName("modifier_ot_tw_triumvirate_shield");
                parent.RemoveModifierByName("modifier_ot_tw_triumvirate_mastery");
            }
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                unregisterGResettable(this.regId);
                this.regId = 0;
            }
            super.OnDestroy();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.triPassFuncs ??= this.mergeTraitDeclaredFuncs([
                ModifierFunction.STATS_STRENGTH_BONUS,
                ModifierFunction.STATS_AGILITY_BONUS,
                ModifierFunction.STATS_INTELLECT_BONUS,
            ]));
        }
        GetModifierBonusStats_Strength(): number {
            return this.isPrimaryFast() ? this.bonusAllStats : 0;
        }
        GetModifierBonusStats_Agility(): number {
            return this.isPrimaryFast() ? this.bonusAllStats : 0;
        }
        GetModifierBonusStats_Intellect(): number {
            return this.isPrimaryFast() ? this.bonusAllStats : 0;
        }
        private findNearestLeaderOrEnemy(p: CDOTA_BaseNPC): CDOTA_BaseNPC | undefined {
            const pPos = p.GetAbsOrigin();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                pPos,
                this.debuffRad,
                M.enemyScratch,
                UnitTargetFlags.NONE,
                FindOrder.CLOSEST,
            );
            let bestLeader: CDOTA_BaseNPC | undefined;
            let bestLeaderD2 = this.debuffRad * this.debuffRad + 1;
            let bestAny: CDOTA_BaseNPC | undefined;
            let bestAnyD2 = bestLeaderD2;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (
                    e === undefined ||
                    e.IsNull() ||
                    !e.IsAlive() ||
                    e.IsInvulnerable() ||
                    e.IsOutOfGame() ||
                    e.IsBuilding() ||
                    e.IsOther()
                ) {
                    continue;
                }
                const ePos = e.GetAbsOrigin();
                const dx = ePos.x - pPos.x;
                const dy = ePos.y - pPos.y;
                const d2 = dx * dx + dy * dy;
                if (Tw.isHeroOrLeaderThreat(e)) {
                    if (d2 < bestLeaderD2) {
                        bestLeaderD2 = d2;
                        bestLeader = e;
                    }
                } else if (d2 < bestAnyD2) {
                    bestAnyD2 = d2;
                    bestAny = e;
                }
            }
            return bestLeader ?? bestAny;
        }
        private onOwnerCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || event === undefined || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            const itemAb = this.GetAbility();
            const castAb = event.ability;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                event.unit !== p ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                p.IsMuted() ||
                itemAb === undefined ||
                itemAb.IsNull() ||
                !Tw.isEquippedItemActiveUnmuted(p, itemAb) ||
                !Tw.isCarrierActiveForHubProc(p) ||
                castAb === undefined ||
                castAb.IsNull() ||
                castAb.IsItem() ||
                castAb.IsPassive() ||
                castAb.IsToggle()
            ) {
                return;
            }
            if (this.curStance !== TriStance.NONE && !p.HasModifier("modifier_ot_tw_triumvirate_stance")) {
                this.curStance = TriStance.NONE;
            }
            const nextStance = classifyTriumvirateStance(castAb);
            if (nextStance === this.curStance || nextStance === TriStance.NONE) {
                return;
            }
            this.curStance = nextStance;
            const stMod = p.AddNewModifier(p, itemAb, "modifier_ot_tw_triumvirate_stance", {
                duration: this.stanceDur,
            });
            if (stMod !== undefined && !stMod.IsNull()) {
                stMod.SetStackCount(nextStance);
            }
            const mastery = p.AddNewModifier(p, itemAb, "modifier_ot_tw_triumvirate_mastery", {});
            let scale = 1;
            if (mastery !== undefined && !mastery.IsNull()) {
                const stacks = math.min(this.maxSwaps, mastery.GetStackCount() + 1);
                if (mastery.GetStackCount() !== stacks) mastery.SetStackCount(stacks);
                scale += stacks * Tw.ivAllowZero(itemAb, "payload_pct_per_swap") * 0.01;
            }
            if (nextStance === TriStance.DARK_ELF) {
                const shAmt = math.max(
                    Tw.ivAllowZero(itemAb, "dark_elf_minimum_shield"),
                    p.GetMaxHealth() * (this.shieldHpPct * 0.01),
                );
                const shMod = p.AddNewModifier(p, itemAb, "modifier_ot_tw_triumvirate_shield", {
                    duration: this.stanceDur,
                }) as TriumvirateShieldHandle | undefined;
                shMod?.setBarrierMax(shAmt * scale);
                const heal = math.max(0, p.GetMaxHealth() - p.GetHealth()) * Tw.ivAllowZero(itemAb, "dark_elf_heal_pct") * 0.01;
                if (heal > 0) healFromEffect(this, p, heal * scale, itemAb);
            }
            const enemyTgt = this.findNearestLeaderOrEnemy(p);
            if (this.debuffDur > 0 && enemyTgt !== undefined && !enemyTgt.IsMagicImmune() && !enemyTgt.IsDebuffImmune()) {
                const drainMod = enemyTgt.AddNewModifier(p, itemAb, "modifier_ot_tw_triumvirate_drain", {
                    duration: Tw.scaleEnemyDebuffDur(p, enemyTgt, this.debuffDur),
                });
                if (drainMod !== undefined && !drainMod.IsNull()) {
                    drainMod.SetStackCount(nextStance);
                }
            }
            if (enemyTgt !== undefined && nextStance !== TriStance.DARK_ELF) {
                const physical = nextStance === TriStance.MINOTAUR;
                const pct = Tw.ivAllowZero(itemAb, physical ? "minotaur_ad_pct" : "dragon_burst_pct");
                const burst = p.GetAverageTrueAttackDamage(enemyTgt) * pct * 0.01 * scale;
                Tw.dealEchoItemDamage(p, enemyTgt, itemAb, burst, physical ? DamageTypes.PHYSICAL : DamageTypes.MAGICAL);
            }
            Tw.playOneShotFollowFx("particles/items4_fx/combo_breaker_buff.vpcf", p, 0.25);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_triumvirate_stance")
    class modifier_ot_tw_triumvirate_stance extends BaseModifier {
        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_triumvirate_seal", "searing_signet");
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_triumvirate_shield")
    class modifier_ot_tw_triumvirate_shield extends UnitAmountModifier {

        IsHidden(): boolean {
            return this.amount <= 0;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_triumvirate_seal", "searing_signet");
        }
        public setBarrierMax(amount: number): void {
            if (!Tw.IS_SRV || amount <= 0) return;
            const next = math.max(this.amount, amount);
            this.setAmount(next, math.max(this.maximumAmount, next));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.triShieldFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT]);
        }
        GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
            const cur = math.max(0, this.amount);
            if (!Tw.IS_SRV) return event?.report_max ? this.maximumAmount : cur;
            if (cur <= 0 || event === undefined) return 0;
            const dmg = event.damage ?? 0;
            if (dmg <= 0) return 0;
            const flags = event.damage_flags ?? 0;
            if ((flags & DamageFlag.HPLOSS) !== 0) return 0;
            const absorbed = math.min(cur, dmg);
            const nextRem = cur - absorbed;
            this.setAmount(nextRem);
            if (nextRem <= 0) {
                this.Destroy();
            }
            return -absorbed;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_triumvirate_drain")
    class modifier_ot_tw_triumvirate_drain extends BaseModifier {
        private drainPct = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_triumvirate_seal", "searing_signet");
        }
        private cacheVals(): void {
            this.drainPct = Tw.ivAllowZero(this.GetAbility(), "debuff_pct");
        }
        OnCreated(): void {
            this.cacheVals();
        }
        OnRefresh(): void {
            this.cacheVals();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.triDrainFuncs ??= [
                ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE,
                ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
                ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
            ]);
        }
        GetModifierBaseDamageOutgoing_Percentage(): number {
            return this.GetStackCount() === TriStance.MINOTAUR ? -this.drainPct : 0;
        }
        GetModifierIncomingDamage_Percentage(): number {
            return this.GetStackCount() === TriStance.DARK_ELF ? this.drainPct : 0;
        }
        GetModifierSpellAmplify_Percentage(): number {
            return this.GetStackCount() === TriStance.DRAGON ? -this.drainPct : 0;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_triumvirate_mastery")
    class modifier_ot_tw_triumvirate_mastery extends BaseModifier {
        IsHidden(): boolean {
            return this.GetStackCount() <= 0;
        }
        IsDebuff(): boolean {
            return false;
        }
        IsPurgable(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_triumvirate_seal", "searing_signet");
        }
    }
}

// ============================================================================
// Group G3: Hand of Midas (`item_ot_tw_hand_of_midas`, < 30 LuaJIT locals)
// ============================================================================

function registerTimewarpedItemsGroupG3(): void {
    const MIDAS_PROTECT_FLAGS =
        Tw.TwUnitFlag.IS_COMMANDER |
        Tw.TwUnitFlag.IS_CAPTAIN |
        Tw.TwUnitFlag.IS_HERO_CREEP |
        Tw.TwUnitFlag.IS_ENEMY_LEADER |
        Tw.TwUnitFlag.PERSISTENT;

    const MIDAS_PROTECT_FLAGS2 =
        MidasFlag2.ENEMY_CM_HERO |
        Tw.TwUnitFlag2.MIRAGE_CLONE |
        Tw.TwUnitFlag2.STRONG_ILLUSION |
        MidasFlag2.SPIRIT_BEAR;

    const MIDAS_GOLD_BLOCKED_FLAGS =
        Tw.TwUnitFlag.BANISHED |
        Tw.TwUnitFlag.PERSISTENT |
        Tw.TwUnitFlag.IS_COMMANDER |
        Tw.TwUnitFlag.OMG_PROXY |
        Tw.TwUnitFlag.COSMETIC_PROP |
        Tw.TwUnitFlag.DEFEATED;

    const MIDAS_GOLD_BLOCKED_FLAGS2 =
        Tw.TwUnitFlag2.STRONG_ILLUSION |
        Tw.TwUnitFlag2.MIRAGE_CLONE |
        MidasFlag2.SPIRIT_BEAR;

    function isInvalidMidasTarget(target: CDOTA_BaseNPC): boolean {
        if (
            target.IsBuilding() ||
            (typeof target.IsTower === "function" && target.IsTower()) ||
            target.IsOther() ||
            (typeof target.IsCourier === "function" && target.IsCourier()) ||
            target.IsInvulnerable() ||
            target.IsOutOfGame() ||
            Tw.isBossConstructTarget(target)
        ) {
            return true;
        }
        if (Tw.IS_SRV) {
            if (
                Tw.hasEntFlag(
                    target,
                    Tw.TwUnitFlag.BANISHED | Tw.TwUnitFlag.OMG_PROXY | Tw.TwUnitFlag.COSMETIC_PROP,
                )
            ) {
                return true;
            }
        }
        return false;
    }

    function isProtectedFromMidasExecute(target: CDOTA_BaseNPC): boolean {
        if (
            target.IsBoss() ||
            target.IsAncient() ||
            Tw.hasEntFlag(target, MIDAS_PROTECT_FLAGS) ||
            Tw.hasEntFlag2(target, MIDAS_PROTECT_FLAGS2) ||
            Tw.isBossConstructTarget(target)
        ) {
            return true;
        }
        if (!Tw.isWeakIllusion(target) && (target.IsHero() || target.IsRealHero() || target.IsConsideredHero())) {
            return true;
        }
        const uName = target.GetUnitName();
        return (
            uName === "npc_dota_hero_target_dummy" ||
            string.find(uName, "npc_ot_u_eb", 1, true)[0] !== undefined
        );
    }

    function isMidasGoldEligible(caster: CDOTA_BaseNPC, target: CDOTA_BaseNPC): boolean {
        if (
            caster.GetTeamNumber() !== DotaTeam.GOODGUYS ||
            !Tw.hasEntFlag(caster, Tw.TwUnitFlag.IS_COMMANDER) ||
            caster.IsIllusion() ||
            caster.IsClone() ||
            caster.IsTempestDouble()
        ) {
            return false;
        }
        if ((globalThis as unknown as { __otCombatActive?: boolean }).__otCombatActive !== true) {
            return false;
        }
        if (
            target.GetTeamNumber() === DotaTeam.GOODGUYS ||
            target.IsSummoned() ||
            target.IsIllusion() ||
            target.IsClone() ||
            target.IsTempestDouble() ||
            target.IsBuilding() ||
            target.IsTower() ||
            target.IsOther() ||
            target.IsCourier() ||
            Tw.isBossConstructTarget(target) ||
            Tw.hasEntFlag(target, MIDAS_GOLD_BLOCKED_FLAGS) ||
            Tw.hasEntFlag2(target, MIDAS_GOLD_BLOCKED_FLAGS2)
        ) {
            return false;
        }
        if (target.GetUnitName() === "npc_dota_hero_target_dummy") {
            return false;
        }
        return !(
            target.HasModifier("modifier_ot_mutator_phantom_visual") ||
            target.HasModifier("modifier_ot_mutator_stand_state") ||
            target.HasModifier("modifier_ot_mirror_tether")
        );
    }

    function awardMidasCombatGold(ab: CDOTABaseAbility, caster: CDOTA_BaseNPC, target: CDOTA_BaseNPC): void {
        const host = Tw.getLazyRuntimeHost();
        if (host === undefined || !host.isCombatActive() || host.isMirageDuelActive()) {
            return;
        }
        const seed = host.runSeed ?? 0;
        const round = host.getRound();
        const cap = getMidasCapState();
        if (cap.seed !== seed || cap.round !== round) {
            cap.seed = seed;
            cap.round = round;
            cap.paid = 0;
        }
        const perCast = math.max(0, math.floor(Tw.ivAllowZero(ab, "transmute_gold")));
        const roundCap = math.max(0, math.floor(Tw.ivAllowZero(ab, "round_gold_cap")));
        const remaining = math.max(0, roundCap - cap.paid);
        const wantGold = math.min(perCast, remaining);
        if (wantGold <= 0) return;
        host.grantGold(wantGold, "midas");
        cap.paid += wantGold;
        const popupTarget = !target.IsNull() ? target : caster;
        showAmount(popupTarget, "gold", wantGold);
    }

    // 5. `item_ot_tw_hand_of_midas` (`迈达斯之手`)
    @registerAbility("item_ot_tw_hand_of_midas")
    class item_ot_tw_hand_of_midas extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_hand_of_midas_passive";
        }
        CastFilterResultTarget(target: CDOTA_BaseNPC): UnitFilterResult {
            if (target === undefined || target.IsNull()) {
                return UnitFilterResult.FAIL_CUSTOM;
            }
            const baseRes = Tw.filterEnemyUnitTarget(this.GetCaster(), target, true);
            if (baseRes !== UnitFilterResult.SUCCESS) {
                return baseRes;
            }
            if (isInvalidMidasTarget(target)) {
                return UnitFilterResult.FAIL_CUSTOM;
            }
            return UnitFilterResult.SUCCESS;
        }
        GetCustomCastErrorTarget(_target: CDOTA_BaseNPC): string {
            return "#dota_hud_error_cant_cast_on_other";
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (
                caster === undefined ||
                caster.IsNull() ||
                target === undefined ||
                target.IsNull() ||
                !target.IsAlive() ||
                isInvalidMidasTarget(target)
            ) {
                return;
            }
            // Spawns vanilla path overridden at build time to #8 Ogre Magi Arcana Midas;
            // VPK KV3 verified CP0 = target (origin), CP1 = caster (path end).
            const fx = ParticleManager.CreateParticle(
                "particles/items2_fx/hand_of_midas.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                target,
            );
            setPfxControlEntHitloc(fx, 0, target);
            setPfxControlEntHitloc(fx, 1, caster);
            ParticleManager.ReleaseParticleIndex(fx);
            Tw.emitItemSound("DOTA_Item.Hand_Of_Midas", target);

            if (target.TriggerSpellAbsorb(this)) {
                return;
            }

            if (caster.IsAlive()) {
                const surgeDur = Tw.ivAllowZero(this, "surge_duration");
                if (surgeDur > 0) {
                    caster.AddNewModifier(caster, this, "modifier_ot_tw_hand_of_midas_surge", {
                        duration: surgeDur,
                    });
                }
            }

            // Credit/escrow combat gold before lethal damage so a killing blow on the final
            // enemy of an escrowed round enters pendingGold before encounter settlement.
            // Zero XP is ever granted (Body Forge is the sole Commander XP source).
            if (isMidasGoldEligible(caster, target)) {
                awardMidasCombatGold(this, caster, target);
            }

            if (isProtectedFromMidasExecute(target)) {
                const rawBase = requireItemBaseValue("item_ot_tw_hand_of_midas", "boss_base_damage");
                const rawPct = requireItemBaseValue("item_ot_tw_hand_of_midas", "boss_max_hp_pct");
                const rawCap = requireItemBaseValue("item_ot_tw_hand_of_midas", "boss_max_hp_cap");
                const hpBonusRaw = target.GetMaxHealth() * (rawPct * 0.01);
                const hpBonus = rawCap > 0 ? math.min(rawCap, hpBonusRaw) : hpBonusRaw;
                const rawTotal = rawBase + math.max(0, hpBonus);
                if (rawTotal > 0) {
                    Tw.dealNoSpellAmpItemDamage(
                        caster,
                        target,
                        this,
                        rawTotal,
                        DamageTypes.PURE,
                        Tw.itemDamageShare("item_ot_tw_hand_of_midas", "boss_base_damage"),
                    );
                }
            } else {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.executePersistentSafeLethalKill(target, caster, this);
                } else {
                    target.Kill(this, caster);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_hand_of_midas_passive")
    class modifier_ot_tw_hand_of_midas_passive extends Tw.OtItemPassiveBase {
        private bonusAs = 0;

        protected cacheSpecials(): void {
            this.bonusAs = Tw.ivAllowZero(this.GetAbility(), "bonus_attack_speed");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.midasPassFuncs ??= this.mergeTraitDeclaredFuncs([
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
            ]));
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return this.bonusAs;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_hand_of_midas_surge")
    class modifier_ot_tw_hand_of_midas_surge extends BaseModifier {
        public asBonus = 0;
        public armorBonus = 0;
        public msPct = 0;
        private regId = 0;

        IsHidden(): boolean {
            return false;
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
            return Tw.resolveItemStemTex("item_ot_tw_hand_of_midas", "hand_of_midas");
        }
        private cacheVals(): void {
            const ab = this.GetAbility();
            if (ab === undefined || ab.IsNull()) return;
            this.asBonus = Tw.ivAllowZero(ab, "surge_attack_speed");
            this.armorBonus = Tw.ivAllowZero(ab, "surge_armor");
            this.msPct = Tw.ivAllowZero(ab, "surge_move_speed_pct");
        }
        public resetRoundCombatState(): void {
            if (Tw.IS_SRV) this.Destroy();
        }
        OnCreated(): void {
            this.cacheVals();
            if (Tw.IS_SRV) {
                this.regId = registerGResettable(this);
            }
        }
        OnRefresh(): void {
            this.cacheVals();
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                unregisterGResettable(this.regId);
                this.regId = 0;
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.midasSurgeFuncs ??= [
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.PHYSICAL_ARMOR_BONUS,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
            ]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return this.asBonus;
        }
        GetModifierPhysicalArmorBonus(): number {
            return this.armorBonus;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.msPct;
        }
    }
}

registerTimewarpedItemsGroupG1();
registerTimewarpedItemsGroupG2();
registerTimewarpedItemsGroupG3();
