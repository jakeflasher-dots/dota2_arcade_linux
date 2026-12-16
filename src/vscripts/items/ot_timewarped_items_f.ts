import { UnitAmountModifier } from "../shared/amount_modifier";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { healthPercent, requireNativeStat, validateProjectedHealth } from "../shared/native_stat";
import { BOOK_SUMMON_BASES } from "../shared/ability_amounts_generated";
import { healFromEffect } from "../shared/health_credit";
import { showAmount } from "../core/overhead_amount";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports) Item Upgrades & New Relics (`Part F`):
 *  - `pak01` Companion Modifiers (`10` via `OtPakItemHookBase` cached item handle):
 *      1. `item_blade_mail` -> `modifier_ot_pak_blade_mail_hook` (`25%` PRD attack parry `-40%` dmg + `125%` AD counter)
 *      2. `item_caduceus` -> `modifier_ot_pak_caduceus_frostbite` (single-target `+5%` Max HP empower)
 *      3. `item_sheepstick` -> `modifier_ot_pak_sheepstick_hex` (`12s` CD passive attack `2.5s` Hex + Break)
 *      4. `item_mjollnir` -> `modifier_ot_pak_mjollnir_burst` (`4`-attack `350u` static discharge + `0.6s` slow)
 *      5. `item_devastator` -> `modifier_ot_pak_parasma_sepsis` (`+8%` main attack damage as magic per target debuff, `0.35s` cache)
 *      6. `item_divine_regalia`, `item_skadi`, `item_silver_edge`, `item_necronomicon_3`, `item_demonicon`
 *  - Custom `item_lua` (`8`):
 *      `item_ot_tw_sphere`, `item_ot_tw_greater_crit`, `item_ot_spoons_stash`, `item_ot_tw_dark_terror`,
 *      `item_ot_tw_devils_bargain_blessing`, `item_ot_tw_combustion`, `item_ot_tw_manta`, `item_ot_tw_starforge`
 */

import { setPfxControlEntHitloc } from "../modifiers/particle_bindings";
import { BaseItem, BaseModifier, registerAbility, registerModifier } from "../lib/dota_ts_adapter";
import * as Tw from "./ot_timewarped_common";
import { bindCarrierModifier, unbindCarrierModifier } from "../shared/client_carrier_modifiers";
import { isBossRelic } from "../shared/boss_relics";
import { ACTIVE_ITEM_SLOTS, ITEM_ATTACH_ORDER } from "../shared/equipment_slots";

const MOD_FILE = "items/ot_timewarped_items_f.lua";

/** Single consolidated module state (`1` LuaJIT upvalue across all hooks, items & modifiers in Part F). */
const M = {
    enemyScratch: [] as CDOTA_BaseNPC[],
    combustionScratchStack: [] as CDOTA_BaseNPC[][],
    combustionDepth: 0,
    whirlwindHeroScratch: [] as CDOTA_BaseNPC[],
    whirlwindCreepScratch: [] as CDOTA_BaseNPC[],
    mantaIllusionsByCaster: {} as Record<number, Tw.MantaIllusionRecord | undefined>,
    sphereAbsorbFrameByEnt: {} as Record<number, number | undefined>,
    sphereAbsorbAbByEnt: {} as Record<number, number | undefined>,
    bladeMailHookFuncs: undefined as ModifierFunction[] | undefined,
    spherePassFuncs: undefined as ModifierFunction[] | undefined,
    caduceusSlowFuncs: undefined as ModifierFunction[] | undefined,
    sheepHexFuncs: undefined as ModifierFunction[] | undefined,
    sheepHexStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    mjollnirSlowFuncs: undefined as ModifierFunction[] | undefined,
    devastatorMresFuncs: undefined as ModifierFunction[] | undefined,
    daedalusPassFuncs: undefined as ModifierFunction[] | undefined,
    whirlwindFuncs: undefined as ModifierFunction[] | undefined,
    timeZoneEffectFuncs: undefined as ModifierFunction[] | undefined,
    devilsBargainFuncs: undefined as ModifierFunction[] | undefined,
    divineRegaliaFuncs: undefined as ModifierFunction[] | undefined,
    skadiHookFuncs: undefined as ModifierFunction[] | undefined,
    skadiFrostFuncs: undefined as ModifierFunction[] | undefined,
    skadiBlastFuncs: undefined as ModifierFunction[] | undefined,
    regaliaStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    silverEdgeHookFuncs: undefined as ModifierFunction[] | undefined,
    silverEdgeVulnFuncs: undefined as ModifierFunction[] | undefined,
    silverEdgeBreakStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    silverEdgeBreakFuncs: undefined as ModifierFunction[] | undefined,
    mantaPassFuncs: undefined as ModifierFunction[] | undefined,
    mantaInvulnStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    starforgePassFuncs: undefined as ModifierFunction[] | undefined,
    starforgeBurnFuncs: undefined as ModifierFunction[] | undefined,
    starforgeSunderFuncs: undefined as ModifierFunction[] | undefined,
    stunnedStateKey: "",
    starforgeStateScratch: {} as Record<string, boolean | undefined>,
    pakHookSpecs: [
        { itemName: "item_blade_mail", modName: "modifier_ot_pak_blade_mail_hook" },
        { itemName: "item_caduceus", modName: "modifier_ot_pak_caduceus_frostbite" },
        { itemName: "item_sheepstick", modName: "modifier_ot_pak_sheepstick_hex" },
        { itemName: "item_mjollnir", modName: "modifier_ot_pak_mjollnir_burst" },
        { itemName: "item_devastator", modName: "modifier_ot_pak_parasma_sepsis" },
        { itemName: "item_divine_regalia", modName: "modifier_ot_pak_divine_regalia_hook" },
        { itemName: "item_skadi", modName: "modifier_ot_pak_skadi_spell_frost" },
        { itemName: "item_silver_edge", modName: "modifier_ot_pak_silver_edge_hook" },
        { itemName: "item_necronomicon_3", modName: "modifier_ot_pak_necro3_scale" },
        { itemName: "item_demonicon", modName: "modifier_ot_pak_demonicon_scale" },
    ] as const,
};

function resolveCarrierCdrMult(unit: CDOTA_BaseNPC | undefined): number {
    if (unit === undefined || unit.IsNull() || typeof unit.GetCooldownReduction !== "function") {
        return 1.0;
    }
    const raw = unit.GetCooldownReduction();
    return typeof raw === "number" ? math.max(0, raw) : 1.0;
}

function applyStarforgeBurnKeepLonger(
    caster: CDOTA_BaseNPC,
    ab: CDOTABaseAbility,
    victim: CDOTA_BaseNPC,
    rawDur: number,
    meteor: boolean,
): void {
    const effDur = Tw.scaleEnemyDebuffDur(caster, victim, rawDur);
    if (effDur <= 0) return;
    const existing = victim.FindModifierByName("modifier_ot_tw_starforge_burn");
    if (existing === undefined || existing.IsNull() || existing.GetRemainingTime() < effDur) {
        victim.AddNewModifier(caster, ab, "modifier_ot_tw_starforge_burn", { duration: effDur });
    }
    // The meteor's status reduction expires independently. Another bash may refresh the shared
    // slow and DoT, but cannot keep the meteor's control amplifier up indefinitely.
    if (meteor) {
        victim.AddNewModifier(caster, ab, "modifier_ot_tw_starforge_meteor_sunder", { duration: effDur });
    }
}

// ============================================================================
// Group F1: `pak01` Companion Modifiers (`5` items via `OtPakItemHookBase`, < 45 LuaJIT locals)
// ============================================================================

function registerTimewarpedItemsGroupF1(): void {
    // 1.24 `item_blade_mail` -> `modifier_ot_pak_blade_mail_hook` (Active 125% reflect via pak01 + 25% PRD attack parry -40% dmg + 125% AD counter)
    @registerModifier(MOD_FILE, "modifier_ot_pak_blade_mail_hook")
    class modifier_ot_pak_blade_mail_hook extends Tw.OtPakItemHookBase {
        private counterChance = 0;
        private counterDmgPct = 0;
        private counterMitigPct = 0;
        private inCounter = false;
        private lastCounterRecord = -1;
        private lastCounterMitig = 0;
        private pendingCounterRecord = -1;
        private pendingCounterAttacker?: CDOTA_BaseNPC;

        protected getPakItemName(): string {
            return "item_blade_mail";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.counterChance = Tw.ivAllowZero(item, "counter_chance");
            this.counterDmgPct = Tw.ivAllowZero(item, "counter_dmg_pct");
            this.counterMitigPct = math.abs(Tw.ivAllowZero(item, "counter_dmg_reduc_pct"));
        }
        protected bindPakHubSubscriptions(p: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(p)) {
                hub.subscribeTarget(p, "ON_ATTACK_LANDED", this, this.onParryAttackLanded, true);
                hub.subscribeTarget(p, "ON_TAKEDAMAGE", this, this.onParryTakeDamage, true);
            }
        }
        OnDestroy(): void {
            this.lastCounterRecord = -1;
            this.lastCounterMitig = 0;
            this.pendingCounterRecord = -1;
            this.pendingCounterAttacker = undefined;
            super.OnDestroy();
        }
        private executeCounterattack(p: CDOTA_BaseNPC, att: CDOTA_BaseNPC, item: CDOTA_Item): void {
            const atkDmg = math.max(0, p.GetAverageTrueAttackDamage(undefined));
            const counterDmg = atkDmg * (this.counterDmgPct * 0.01);
            this.inCounter = true;
            try {
                Tw.emitItemSound("Hero_Axe.CounterHelix", p);
                Tw.playOneShotFollowFx(
                    "particles/econ/items/axe/ti9_jungle_axe/ti9_jungle_axe_attack_blur_counterhelix.vpcf",
                    p,
                    0.15,
                );
                if (counterDmg > 0) {
                    Tw.dealNoSpellAmpItemDamage(
                        p,
                        att,
                        item,
                        counterDmg,
                        DamageTypes.PHYSICAL,
                        Tw.itemDamageShare("item_blade_mail", "counter_dmg_pct"),
                        DamageFlag.NO_SPELL_LIFESTEAL,
                    );
                }
            } finally {
                this.inCounter = false;
            }
        }
        private onParryAttackLanded(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined || this.inCounter || this.counterChance <= 0) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || event.target !== p) return;
            const rec = event.record;
            if (rec !== undefined && rec === this.pendingCounterRecord) {
                this.pendingCounterRecord = -1;
                const att = event.attacker ?? this.pendingCounterAttacker;
                this.pendingCounterAttacker = undefined;
                if (
                    !p.IsAlive() ||
                    Tw.isWeakIllusion(p) ||
                    p.PassivesDisabled() ||
                    att === undefined ||
                    att.IsNull() ||
                    !att.IsAlive() ||
                    att === p ||
                    att.IsBuilding() ||
                    att.IsOther() ||
                    att.GetTeamNumber() === p.GetTeamNumber()
                ) {
                    return;
                }
                const item = this.resolveActivePakItem(p);
                if (item !== undefined) {
                    this.executeCounterattack(p, att, item);
                }
                return;
            }
            if (rec !== undefined && rec === this.lastCounterRecord) return;
            const att = event.attacker;
            if (
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                att === undefined ||
                att.IsNull() ||
                !att.IsAlive() ||
                att === p ||
                att.IsBuilding() ||
                att.IsOther() ||
                att.GetTeamNumber() === p.GetTeamNumber()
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
            if (!Tw.rollPrdPct(this.counterChance, PseudoRandom.CUSTOM_GAME_8, p)) {
                if (rec !== undefined) {
                    this.lastCounterRecord = rec;
                    this.lastCounterMitig = 0;
                }
                return;
            }
            if (rec !== undefined) {
                this.lastCounterRecord = rec;
                this.lastCounterMitig = -this.counterMitigPct;
            }
            this.executeCounterattack(p, att, item);
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.bladeMailHookFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
        }
        GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || event === undefined || this.inCounter || this.counterChance <= 0) {
                return 0;
            }
            const rec = event.record;
            if (rec !== undefined && rec === this.lastCounterRecord) {
                return this.lastCounterMitig;
            }
            const p = this.GetParent();
            const att = event.attacker;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                event.damage_category !== DamageCategory.ATTACK ||
                ((event.damage ?? 0) <= 0 && (event.original_damage ?? 0) <= 0) ||
                att === undefined ||
                att.IsNull() ||
                !att.IsAlive() ||
                att === p ||
                att.IsBuilding() ||
                att.IsOther() ||
                att.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return 0;
            }
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) {
                return 0;
            }
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return 0;
            }
            if (!Tw.rollPrdPct(this.counterChance, PseudoRandom.CUSTOM_GAME_8, p)) {
                if (rec !== undefined) {
                    this.lastCounterRecord = rec;
                    this.lastCounterMitig = 0;
                }
                return 0;
            }
            const mitig = -this.counterMitigPct;
            if (rec !== undefined) {
                this.lastCounterRecord = rec;
                this.lastCounterMitig = mitig;
                this.pendingCounterRecord = rec;
                this.pendingCounterAttacker = att;
            }
            return mitig;
        }
        private onParryTakeDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event === undefined || this.inCounter) return;
            const rec = event.record;
            if (rec === undefined || rec !== this.pendingCounterRecord) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || event.unit !== p) return;
            this.pendingCounterRecord = -1;
            const att = event.attacker ?? this.pendingCounterAttacker;
            this.pendingCounterAttacker = undefined;
            if (
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                att === undefined ||
                att.IsNull() ||
                !att.IsAlive() ||
                att === p ||
                att.IsBuilding() ||
                att.IsOther() ||
                att.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const item = this.resolveActivePakItem(p);
            if (item === undefined) return;
            this.executeCounterattack(p, att, item);
        }
    }

    // 1.2 `item_ot_tw_sphere` (Custom Linken's Sphere with native `AbilityCharges = 3` + +12 All Stats)
    @registerAbility("item_ot_tw_sphere")
    class item_ot_tw_sphere extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_sphere_passive";
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            const target = this.GetCursorTarget();
            if (caster === undefined || caster.IsNull() || target === undefined || target.IsNull() || !target.IsAlive()) {
                return;
            }
            const lv = math.max(0, this.GetLevel() - 1);
            const hasAbilityCharges =
                typeof this.GetMaxAbilityCharges === "function" && this.GetMaxAbilityCharges(lv) > 0;
            if (!hasAbilityCharges && this.GetCurrentCharges() > 0) {
                this.SpendCharge(0.01);
            }
            Tw.emitItemSound("DOTA_Item.LinkensSphere.Target", target);
            target.AddNewModifier(caster, this, "modifier_item_sphere_target", {
                duration: Tw.ivAllowZero(this, "upgrade_absorb_duration"),
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_sphere_passive")
    class modifier_ot_tw_sphere_passive extends Tw.OtItemPassiveBase {
        private bonusAllStats = 0;

        GetPriority(): ModifierPriority {
            return ModifierPriority.SUPER_ULTRA;
        }
        protected cacheSpecials(): void {
            this.bonusAllStats = Tw.ivAllowZero(this.GetAbility(), "bonus_all_stats");
        }
        OnCreated(params: object): void {
            super.OnCreated(params);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const ab = this.GetAbility() as (CDOTA_Item & { __otSphereInit?: boolean }) | undefined;
            if (p === undefined || p.IsNull() || ab === undefined || ab.IsNull()) return;
            const hub = Tw.getItemEventHub();
            const inCombat = hub !== undefined && hub.isUnitInActiveCombat(p);
            if (ab.__otSphereInit !== true || !inCombat) {
                ab.__otSphereInit = true;
                const maxCh = math.max(0, math.floor(Tw.ivAllowZero(ab, "max_charges")));
                const lv = math.max(0, ab.GetLevel() - 1);
                if (typeof ab.GetMaxAbilityCharges === "function" && ab.GetMaxAbilityCharges(lv) > 0) {
                    if (ab.GetCurrentAbilityCharges() < maxCh) {
                        if (typeof ab.RefreshCharges === "function") {
                            ab.RefreshCharges();
                        }
                        ab.SetCurrentAbilityCharges(maxCh);
                    }
                } else if (typeof ab.SetCurrentCharges === "function" && ab.GetCurrentCharges() < maxCh) {
                    ab.SetCurrentCharges(maxCh);
                }
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.spherePassFuncs ??= [
                ModifierFunction.STATS_STRENGTH_BONUS,
                ModifierFunction.STATS_AGILITY_BONUS,
                ModifierFunction.STATS_INTELLECT_BONUS,
                ModifierFunction.ABSORB_SPELL,
            ]);
        }
        GetModifierBonusStats_Strength(): number {
            return this.bonusAllStats;
        }
        GetModifierBonusStats_Agility(): number {
            return this.bonusAllStats;
        }
        GetModifierBonusStats_Intellect(): number {
            return this.bonusAllStats;
        }
        GetAbsorbSpell(event: ModifierAbilityEvent): 0 | 1 {
            if (!Tw.IS_SRV || event === undefined) return 0;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || Tw.isWeakIllusion(p)) return 0;
            const ab = this.GetAbility() as CDOTA_Item | undefined;
            if (ab === undefined || ab.IsNull()) return 0;
            if (!Tw.isEquippedItemActiveUnmuted(p, ab)) return 0;
            const srcAb = event.ability;
            const srcCaster = srcAb !== undefined && !srcAb.IsNull() ? srcAb.GetCaster() : undefined;
            if (srcCaster === undefined || srcCaster.IsNull() || srcCaster.GetTeamNumber() === p.GetTeamNumber()) {
                return 0;
            }
            const pIdx = Tw.uEntIdx(p);
            const srcAbIdx = srcAb !== undefined && !srcAb.IsNull() ? Tw.uEntIdx(srcAb) : -1;
            const frame = GetFrameCount();
            if (
                pIdx >= 0 &&
                M.sphereAbsorbFrameByEnt[pIdx] === frame &&
                M.sphereAbsorbAbByEnt[pIdx] === srcAbIdx
            ) {
                return 0;
            }
            const lv = math.max(0, ab.GetLevel() - 1);
            const hasAbilityCharges =
                typeof ab.GetMaxAbilityCharges === "function" &&
                typeof ab.GetCurrentAbilityCharges === "function" &&
                ab.GetMaxAbilityCharges(lv) > 0;
            if (hasAbilityCharges) {
                const cur = ab.GetCurrentAbilityCharges();
                if (cur <= 0) return 0;
                ab.UseResources(false, false, false, true);
                if (ab.GetCurrentAbilityCharges() >= cur) {
                    ab.SetCurrentAbilityCharges(cur - 1);
                }
            } else {
                if (ab.GetCurrentCharges() <= 0) return 0;
                ab.SpendCharge(0.01);
            }
            if (pIdx >= 0) {
                M.sphereAbsorbFrameByEnt[pIdx] = frame;
                M.sphereAbsorbAbByEnt[pIdx] = srcAbIdx;
            }
            Tw.emitItemSound("DOTA_Item.LinkensSphere.Activate", p);
            Tw.playOneShotFollowFx("particles/items_fx/immunity_sphere.vpcf", p);
            return 1;
        }
    }

    // 1.3 `item_sheepstick` -> `modifier_ot_pak_sheepstick_hex` (12s CD passive attack 2.5s Hex + Break, 100 MS)
    type SheepstickItemState = CDOTA_Item & {
        __otSheepHexReadyAt?: number;
    };

    @registerModifier(MOD_FILE, "modifier_ot_pak_sheepstick_hex")
    class modifier_ot_pak_sheepstick_hex extends Tw.OtPakItemHookBase {
        private hexDur = 0;
        private hexCd = 0;

        protected getPakItemName(): string {
            return "item_sheepstick";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.hexDur = Tw.ivAllowZero(item, "passive_hex_duration");
            this.hexCd = Tw.ivAllowZero(item, "passive_hex_cooldown");
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onSheepstickAttackLanded, true);
        }
        public resetRefreshablePassiveIcd(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const item = this.resolveActivePakItem(p) as SheepstickItemState | undefined;
            if (item !== undefined) {
                item.__otSheepHexReadyAt = 0;
            }
            p.RemoveModifierByName("modifier_ot_tw_sheepstick_hex_cd");
        }
        private onSheepstickAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                params.attacker !== p ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.IsMagicImmune() ||
                tgt.IsDebuffImmune() ||
                tgt.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const item = this.resolveActivePakItem(p) as SheepstickItemState | undefined;
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            const now = GameRules.GetGameTime();
            if (now < (item.__otSheepHexReadyAt ?? 0) || p.HasModifier("modifier_ot_tw_sheepstick_hex_cd")) {
                return;
            }
            const effCd = math.max(0.5, this.hexCd * resolveCarrierCdrMult(p));
            item.__otSheepHexReadyAt = now + effCd;
            p.AddNewModifier(p, item, "modifier_ot_tw_sheepstick_hex_cd", { duration: effCd });
            Tw.emitItemSound("DOTA_Item.Sheepstick.Activate", tgt);
            tgt.AddNewModifier(p, item, "modifier_ot_tw_sheepstick_hex_break", {
                duration: Tw.scaleEnemyDebuffDur(p, tgt, this.hexDur),
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_sheepstick_hex_cd")
    class modifier_ot_tw_sheepstick_hex_cd extends BaseModifier {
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
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_sheepstick", "sheepstick");
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_sheepstick_hex_break")
    class modifier_ot_tw_sheepstick_hex_break extends BaseModifier {
        private hexMs = 0;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        IsPurgeException(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_sheepstick", "sheepstick");
        }
        OnCreated(): void {
            this.hexMs = Tw.ivAllowZero(this.GetAbility(), "passive_hex_movespeed");
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const hexFx = ParticleManager.CreateParticle(
                    "particles/econ/events/winter_major_2017/item_sheepstick_wm07.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                this.AddParticle(hexFx, false, false, -1, false, false);
            }
        }
        OnRefresh(): void {
            this.hexMs = Tw.ivAllowZero(this.GetAbility(), "passive_hex_movespeed");
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.sheepHexStates ??= {
                [ModifierState.HEXED]: true,
                [ModifierState.DISARMED]: true,
                [ModifierState.SILENCED]: true,
                [ModifierState.MUTED]: true,
                [ModifierState.PASSIVES_DISABLED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.sheepHexFuncs ??= [
                ModifierFunction.MODEL_CHANGE,
                ModifierFunction.MOVESPEED_BASE_OVERRIDE,
                ModifierFunction.MOVESPEED_LIMIT,
                ModifierFunction.MOVESPEED_ABSOLUTE,
            ]);
        }
        GetModifierModelChange(): string {
            return "models/props_gameplay/pig.vmdl";
        }
        GetModifierMoveSpeedOverride(): number {
            return this.hexMs;
        }
        GetModifierMoveSpeed_Limit(): number {
            return this.hexMs;
        }
        GetModifierMoveSpeed_Absolute(): number {
            return this.hexMs;
        }
    }

    // Mjollnir's reactive shield and periodic attack burst use separate damage policies.
    @registerModifier(MOD_FILE, "modifier_ot_pak_mjollnir_burst")
    class modifier_ot_pak_mjollnir_burst extends Tw.OtPakItemHookBase {
        private hitCount = 0;
        private reqAttacks = 0;
        private burstRad = 0;
        private burstDmg = 0;
        private slowDur = 0;
        private staticChance = 0;
        private staticStrikes = 0;
        private staticDmg = 0;
        private staticRad = 0;
        private staticCd = 0;
        private staticReadyAt = 0;

        protected getPakItemName(): string {
            return "item_mjollnir";
        }
        GetEffectName(): string {
            return "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_mjollnir_shield_v2.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.reqAttacks = math.floor(Tw.ivAllowZero(item, "burst_attacks"));
            this.burstRad = Tw.ivAllowZero(item, "burst_radius");
            this.burstDmg = Tw.ivBaseNoOverride(item, "burst_damage", 0);
            this.slowDur = Tw.ivAllowZero(item, "burst_slow_duration");
            this.staticChance = Tw.ivAllowZero(item, "static_chance");
            this.staticStrikes = math.floor(Tw.ivAllowZero(item, "static_strikes"));
            this.staticDmg = Tw.ivBaseNoOverride(item, "static_damage", 0);
            this.staticRad = Tw.ivAllowZero(item, "static_radius");
            this.staticCd = Tw.ivAllowZero(item, "static_cooldown");
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onMjollnirAttackLanded, true);
            hub.subscribeTarget(parent, "ON_TAKEDAMAGE", this, this.onMjollnirCarrierDamaged, true);
        }
        OnCreated(params: object): void {
            this.staticReadyAt = 0;
            super.OnCreated(params);
        }
        private onMjollnirCarrierDamaged(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event === undefined || this.staticChance <= 0 || this.staticDmg <= 0 || this.staticStrikes <= 0) return;
            const p = this.GetParent();
            const att = event.attacker;
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK) ||
                event.unit !== p ||
                (event.damage ?? 0) <= 0 ||
                att === undefined ||
                att.IsNull() ||
                att === p ||
                att.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (
                hub !== undefined &&
                (hub.isReflectOrHpLoss(event.damage_flags) || !hub.isUnitInActiveCombat(p, true))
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
            const now = GameRules.GetGameTime();
            if (now < this.staticReadyAt) return;
            if (!Tw.rollPrdPct(this.staticChance, PseudoRandom.CUSTOM_GAME_7, p)) {
                return;
            }

            // Reserve the cooldown before dealing damage to prevent opposing
            // shields from recursively discharging into one another.
            this.staticReadyAt = now + math.max(FrameTime(), this.staticCd);
            const pPos = p.GetAbsOrigin();
            // Damage dispatch is synchronous. An enemy with its own shield
            // can query targets during strikeOne, so keep this result local.
            const enemies = Tw.queryEnemiesSpatialOrFind(p.GetTeamNumber(), pPos, this.staticRad, []);
            let struck = 0;
            const strikeOne = (e: CDOTA_BaseNPC): void => {
                if (e.IsNull() || !e.IsAlive() || e.GetTeamNumber() === p.GetTeamNumber() ||
                    e.IsBuilding() || e.IsOther() || e.IsMagicImmune()) return;
                if (struck === 0 || Tw.allowImpactFx(struck)) {
                    const arcFx = ParticleManager.CreateParticle(
                        "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_maelstrom_v2_item.vpcf",
                        ParticleAttachment.CUSTOMORIGIN,
                        p,
                    );
                    setPfxControlEntHitloc(arcFx, 0, p, pPos);
                    setPfxControlEntHitloc(arcFx, 1, e);
                    ParticleManager.ReleaseParticleIndex(arcFx);
                }
                Tw.dealNoSpellAmpItemDamage(
                    p, e, item, this.staticDmg, DamageTypes.MAGICAL, Tw.itemDamageShare("item_mjollnir", "static_damage"),
                );
                struck += 1;
            };

            if (att.IsAlive() && !att.IsBuilding() && !att.IsOther() && !att.IsMagicImmune()) {
                const aPos = att.GetAbsOrigin();
                const dx = aPos.x - pPos.x;
                const dy = aPos.y - pPos.y;
                if (dx * dx + dy * dy <= this.staticRad * this.staticRad) {
                    strikeOne(att);
                }
            }
            for (let i = 0; i < enemies.length && struck < this.staticStrikes; i++) {
                const e = enemies[i];
                if (e !== undefined && e !== att) {
                    strikeOne(e);
                }
            }
            if (struck > 0) {
                Tw.emitItemSound("Item.Maelstrom.Chain_Lightning.Jump", p);
            } else {
                this.staticReadyAt = now;
            }
        }
        private onMjollnirAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || this.reqAttacks <= 0) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                params.attacker !== p ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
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
            this.hitCount += 1;
            if (this.hitCount < this.reqAttacks) {
                return;
            }
            this.hitCount = 0;

            const tPos = tgt.GetAbsOrigin();
            Tw.emitItemSound("Hero_StormSpirit.Overload", tgt);
            const fx = ParticleManager.CreateParticle(
                "particles/items2_fx/ot_vanilla_stormspirit_overload_discharge.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                tgt,
            );
            ParticleManager.SetParticleControl(fx, 0, tPos);
            ParticleManager.ReleaseParticleIndex(fx);

            const applyBurstToEnemy = (e: CDOTA_BaseNPC): void => {
                if (e.IsNull() || !e.IsAlive() || e.GetTeamNumber() === p.GetTeamNumber() ||
                    e.IsBuilding() || e.IsOther() || e.IsMagicImmune()) return;
                if (!e.IsDebuffImmune() && this.slowDur > 0) {
                    e.AddNewModifier(p, item, "modifier_ot_tw_mjollnir_burst_slow", {
                        duration: Tw.scaleEnemyDebuffDur(p, e, this.slowDur),
                    });
                }
                if (this.burstDmg > 0) {
                    Tw.dealNoSpellAmpItemDamage(
                        p, e, item, this.burstDmg, DamageTypes.MAGICAL, Tw.itemDamageShare("item_mjollnir", "burst_damage"),
                    );
                }
            };

            const enemies = Tw.queryEnemiesSpatialOrFind(p.GetTeamNumber(), tPos, this.burstRad, []);
            let sawPrimary = false;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined) continue;
                if (e === tgt) sawPrimary = true;
                applyBurstToEnemy(e);
            }
            if (!sawPrimary) {
                applyBurstToEnemy(tgt);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_mjollnir_burst_slow")
    class modifier_ot_tw_mjollnir_burst_slow extends BaseModifier {
        private msSlow = 0;
        private asSlow = 0;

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
            return Tw.resolveItemStemTex("item_mjollnir", "mjollnir");
        }
        private cacheBurstSlow(): void {
            const ab = this.GetAbility();
            this.msSlow = math.abs(Tw.ivAllowZero(ab, "burst_ms_slow"));
            this.asSlow = math.abs(Tw.ivAllowZero(ab, "burst_as_slow"));
        }
        OnCreated(): void {
            this.cacheBurstSlow();
        }
        OnRefresh(): void {
            this.cacheBurstSlow();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.mjollnirSlowFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.msSlow;
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return -this.asSlow;
        }
    }

    // 1.9 `item_devastator` -> `modifier_ot_pak_parasma_sepsis` (+8% wearer Main Attack Damage as magic per target debuff + `器威` MR-shred bonus)
    @registerModifier(MOD_FILE, "modifier_ot_pak_parasma_sepsis")
    class modifier_ot_pak_parasma_sepsis extends Tw.OtPakItemHookBase {
        private perDebuffPct = 0;
        private mresShred = 0;
        private nextPierceAt = 0;
        private pierceInterval = 0;
        private mresDur = 0;
        private debuffTargetByEnt: Record<number, CDOTA_BaseNPC | undefined> = {};
        private debuffCountByEnt: Record<number, number | undefined> = {};
        private debuffExpByEnt: Record<number, number | undefined> = {};

        protected getPakItemName(): string {
            return "item_devastator";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.perDebuffPct = Tw.ivAllowZero(item, "debuff_main_dmg_pct");
            this.mresShred = Tw.ivAllowZero(item, "periodic_mres_reduction");
            this.pierceInterval = Tw.ivAllowZero(item, "passive_cooldown");
            this.mresDur = Tw.ivAllowZero(item, "reduction_duration");
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onParasmaAttackLanded, true);
        }
        OnCreated(params: object): void {
            this.debuffTargetByEnt = {};
            this.debuffCountByEnt = {};
            this.debuffExpByEnt = {};
            super.OnCreated(params);
        }
        OnDestroy(): void {
            this.debuffTargetByEnt = {};
            this.debuffCountByEnt = {};
            this.debuffExpByEnt = {};
            super.OnDestroy();
        }
        public resetRefreshablePassiveIcd(): void {
            this.nextPierceAt = 0;
        }
        private applyPiercingStrike(p: CDOTA_BaseNPC, tgt: CDOTA_BaseNPC, item: CDOTA_Item): void {
            const now = GameRules.GetGameTime();
            if (now < this.nextPierceAt || this.mresShred <= 0) return;
            this.nextPierceAt = now + this.pierceInterval * resolveCarrierCdrMult(p);
            if (tgt.IsDebuffImmune()) return;
            // Disable the unconditional Valve shred. Attach it only to the
            // periodic intelligence strike, using the same cooldown setting.
            const owner = Tw.resolveItemPotencyOwner(p) ?? p;
            const debuff = tgt.AddNewModifier(owner, item, "modifier_ot_tw_devastator_mres_bonus", {
                duration: Tw.scaleEnemyDebuffDur(owner, tgt, this.mresDur),
            });
            if (debuff && !debuff.IsNull()) {
                (debuff as UnitAmountModifier).setAmount(this.mresShred);
                const tIdx = Tw.uEntIdx(tgt);
                if (tIdx >= 0) this.debuffExpByEnt[tIdx] = 0;
            }
        }
        private onParasmaAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                params.attacker !== p ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.IsMagicImmune() ||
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
            if (this.perDebuffPct > 0) {
                const mainDmg = Tw.resolveMainWhiteAttackDamage(p);
                if (mainDmg > 0) {
                    const tIdx = Tw.uEntIdx(tgt);
                    const now = GameRules.GetGameTime();
                    const cachedTarget = tIdx >= 0 ? this.debuffTargetByEnt[tIdx] : undefined;
                    let debuffCount: number;
                    if (
                        tIdx >= 0 &&
                        cachedTarget === tgt &&
                        !cachedTarget.IsNull() &&
                        now < (this.debuffExpByEnt[tIdx] ?? 0)
                    ) {
                        debuffCount = this.debuffCountByEnt[tIdx] ?? 0;
                    } else {
                        const mods = tgt.FindAllModifiers();
                        debuffCount = 0;
                        for (let i = 0; i < mods.length; i++) {
                            const m = mods[i];
                            if (m === undefined || m.IsNull() || !m.IsDebuff()) continue;
                            const mName = m.GetName();
                            if (
                                (mName === "modifier_devastator_debuff" &&
                                    tgt.HasModifier("modifier_ot_tw_devastator_mres_bonus")) ||
                                (mName === "modifier_ot_tw_desolator_corrupt_bonus" &&
                                    tgt.HasModifier("modifier_desolator_buff"))
                            ) {
                                continue;
                            }
                            debuffCount += 1;
                        }
                        if (tIdx >= 0) {
                            this.debuffTargetByEnt[tIdx] = tgt;
                            this.debuffCountByEnt[tIdx] = debuffCount;
                            this.debuffExpByEnt[tIdx] = now + 0.35;
                        }
                    }
                    if (debuffCount > 0) {
                        const bonusDmg = debuffCount * (this.perDebuffPct * 0.01) * mainDmg;
                        if (bonusDmg > 0) {
                            Tw.dealSpellAmpItemDamage(p, tgt, item, bonusDmg, DamageTypes.MAGICAL);
                        }
                    }
                }
            }
            if (!tgt.IsNull() && tgt.IsAlive()) {
                this.applyPiercingStrike(p, tgt, item);
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_devastator_mres_bonus")
    class modifier_ot_tw_devastator_mres_bonus extends UnitAmountModifier {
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
            return Tw.resolveItemStemTex("item_devastator", "devastator");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.devastatorMresFuncs ??= [ModifierFunction.MAGICAL_RESISTANCE_BONUS]);
        }
        GetModifierMagicalResistanceBonus(): number {
            return -this.amount;
        }
    }
}
registerTimewarpedItemsGroupF1();

// ============================================================================
// Group F1b: `item_caduceus` (`双极法术赋能` +5% Max HP Empower)
// ============================================================================

function registerTimewarpedItemsGroupF1b(): void {
    @registerModifier(MOD_FILE, "modifier_ot_pak_caduceus_frostbite")
    class modifier_ot_pak_caduceus_frostbite extends Tw.OtPakItemHookBase {
        private enemyCd = 0;
        private enemyBaseDmg = 0;
        private enemyMaxHpPct = 0;
        private slowDur = 0;
        private allyCd = 0;
        private allyBaseHeal = 0;
        private allyMaxHpPct = 0;
        private manaPct = 0;
        private enemyEmpowerReadyAt = 0;
        private allyEmpowerReadyAt = 0;

        protected getPakItemName(): string {
            return "item_caduceus";
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.enemyCd = Tw.ivAllowZero(item, "empower_enemy_cd");
            this.enemyBaseDmg = Tw.ivAllowZero(item, "bonus_spell_damage");
            this.enemyMaxHpPct = Tw.ivAllowZero(item, "enemy_max_hp_dmg_pct");
            this.slowDur = Tw.ivAllowZero(item, "slow_duration");
            this.allyCd = Tw.ivAllowZero(item, "empower_ally_cd");
            this.allyBaseHeal = Tw.ivAllowZero(item, "bonus_heal");
            this.allyMaxHpPct = Tw.ivAllowZero(item, "ally_max_hp_heal_pct");
            this.manaPct = Tw.ivAllowZero(item, "ally_missing_mana_pct");
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onCaduceusAbilityCast, true);
        }
        public resetRefreshablePassiveIcd(): void {
            this.enemyEmpowerReadyAt = 0;
            this.allyEmpowerReadyAt = 0;
        }
        OnCreated(params: object): void {
            this.enemyEmpowerReadyAt = 0;
            this.allyEmpowerReadyAt = 0;
            super.OnCreated(params);
        }
        private playPhylacteryBeam(caster: CDOTA_BaseNPC, tgt: CDOTA_BaseNPC): void {
            const beamFx = ParticleManager.CreateParticle(
                "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_phylactery_v2.vpcf",
                ParticleAttachment.POINT_FOLLOW,
                caster,
            );
            setPfxControlEntHitloc(beamFx, 0, caster);
            setPfxControlEntHitloc(beamFx, 1, tgt);
            ParticleManager.ReleaseParticleIndex(beamFx);
        }
        private onCaduceusAbilityCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                params.unit !== p ||
                Tw.isWeakIllusion(p) ||
                p.IsMuted() ||
                p.PassivesDisabled() ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
            ) {
                return;
            }
            const tgt = Tw.resolveItemCastTarget(params);
            if (tgt === undefined) return;
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            const now = GameRules.GetGameTime();

            if (tgt.GetTeamNumber() !== p.GetTeamNumber()) {
                if (now < this.enemyEmpowerReadyAt || tgt.IsInvulnerable() || tgt.IsMagicImmune()) {
                    return;
                }
                if (!Tw.isCarrierActiveForHubProc(p, tgt)) return;
                this.enemyEmpowerReadyAt = now + math.max(0.5, this.enemyCd * resolveCarrierCdrMult(p));
                this.playPhylacteryBeam(p, tgt);
                Tw.emitItemSound("Item.Phylactery.Target", tgt);
                if (!tgt.IsDebuffImmune() && this.slowDur > 0) {
                    tgt.AddNewModifier(p, item, "modifier_ot_caduceus_empower_slow", {
                        duration: Tw.scaleEnemyDebuffDur(p, tgt, this.slowDur),
                    });
                }
                if (this.enemyBaseDmg > 0) {
                    Tw.dealSpellAmpItemDamage(p, tgt, item, this.enemyBaseDmg, DamageTypes.MAGICAL);
                }
                const pctDmg = !tgt.IsNull() && tgt.IsAlive() ? tgt.GetMaxHealth() * (this.enemyMaxHpPct * 0.01) : 0;
                if (pctDmg > 0) {
                    Tw.dealNoSpellAmpItemDamage(p, tgt, item, pctDmg, DamageTypes.MAGICAL, Tw.itemDamageShare("item_caduceus", "enemy_max_hp_dmg_pct"));
                }
            } else {
                if (now < this.allyEmpowerReadyAt) return;
                this.allyEmpowerReadyAt = now + math.max(0.5, this.allyCd * resolveCarrierCdrMult(p));
                this.playPhylacteryBeam(p, tgt);
                Tw.emitItemSound("Item.Phylactery.Target", tgt);
                if (this.manaPct > 0) tgt.GiveMana(math.max(0, tgt.GetMaxMana() - tgt.GetMana()) * this.manaPct * 0.01);
                const healAmt = this.allyBaseHeal + tgt.GetMaxHealth() * (this.allyMaxHpPct * 0.01);
                if (healAmt > 0) {
                    const before = tgt.GetHealth();
                    healFromEffect(this, tgt, healAmt, item, before);
                    if (!tgt.IsNull()) showAmount(tgt, "heal", tgt.GetHealth() - before);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_caduceus_empower_slow")
    class modifier_ot_caduceus_empower_slow extends BaseModifier {
        private slowPct = 0;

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
            return Tw.resolveItemStemTex("item_caduceus", "caduceus");
        }
        OnCreated(): void {
            this.slowPct = math.abs(Tw.ivAllowZero(this.GetAbility(), "slow"));
        }
        OnRefresh(): void {
            this.slowPct = math.abs(Tw.ivAllowZero(this.GetAbility(), "slow"));
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.caduceusSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.slowPct;
        }
    }

}
registerTimewarpedItemsGroupF1b();

// ============================================================================
// Group F2: Custom `item_lua` Items (`5` items, < 45 LuaJIT locals)
// ============================================================================

function resolveBonusAttackRangeSafe(u: CDOTA_BaseNPC | undefined): number {
    if (u === undefined || u.IsNull() || typeof u.Script_GetAttackRange !== "function") {
        return 0;
    }
    const curRange = u.Script_GetAttackRange();
    if (typeof u.GetBaseAttackRange === "function") {
        return math.max(0, curRange - u.GetBaseAttackRange());
    }
    const estBase = typeof u.IsRangedAttacker === "function" && u.IsRangedAttacker() ? 550 : 150;
    return math.max(0, curRange - estBase);
}

function registerTimewarpedItemsGroupF2(): void {
    // 1.11 `item_ot_tw_greater_crit` (Daedalus 32%/235% Crit + Active Whirlwind 15 shots/s, +1s on kill)
    @registerAbility("item_ot_tw_greater_crit")
    class item_ot_tw_greater_crit extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_greater_crit_passive";
        }
        GetAOERadius(): number {
            return Tw.ivAllowZero(this, "whirlwind_radius") + resolveBonusAttackRangeSafe(this.GetCaster());
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
            Tw.emitItemSound("Ability.Focusfire", caster);
            caster.AddNewModifier(caster, this, "modifier_ot_tw_daedalus_whirlwind", {
                duration: Tw.ivAllowZero(this, "whirlwind_duration"),
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_greater_crit_passive")
    class modifier_ot_tw_greater_crit_passive extends Tw.OtItemPassiveBase {
        private critChance = 0;
        private critMult = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.critChance = Tw.ivAllowZero(ab, "crit_chance");
            this.critMult = Tw.ivAllowZero(ab, "crit_multiplier");
        }
        protected onAfterSiblingPromotion(
            p: CDOTA_BaseNPC | undefined,
            promoted: Tw.PromoteableItemModifier | undefined,
        ): void {
            if (Tw.IS_SRV && promoted === undefined && p !== undefined && !p.IsNull()) {
                p.RemoveModifierByName("modifier_ot_tw_daedalus_whirlwind");
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.daedalusPassFuncs ??= [ModifierFunction.PREATTACK_CRITICALSTRIKE]);
        }
        GetModifierPreAttack_CriticalStrike(): number {
            if (!Tw.IS_SRV) return 0;
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || p.PassivesDisabled()) return 0;
            return Tw.rollPrdPct(this.critChance, PseudoRandom.CUSTOM_GAME_3, p) ? this.critMult : 0;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_daedalus_whirlwind")
    class modifier_ot_tw_daedalus_whirlwind extends BaseModifier {
        private baseRad = 0;
        private dmgDeltaPct = 0;
        private aps = 0;
        private shotSpacing = 0;
        private killExtSec = 0;
        private shotSeq = 0;
        private lastHitShot: Record<number, number | undefined> = {};
        private whirlwindRecords: Record<number, true | undefined> = {};
        private inWhirlwindShot = false;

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
            return Tw.resolveItemStemTex("item_ot_tw_greater_crit", "greater_crit");
        }
        GetEffectName(): string {
            return "particles/units/heroes/hero_windrunner/windrunner_windrun_whirlwind.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private syncWhirlwindParams(resetSeq: boolean): void {
            const ab = this.GetAbility();
            this.baseRad = Tw.ivAllowZero(ab, "whirlwind_radius");
            this.dmgDeltaPct = Tw.ivAllowZero(ab, "whirlwind_dmg_pct") - 100;
            this.aps = Tw.ivAllowZero(ab, "whirlwind_aps");
            this.shotSpacing = math.max(1, math.floor(Tw.ivAllowZero(ab, "whirlwind_shot_threshold")));
            this.killExtSec = Tw.ivAllowZero(ab, "whirlwind_kill_ext");
            if (resetSeq) {
                this.shotSeq = 0;
                this.lastHitShot = {};
                this.whirlwindRecords = {};
                this.inWhirlwindShot = false;
            }
            if (Tw.IS_SRV) {
                const p = this.GetParent();
                if (p !== undefined && !p.IsNull() && !Tw.isWeakIllusion(p)) {
                    Tw.getItemEventHub()?.subscribeAnyDeath(p, this, this.onWhirlwindAnyDeath);
                }
                this.StartIntervalThink(this.aps > 0 ? math.max(FrameTime(), 1 / this.aps) : -1);
            }
        }
        OnCreated(): void {
            this.syncWhirlwindParams(true);
        }
        OnRefresh(): void {
            this.syncWhirlwindParams(false);
        }
        OnDestroy(): void {
            this.inWhirlwindShot = false;
            this.whirlwindRecords = {};
            if (Tw.IS_SRV) {
                Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
            }
        }
        private onWhirlwindAnyDeath(deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined): void {
            if (!Tw.IS_SRV || this.killExtSec <= 0) return;
            const p = this.GetParent();
            if (p === undefined || !Tw.isKillCreditedToCarrier(p, deadUnit, killer)) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(p)) return;
            const rem = math.max(0, this.GetRemainingTime());
            if (rem > 0) {
                this.SetDuration(rem + this.killExtSec, true);
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                p.IsStunned() ||
                p.IsHexed() ||
                p.IsDisarmed() ||
                p.IsOutOfGame() ||
                Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
            ) {
                return;
            }
            const bonusAtkRange = resolveBonusAttackRangeSafe(p);
            const effRad = this.baseRad + bonusAtkRange;
            const pOrig = p.GetAbsOrigin();
            const enemies = Tw.queryEnemiesSpatialOrFind(
                p.GetTeamNumber(),
                pOrig,
                effRad,
                M.enemyScratch,
                UnitTargetFlags.FOW_VISIBLE + UnitTargetFlags.NO_INVIS,
                FindOrder.ANY,
            );
            if (enemies.length === 0) return;

            this.shotSeq += 1;
            const curShot = this.shotSeq;
            const spacing = this.shotSpacing;
            const heroCands = M.whirlwindHeroScratch;
            const creepCands = M.whirlwindCreepScratch;
            heroCands.length = 0;
            creepCands.length = 0;

            let anyAttackable = false;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                const eIdx = Tw.uEntIdx(e);
                if (
                    e === undefined ||
                    e.IsNull() ||
                    !e.IsAlive() ||
                    eIdx < 0 ||
                    e.IsBuilding() ||
                    e.IsOther() ||
                    e.IsAttackImmune() ||
                    e.IsInvulnerable() ||
                    e.IsInvisible() ||
                    !p.CanEntityBeSeenByMyTeam(e)
                ) {
                    continue;
                }
                anyAttackable = true;
                if (curShot - (this.lastHitShot[eIdx] ?? -100) >= spacing) {
                    if (Tw.isHeroOrLeaderThreat(e)) {
                        heroCands.push(e);
                    } else {
                        creepCands.push(e);
                    }
                }
            }

            if (!anyAttackable) {
                this.shotSeq -= 1;
                return;
            }

            const pool = heroCands.length > 0 ? heroCands : creepCands;
            if (pool.length === 0) {
                return;
            }
            const chosen = pool.length === 1 ? pool[0] : pool[RandomInt(0, pool.length - 1)];
            heroCands.length = 0;
            creepCands.length = 0;

            const chosenIdx = Tw.uEntIdx(chosen);
            if (chosenIdx >= 0) {
                this.lastHitShot[chosenIdx] = curShot;
            }
            this.inWhirlwindShot = true;
            try {
                p.PerformAttack(chosen, true, true, true, false, true, false, false);
            } finally {
                this.inWhirlwindShot = false;
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.whirlwindFuncs ??= [
                ModifierFunction.DAMAGEOUTGOING_PERCENTAGE,
                ModifierFunction.ON_ATTACK_RECORD,
                ModifierFunction.ON_ATTACK_RECORD_DESTROY,
            ]);
        }
        OnAttackRecord(event: ModifierAttackEvent): void {
            if (
                Tw.IS_SRV &&
                this.inWhirlwindShot &&
                event !== undefined &&
                event.record !== undefined &&
                event.attacker === this.GetParent()
            ) {
                this.whirlwindRecords[event.record] = true;
            }
        }
        OnAttackRecordDestroy(event: ModifierAttackEvent): void {
            if (Tw.IS_SRV && event !== undefined && event.record !== undefined) {
                this.whirlwindRecords[event.record] = undefined;
            }
        }
        GetModifierDamageOutgoing_Percentage(event?: ModifierAttackEvent): number {
            if (!Tw.IS_SRV) return 0;
            if (
                this.inWhirlwindShot ||
                (event !== undefined && event.record !== undefined && this.whirlwindRecords[event.record] === true)
            ) {
                return this.dmgDeltaPct;
            }
            return 0;
        }
    }

    // 2.0 `item_ot_spoons_stash` (Spoon's Stash pairs one backpack active with one other active)
    @registerAbility("item_ot_spoons_stash")
    class item_ot_spoons_stash extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_item_spoons_stash";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_item_spoons_stash")
    class modifier_ot_item_spoons_stash extends Tw.OtItemPassiveBase {
        private supplyWindow = 0;
        private supplyHpFrac = 0;
        private supplyManaFrac = 0;
        private firstName = "";
        private firstBackpack = false;
        private pairExpires = 0;
        private pairEpoch = -1;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.supplyWindow = Tw.ivAllowZero(ab, "supply_window");
            this.supplyHpFrac = Tw.ivAllowZero(ab, "supply_hp_pct") * 0.01;
            this.supplyManaFrac = Tw.ivAllowZero(ab, "supply_mana_pct") * 0.01;
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeTarget(parent, "ON_DEATH", this, this.clearSupplyPair);
                hub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onSupplyCast);
            }
        }
        private onSupplyCast(event: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || !this.isPrimaryFast()) return;
            const cast = event.ability as CDOTA_Item | undefined;
            if (!cast || cast.IsNull() || !cast.IsItem() || cast.IsPassive() || cast.IsToggle()) return;
            const p = this.GetParent();
            const source = this.GetAbility();
            if (event.unit !== p || !p.IsAlive() || p.PassivesDisabled() || !Tw.isEquippedItemActiveUnmuted(p, source)) return;
            let slot = -1;
            if (typeof cast.GetItemSlot === "function") {
                slot = cast.GetItemSlot();
            } else {
                for (const s of ACTIVE_ITEM_SLOTS) {
                    if (p.GetItemInSlot(s) === cast) { slot = s; break; }
                }
            }
            if (slot < 0 || (slot > 8 && slot !== 15 && slot !== 16)) return;
            const backpack = slot >= 6 && slot <= 8;
            const name = cast.GetAbilityName();
            const now = GameRules.GetGameTime();
            const epoch = Tw.itemRoundEpoch();
            if (this.pairEpoch !== epoch || now > this.pairExpires || this.firstName === "" ||
                this.firstBackpack === backpack || this.firstName === name) {
                this.firstName = name;
                this.firstBackpack = backpack;
                this.pairExpires = now + this.supplyWindow;
                this.pairEpoch = epoch;
                return;
            }
            // Consume both casts before healing. A third cast starts a new pair.
            this.firstName = "";
            const hp = (p.GetMaxHealth() - p.GetHealth()) * this.supplyHpFrac;
            const mana = (p.GetMaxMana() - p.GetMana()) * this.supplyManaFrac;
            if (hp > 0) healFromEffect(this, p, hp, source);
            if (mana > 0) p.GiveMana(mana);
            if (hp > 0 || mana > 0) Tw.playOneShotFollowFx("particles/items_fx/arcane_boots_recipient.vpcf", p, 0.3);
        }
        private clearSupplyPair(): void {
            this.firstName = "";
        }
        IsHidden(): boolean {
            return !this.isPrimaryFast();
        }
        IsBuff(): boolean {
            return true;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_spoons_stash", "foragers_kit");
        }
    }

    // 2.1 `item_ot_tw_dark_terror` (Dark Terror: Active Point-Target Time Zone Field)
    @registerAbility("item_ot_tw_dark_terror")
    class item_ot_tw_dark_terror extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_dark_terror_passive";
        }
        GetAOERadius(): number {
            return Tw.resolveUnitEffectiveRadius(this.GetCaster(), Tw.ivAllowZero(this, "radius"));
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const pt = this.GetCursorPosition();
            const dur = Tw.ivAllowZero(this, "duration");
            CreateModifierThinker(
                caster,
                this,
                "modifier_ot_tw_time_zone_thinker",
                { duration: dur },
                pt,
                caster.GetTeamNumber(),
                false,
            );
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_dark_terror_passive")
    class modifier_ot_tw_dark_terror_passive extends Tw.OtItemPassiveBase {}

    @registerModifier(MOD_FILE, "modifier_ot_tw_time_zone_thinker")
    class modifier_ot_tw_time_zone_thinker extends BaseModifier {
        private zoneRadius = 0;
        private auraLinger = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(): void {
            const ab = this.GetAbility();
            const baseRad = Tw.ivAllowZero(ab, "radius");
            this.zoneRadius = Tw.IS_SRV ? Tw.resolveUnitEffectiveRadius(this.GetCaster(), baseRad) : baseRad;
            this.auraLinger = Tw.ivAllowZero(ab, "aura_linger");
            if (!Tw.IS_SRV) return;
            const thinker = this.GetParent();
            if (thinker === undefined || thinker.IsNull()) return;
            const origin = thinker.GetAbsOrigin();
            const r = this.zoneRadius;
            Tw.emitItemSound("Hero_FacelessVoid.Chronosphere", thinker);
            const fx = ParticleManager.CreateParticle(
                "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_chronosphere_no_sphere_v1.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(fx, 0, origin);
            ParticleManager.SetParticleControl(fx, 1, Vector(r, r, r));
            this.AddParticle(fx, true, false, -1, false, false);
            AddFOWViewer(thinker.GetTeamNumber(), origin, r, math.max(0.5, this.GetDuration()), false);
            const seconds = this.GetDuration() * Tw.ivAllowZero(this.GetAbility(), "ally_cdr_accel_pct") * 0.01;
            if (seconds <= 0) return;
            const allies = FindUnitsInRadius(thinker.GetTeamNumber(), origin, undefined, r, UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO, UnitTargetFlags.NONE, FindOrder.ANY, false);
            for (const ally of allies) {
                if (!Tw.isEligibleCombatRecipient(ally) || ally.IsIllusion()) continue;
                for (let slot = 0; slot < ally.GetAbilityCount(); slot++) {
                    const spell = ally.GetAbilityByIndex(slot);
                    if (spell === undefined || spell.IsNull() || spell.IsPassive() || spell.IsHidden() || spell.IsItem()) continue;
                    const lv = math.max(0, spell.GetLevel() - 1);
                    if (typeof spell.GetMaxAbilityCharges === "function" && spell.GetMaxAbilityCharges(lv) > 0) continue;
                    const left = spell.GetCooldownTimeRemaining();
                    if (left <= 0) continue;
                    spell.EndCooldown();
                    if (left > seconds) spell.StartCooldown(left - seconds);
                }
            }
        }
        OnRefresh(): void {
            const ab = this.GetAbility();
            const baseRad = Tw.ivAllowZero(ab, "radius");
            this.zoneRadius = Tw.IS_SRV ? Tw.resolveUnitEffectiveRadius(this.GetCaster(), baseRad) : baseRad;
            this.auraLinger = Tw.ivAllowZero(ab, "aura_linger");
        }
        IsAura(): boolean {
            return true;
        }
        GetAuraRadius(): number {
            return this.zoneRadius;
        }
        GetAuraSearchTeam(): UnitTargetTeam {
            return UnitTargetTeam.ENEMY;
        }
        GetAuraSearchType(): UnitTargetType {
            return UnitTargetType.HERO + UnitTargetType.BASIC;
        }
        GetAuraSearchFlags(): UnitTargetFlags {
            return UnitTargetFlags.MAGIC_IMMUNE_ENEMIES;
        }
        GetAuraDuration(): number {
            return this.auraLinger;
        }
        GetModifierAura(): string {
            return "modifier_ot_tw_time_zone_effect";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_time_zone_effect")
    class modifier_ot_tw_time_zone_effect extends BaseModifier {
        private msPct = 0;
        private atkSpeed = 0;
        private castSpeedPct = 0;
        private turnRatePct = 0;
        private projSpeedPct = 0;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_ot_tw_dark_terror", "world_chasm_artifact");
        }
        private cacheTimeZoneEffect(): void {
            const ab = this.GetAbility();
            this.msPct = Tw.ivAllowZero(ab, "enemy_move_speed_pct");
            this.atkSpeed = Tw.ivAllowZero(ab, "enemy_attack_speed");
            this.castSpeedPct = Tw.ivAllowZero(ab, "enemy_cast_speed_pct");
            this.turnRatePct = Tw.ivAllowZero(ab, "enemy_turn_rate_pct");
            this.projSpeedPct = Tw.ivAllowZero(ab, "enemy_proj_speed_pct");
        }
        OnCreated(): void {
            this.cacheTimeZoneEffect();
        }
        OnRefresh(): void {
            this.cacheTimeZoneEffect();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.timeZoneEffectFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.CASTTIME_PERCENTAGE,
                ModifierFunction.TURN_RATE_PERCENTAGE,
                ModifierFunction.PROJECTILE_SPEED_BONUS_PERCENTAGE,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.msPct;
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return this.atkSpeed;
        }
        GetModifierPercentageCasttime(): number {
            return this.castSpeedPct;
        }
        GetModifierTurnRate_Percentage(): number {
            return this.turnRatePct;
        }
        GetModifierProjectileSpeedBonusPercentage(): number {
            return this.projSpeedPct;
        }
    }

    // 2.2 `item_ot_tw_devils_bargain_blessing` (Consumed Blessing: 100% [F4] Sell-Back + +12% Combat Incoming Damage)
    @registerAbility("item_ot_tw_devils_bargain_blessing")
    class item_ot_tw_devils_bargain_blessing extends BaseItem {}

    @registerModifier(MOD_FILE, "modifier_ot_tw_devils_bargain_blessing")
    class modifier_ot_tw_devils_bargain_blessing extends BaseModifier {
        private penaltyPct = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_devils_bargain_blessing", "red_ledger");
        }
        private refreshPenalty(): void {
            this.penaltyPct = Tw.scaledItemValue(
                this.GetParent(), "item_ot_tw_devils_bargain_blessing", "incoming_damage_penalty_pct",
            );
        }
        OnCreated(): void {
            this.refreshPenalty();
        }
        OnRefresh(): void {
            this.refreshPenalty();
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.devilsBargainFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
        }
        GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
            if (!Tw.IS_SRV || event === undefined) {
                return this.penaltyPct;
            }
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || Tw.hasEntFlag(p, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)) {
                return 0;
            }
            return this.penaltyPct;
        }
    }

    // 2.3 `item_ot_tw_combustion` (Combustion: >=175 dmg instances overheat victim & splash 75*procs to nearby enemies)
    @registerAbility("item_ot_tw_combustion")
    class item_ot_tw_combustion extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_combustion_passive";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_combustion_passive")
    class modifier_ot_tw_combustion_passive extends Tw.OtItemPassiveBase {
        private inCombustionProc = false;
        private heatThreshold = 1;
        private soloShare = 0;
        private baseEffectRad = 0;
        private dmgThreshold = 0;
        private dmgPerProc = 0;
        private debuffDur = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.baseEffectRad = Tw.ivAllowZero(ab, "effect_radius");
            this.heatThreshold = math.max(1, Tw.ivAllowZero(ab, "heat_threshold"));
            this.soloShare = Tw.ivAllowZero(ab, "solo_pool_pct") * 0.01;
            this.dmgThreshold = Tw.ivAllowZero(ab, "damage_threshold");
            this.dmgPerProc = Tw.ivAllowZero(ab, "damage_per_proc");
            this.debuffDur = Tw.ivAllowZero(ab, "debuff_duration");
            if (Tw.IS_SRV && this.isPrimaryFast()) {
                const p = this.GetParent();
                const hub = Tw.getItemEventHub();
                if (p !== undefined && !p.IsNull() && !Tw.isWeakIllusion(p) && hub !== undefined) {
                    hub.subscribeSource(
                        p,
                        "ON_TAKEDAMAGE",
                        this,
                        this.onCombustionDealDamage,
                        true,
                        this.dmgThreshold < hub.damageEventThreshold,
                    );
                }
            }
        }
        protected bindPrimaryHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            if (!Tw.isWeakIllusion(parent)) {
                hub.subscribeSource(parent, "ON_TAKEDAMAGE", this, this.onCombustionDealDamage,
                    true, this.dmgThreshold < hub.damageEventThreshold);
            }
        }
        private onCombustionDealDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event === undefined || this.inCombustionProc || !this.isPrimaryFast()) return;
            const p = this.GetParent();
            const victim = event.unit;
            const dmg = event.damage ?? 0;
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                event.attacker !== p ||
                victim === undefined ||
                victim.IsNull() ||
                victim === p ||
                victim.IsBuilding() ||
                victim.IsOther() ||
                victim.GetTeamNumber() === p.GetTeamNumber() ||
                this.dmgThreshold <= 0 || dmg < this.dmgThreshold ||
                !Tw.isCarrierActiveForHubProc(p, victim)
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && hub.isReflectOrHpLoss(event.damage_flags)) {
                return;
            }
            const procs = math.floor(dmg / this.dmgThreshold);
            if (procs < 1) return;
            const ab = this.GetAbility();
            if (event.inflictor === ab || !Tw.isEquippedItemActiveUnmuted(p, ab)) return;
            const vPos = victim.GetAbsOrigin();
            let ignited = false;
            let procsToPay = procs;
            if (victim.IsAlive() && !victim.IsDebuffImmune() && this.debuffDur > 0) {
                const overheat = victim.AddNewModifier(p, ab, "modifier_ot_tw_combustion_overheat", {
                    duration: Tw.scaleEnemyDebuffDur(p, victim, this.debuffDur),
                });
                if (overheat !== undefined && !overheat.IsNull()) {
                    // A very large hit makes one area query. Each full group of heat
                    // counts towards the same packet, never a recursive explosion.
                    const total = math.max(0, overheat.GetStackCount()) + procs;
                    if (total < this.heatThreshold) {
                        overheat.SetStackCount(total);
                        return;
                    }
                    overheat.SetStackCount(0);
                    overheat.Destroy();
                    ignited = true;
                    procsToPay = total;
                }
            }

            Tw.emitItemSound("Ability.LightStrikeArray", victim);
            const fx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_lina/lina_overheat_explosion.vpcf",
                victim.IsAlive() ? ParticleAttachment.ABSORIGIN_FOLLOW : ParticleAttachment.WORLDORIGIN,
                victim.IsAlive() ? victim : undefined,
            );
            ParticleManager.SetParticleControl(fx, 0, vPos);
            ParticleManager.ReleaseParticleIndex(fx);

            const splashDmg = procsToPay * this.dmgPerProc;
            const effRad = Tw.resolveUnitEffectiveRadius(p, this.baseEffectRad);
            if (splashDmg <= 0 || effRad <= 0) return;

            const depth = M.combustionDepth;
            if (depth >= 8) return;
            let scratch = M.combustionScratchStack[depth];
            if (scratch === undefined) {
                scratch = [];
                M.combustionScratchStack[depth] = scratch;
            }
            M.combustionDepth = depth + 1;
            this.inCombustionProc = true;
            try {
                const nearby = Tw.queryEnemiesSpatialOrFind(p.GetTeamNumber(), vPos, effRad, scratch);
                let spread = false;
                for (let i = 0; i < nearby.length; i++) {
                    const other = nearby[i];
                    if (
                        other !== undefined &&
                        other !== victim &&
                        !other.IsNull() &&
                        other.IsAlive() &&
                        !other.IsBuilding() &&
                        !other.IsOther() &&
                        !other.IsMagicImmune()
                    ) {
                        spread = true;
                        Tw.dealNoSpellAmpItemDamage(p, other, ab, splashDmg);
                    }
                }
                if (ignited && !spread && victim.IsAlive() && !victim.IsMagicImmune()) {
                    Tw.dealNoSpellAmpItemDamage(p, victim, ab, splashDmg + p.GetMaxMana() * this.soloShare);
                }
            } finally {
                scratch.length = 0;
                this.inCombustionProc = false;
                M.combustionDepth = depth;
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_combustion_overheat")
    class modifier_ot_tw_combustion_overheat extends BaseModifier {
        private epoch = -1;
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            this.epoch = Tw.itemRoundEpoch();
        }
        OnRefresh(): void {
            if (Tw.IS_SRV && this.epoch !== Tw.itemRoundEpoch()) {
                this.epoch = Tw.itemRoundEpoch();
                this.SetStackCount(0);
            }
        }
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
            return Tw.resolveItemStemTex("item_ot_tw_combustion", "searing_signet");
        }
    }
}
registerTimewarpedItemsGroupF2();

// ============================================================================
// Group F3: Additional `pak01` Companion Modifiers (`5` items, < 45 LuaJIT locals)
// ============================================================================

function registerTimewarpedItemsGroupF3(): void {
    // Regalia keeps its break protection and trades safety against basic attacks for all damage.
    @registerModifier(MOD_FILE, "modifier_ot_pak_divine_regalia_hook")
    class modifier_ot_pak_divine_regalia_hook extends Tw.OtPakItemHookBase {
        private invulnDelta = -8;
        private exposed = 0;

        protected getPakItemName(): string {
            return "item_divine_regalia";
        }
        GetPriority(): ModifierPriority {
            return ModifierPriority.SUPER_ULTRA;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.regaliaStates ??= {
                [ModifierState.PASSIVES_DISABLED]: false,
            });
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            const fullPct = Tw.ivAllowZero(item, "outgoing_damage");
            const invulnPct = Tw.ivAllowZero(item, "outgoing_damage_invulnerable");
            this.invulnDelta = invulnPct - fullPct;
            this.exposed = Tw.ivAllowZero(item, "attack_exposure_pct");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.divineRegaliaFuncs ??= [
                ModifierFunction.TOTALDAMAGEOUTGOING_PERCENTAGE,
                ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
            ]);
        }
        GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent): number {
            return event?.damage_category === DamageCategory.ATTACK ? this.exposed : 0;
        }
        GetModifierTotalDamageOutgoing_Percentage(): number {
            const p = this.GetParent();
            if (p === undefined || p.IsNull() || !p.IsInvulnerable()) {
                return 0;
            }
            return this.invulnDelta;
        }
    }

    // 1.1 `item_skadi` (Frost on Attacks & Spells + Dreadhunt Projectile + AA Ice Blast Anti-Heal & DoT)
    type SkadiItemState = CDOTA_Item & { __otSkadiBlastReadyAt?: number };

    @registerModifier(MOD_FILE, "modifier_ot_pak_skadi_spell_frost")
    class modifier_ot_pak_skadi_spell_frost extends Tw.OtPakItemHookBase {
        private coldDur = 0;
        private blastCd = 0;
        private blastDur = 0;
        private blastRad = 0;
        private blastImpactDmg = 0;

        protected getPakItemName(): string {
            return "item_skadi";
        }
        GetPriority(): ModifierPriority {
            return ModifierPriority.SUPER_ULTRA;
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.coldDur = Tw.ivAllowZero(item, "cold_duration");
            this.blastCd = Tw.ivAllowZero(item, "ice_blast_cd");
            this.blastDur = Tw.ivAllowZero(item, "ice_blast_duration");
            this.blastRad = Tw.ivAllowZero(item, "ice_blast_radius");
            this.blastImpactDmg = Tw.ivBaseNoOverride(item, "ice_blast_impact_dmg", 0);
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_TAKEDAMAGE", this, this.onSkadiDealDamage, true, true);
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onSkadiAttackLanded, true);
        }
        public resetRefreshablePassiveIcd(): void {
            if (!Tw.IS_SRV) return;
            const item = this.resolveActivePakItem(this.GetParent()) as SkadiItemState | undefined;
            if (item !== undefined) {
                item.__otSkadiBlastReadyAt = 0;
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.skadiHookFuncs ??= [ModifierFunction.PROJECTILE_NAME]);
        }
        GetModifierProjectileName(): string {
            return "particles/econ/items/terrorblade/dreadhunt/dreadhunt_skadi_projectile.vpcf";
        }
        private onSkadiAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined || this.blastCd <= 0) return;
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
                !tgt.IsAlive() ||
                tgt.IsBuilding() ||
                tgt.IsOther() ||
                tgt.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const item = this.resolveActivePakItem(p) as SkadiItemState | undefined;
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            const now = GameRules.GetGameTime();
            if (now < (item.__otSkadiBlastReadyAt ?? 0)) return;
            const effCd = math.max(1.0, this.blastCd * resolveCarrierCdrMult(p));
            item.__otSkadiBlastReadyAt = now + effCd;

            const effRad = Tw.resolveUnitEffectiveRadius(p, this.blastRad);
            const tPos = tgt.GetAbsOrigin();
            Tw.emitItemSound("Hero_Ancient_Apparition.IceBlast.Target", tgt);
            const expFx = ParticleManager.CreateParticle(
                "particles/econ/items/ancient_apparition/aa_blast_ti_5/ancient_apparition_ice_blast_explode_ti5.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(expFx, 0, tPos);
            ParticleManager.SetParticleControl(expFx, 3, tPos);
            ParticleManager.ReleaseParticleIndex(expFx);

            const vortexFx = ParticleManager.CreateParticle(
                "particles/econ/items/ancient_apparition/ancient_apparation_ti8/ancient_ice_vortex_ti8.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(vortexFx, 0, tPos);
            ParticleManager.SetParticleControl(vortexFx, 1, Vector(effRad, 0, 0));
            ParticleManager.SetParticleControl(vortexFx, 5, Vector(effRad, 0, 0));
            Tw.destroyTimedParticle(vortexFx, this.blastDur);

            const casterTeam = p.GetTeamNumber();
            const hitEnemy = (e: CDOTA_BaseNPC): void => {
                if (
                    p.IsNull() ||
                    item.IsNull() ||
                    e.IsNull() ||
                    !e.IsAlive() ||
                    e.GetTeamNumber() === casterTeam ||
                    e.IsBuilding() ||
                    e.IsOther() ||
                    e.IsMagicImmune()
                ) return;
                e.AddNewModifier(p, item, "modifier_ot_skadi_ice_blast", {
                    duration: Tw.scaleEnemyDebuffDur(p, e, this.blastDur),
                });
                if (this.blastImpactDmg > 0 && !p.IsNull() && !item.IsNull() && !e.IsNull() && e.IsAlive()) {
                    Tw.dealNoSpellAmpItemDamage(
                        p, e, item, this.blastImpactDmg, DamageTypes.MAGICAL,
                        Tw.itemDamageShare("item_skadi", "ice_blast_impact_dmg"),
                    );
                }
            };

            // Damage dispatch is synchronous. A struck enemy can counter-attack and
            // query enemies too, so keep this candidate snapshot local.
            const enemies = Tw.queryEnemiesSpatialOrFind(casterTeam, tPos, effRad, []);
            let sawPrimary = false;
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined) continue;
                if (e === tgt) sawPrimary = true;
                hitEnemy(e);
            }
            if (!sawPrimary) {
                hitEnemy(tgt);
            }
        }
        private onSkadiDealDamage(event: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            const victim = event.unit;
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                p.PassivesDisabled() ||
                event.attacker !== p ||
                event.inflictor === undefined ||
                event.damage_category === DamageCategory.ATTACK ||
                (event.damage ?? 0) <= 0 ||
                victim === undefined ||
                victim.IsNull() ||
                !victim.IsAlive() ||
                victim === p ||
                victim.IsBuilding() ||
                victim.IsOther() ||
                victim.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && hub.isReflectOrHpLoss(event.damage_flags)) {
                return;
            }
            const item = this.resolveActivePakItem(p);
            if (item === undefined) {
                if (!p.IsMuted() && !this.isStillEquippedInActiveSlot(p)) {
                    this.Destroy();
                }
                return;
            }
            victim.AddNewModifier(p, item, "modifier_ot_tw_skadi_spell_frost", {
                duration: Tw.scaleEnemyDebuffDur(p, victim, this.coldDur),
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_skadi_spell_frost")
    class modifier_ot_tw_skadi_spell_frost extends BaseModifier {
        private msSlow = 0;
        private asSlow = 0;
        private healRed = 0;
        private suppressedFrame = -1;
        private suppressedCached = false;

        PiercesDebuffImmunity(): boolean { return true; }
        IsHidden(): boolean {
            const p = this.GetParent();
            return p !== undefined && !p.IsNull() && p.HasModifier("modifier_item_skadi_slow");
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_skadi", "skadi");
        }
        GetEffectName(): string {
            return "particles/econ/items/drow/drow_arcana/drow_arcana_frost_arrow_debuff_v2.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        GetStatusEffectName(): string {
            return "particles/econ/items/drow/drow_arcana/drow_arcana_status_effect_frost_arrow.vpcf";
        }
        private cacheFrost(): void {
            const ab = this.GetAbility();
            const ranged = this.GetParent().IsRangedAttacker();
            this.msSlow = -math.abs(Tw.ivAllowZero(ab, ranged ? "cold_slow_ranged" : "cold_slow_melee"));
            this.asSlow = -math.abs(Tw.ivAllowZero(ab, ranged ? "cold_attack_slow_ranged" : "cold_attack_slow_melee"));
            this.healRed = -math.abs(Tw.ivAllowZero(ab, "restoration_reduction"));
            this.suppressedFrame = -1;
        }
        OnCreated(): void {
            this.cacheFrost();
        }
        OnRefresh(): void {
            this.cacheFrost();
        }
        private isSuppressedByAttackSlow(): boolean {
            const frame = GetFrameCount();
            if (frame === this.suppressedFrame) return this.suppressedCached;
            this.suppressedFrame = frame;
            const p = this.GetParent();
            const sup = p !== undefined && !p.IsNull() && p.HasModifier("modifier_item_skadi_slow");
            this.suppressedCached = sup;
            return sup;
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.skadiFrostFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.isSuppressedByAttackSlow() ? 0 : this.msSlow;
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return this.isSuppressedByAttackSlow() ? 0 : this.asSlow;
        }
        GetModifierPropertyRestorationAmplification(): number {
            return this.isSuppressedByAttackSlow() ? 0 : this.healRed;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_skadi_ice_blast")
    class modifier_ot_skadi_ice_blast extends BaseModifier {
        private blastDps = 0;
        private healReduction = 0;
        private lastTick = 0;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_skadi", "skadi");
        }
        GetEffectName(): string {
            return "particles/econ/items/drow/drow_arcana/drow_arcana_frost_arrow_debuff_v2.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        GetStatusEffectName(): string {
            return "particles/econ/items/drow/drow_arcana/drow_arcana_status_effect_frost_arrow.vpcf";
        }
        private cacheBlast(): void {
            const ab = this.GetAbility();
            this.blastDps = Tw.ivBaseNoOverride(ab, "ice_blast_dps", 0);
            this.healReduction = Tw.ivAllowZero(ab, "ice_blast_heal_reduction");
        }
        OnCreated(): void {
            this.cacheBlast();
            if (Tw.IS_SRV) {
                this.lastTick = GameRules.GetGameTime();
                this.StartIntervalThink(math.max(FrameTime(), Tw.ivAllowZero(this.GetAbility(), "ice_blast_interval")));
            }
        }
        OnRefresh(): void {
            this.cacheBlast();
        }
        OnDestroy(): void {
            if (Tw.IS_SRV && this.GetRemainingTime() <= 0) this.OnIntervalThink();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const now = GameRules.GetGameTime();
            const elapsed = now + math.min(0, this.GetRemainingTime()) - this.lastTick;
            this.lastTick = now;
            if (elapsed <= 0) return;
            const victim = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (
                victim === undefined ||
                victim.IsNull() ||
                !victim.IsAlive() ||
                ab === undefined ||
                ab.IsNull() ||
                caster === undefined ||
                caster.IsNull()
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(caster, true)) {
                return;
            }
            if (this.blastDps > 0 && !victim.IsMagicImmune()) {
                Tw.dealNoSpellAmpItemDamage(
                    caster, victim, ab, this.blastDps * elapsed, DamageTypes.MAGICAL,
                    Tw.itemDamageShare("item_skadi", "ice_blast_dps"),
                );
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.skadiBlastFuncs ??= [
                Tw.MODIFIER_PROPERTY_RESTORATION_AMPLIFICATION,
                ModifierFunction.DISABLE_HEALING,
            ]);
        }
        GetModifierPropertyRestorationAmplification(): number {
            return -this.healReduction;
        }
        GetDisableHealing(): 0 | 1 {
            return this.healReduction >= 100 ? 1 : 0;
        }
    }

    // 1.13 `item_silver_edge` (Windwalk Backstab `器威` Bonus & +20% Vuln + 25% Normal Attack 4s Passive Break)
    @registerModifier(MOD_FILE, "modifier_ot_pak_silver_edge_hook")
    class modifier_ot_pak_silver_edge_hook extends Tw.OtPakItemHookBase {
        private breakDur = 0;
        private windwalkBonusDmg = 0;
        private passiveBreakChance = 0;
        private passiveBreakDur = 0;
        private windwalkPreAttack = false;
        private backstabRec = -1;
        private lastBackstabAt = -10;

        protected getPakItemName(): string {
            return "item_silver_edge";
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.silverEdgeHookFuncs ??= [
                ModifierFunction.ON_ATTACK_START,
                ModifierFunction.ON_ATTACK,
                ModifierFunction.ON_ATTACK_RECORD_DESTROY,
            ]);
        }
        protected cachePakItemSpecials(item: CDOTA_Item): void {
            this.breakDur = Tw.ivAllowZero(item, "backstab_duration");
            this.windwalkBonusDmg = Tw.ivAllowZero(item, "windwalk_bonus_damage");
            this.passiveBreakChance = Tw.ivAllowZero(item, "passive_break_chance");
            this.passiveBreakDur = Tw.ivAllowZero(item, "passive_break_duration");
        }
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onSilverEdgeAttackLanded, true);
        }
        OnCreated(params: object): void {
            this.windwalkPreAttack = false;
            this.backstabRec = -1;
            this.lastBackstabAt = -10;
            super.OnCreated(params);
        }
        OnAttackStart(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && event.attacker === p) {
                this.windwalkPreAttack = p.HasModifier("modifier_item_silver_edge_windwalk");
            }
        }
        OnAttack(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined) return;
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && event.attacker === p) {
                if (this.windwalkPreAttack || p.HasModifier("modifier_item_silver_edge_windwalk")) {
                    this.backstabRec = event.record ?? -1;
                    this.windwalkPreAttack = false;
                }
            }
        }
        OnAttackRecordDestroy(event: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || event === undefined || event.record === undefined) return;
            if (event.record === this.backstabRec) {
                this.backstabRec = -1;
            }
        }
        private onSilverEdgeAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                Tw.isWeakIllusion(p) ||
                params.attacker !== p ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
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
            const now = GameRules.GetGameTime();
            const rec = params.record;
            const hasWwNow = p.HasModifier("modifier_item_silver_edge_windwalk");
            const natBreak = tgt.FindModifierByName("modifier_silver_edge_debuff");
            const freshNatBreak =
                natBreak !== undefined &&
                !natBreak.IsNull() &&
                natBreak.GetElapsedTime() <= 0.06 &&
                now > this.lastBackstabAt + 0.15;
            const isWindwalkHit = (rec !== undefined && rec === this.backstabRec) || hasWwNow || freshNatBreak;
            if (rec !== undefined && rec === this.backstabRec) {
                this.backstabRec = -1;
            }
            if (isWindwalkHit) {
                this.lastBackstabAt = now;
                tgt.AddNewModifier(p, item, "modifier_ot_tw_silver_edge_vuln", {
                    duration: Tw.scaleEnemyDebuffDur(p, tgt, this.breakDur),
                });
                if (this.windwalkBonusDmg > 0) {
                    const bonusBackstab = Tw.scaledItemValue(p, "item_silver_edge", "windwalk_bonus_damage") - this.windwalkBonusDmg;
                    if (bonusBackstab > 0) {
                        Tw.dealEchoItemDamage(
                            p,
                            tgt,
                            item,
                            bonusBackstab,
                            DamageTypes.PHYSICAL,
                            DamageFlag.NO_SPELL_LIFESTEAL,
                        );
                    }
                }
            } else if (natBreak !== undefined && !natBreak.IsNull() && !tgt.HasModifier("modifier_ot_tw_silver_edge_vuln")) {
                tgt.AddNewModifier(p, item, "modifier_ot_tw_silver_edge_vuln", {
                    duration: math.max(0.1, natBreak.GetRemainingTime()),
                });
            }
            if (
                !p.PassivesDisabled() &&
                !tgt.IsNull() &&
                tgt.IsAlive() &&
                !tgt.IsDebuffImmune() &&
                this.passiveBreakChance > 0 &&
                this.passiveBreakDur > 0 &&
                Tw.rollPrdPct(this.passiveBreakChance, PseudoRandom.CUSTOM_GAME_6, p)
            ) {
                Tw.emitItemSound("DOTA_Item.SilverEdge.Target", tgt);
                Tw.playOneShotFollowFx(
                    "particles/econ/items/bounty_hunter/bounty_hunter_ti9_immortal/bh_ti9_immortal_jinada.vpcf",
                    tgt,
                    0.15,
                );
                tgt.AddNewModifier(p, item, "modifier_ot_silver_edge_passive_break", {
                    duration: Tw.scaleEnemyDebuffDur(p, tgt, this.passiveBreakDur),
                });
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_silver_edge_vuln")
    class modifier_ot_tw_silver_edge_vuln extends BaseModifier {
        private vulnPct = 0;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_silver_edge", "silver_edge");
        }
        OnCreated(): void {
            this.vulnPct = Tw.ivAllowZero(this.GetAbility(), "break_vuln_pct");
        }
        OnRefresh(): void {
            this.vulnPct = Tw.ivAllowZero(this.GetAbility(), "break_vuln_pct");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.silverEdgeVulnFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            return this.vulnPct;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_silver_edge_passive_break")
    class modifier_ot_silver_edge_passive_break extends BaseModifier {
        private vulnPct = 0;

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return Tw.resolveItemStemTex("item_silver_edge", "silver_edge");
        }
        GetEffectName(): string {
            return "particles/generic_gameplay/generic_break.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.OVERHEAD_FOLLOW;
        }
        OnCreated(): void {
            this.vulnPct = Tw.ivAllowZero(this.GetAbility(), "break_vuln_pct");
        }
        OnRefresh(): void {
            this.vulnPct = Tw.ivAllowZero(this.GetAbility(), "break_vuln_pct");
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.silverEdgeBreakStates ??= {
                [ModifierState.PASSIVES_DISABLED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.silverEdgeBreakFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
        }
        GetModifierIncomingDamage_Percentage(): number {
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && p.HasModifier("modifier_ot_tw_silver_edge_vuln")) {
                return 0;
            }
            return this.vulnPct;
        }
    }

    // 3.4 Summoned HP and attack share one potency multiplier after level scaling.
    @registerModifier(MOD_FILE, "modifier_ot_tw_necro_summon_scaled")
    class modifier_ot_tw_necro_summon_scaled extends BaseModifier {
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
    }

    abstract class OtNecroSummonScaleBase extends Tw.OtPakItemHookBase {
        protected bindPakHubSubscriptions(parent: CDOTA_BaseNPC, hub: Tw.LazyItemEventHub): void {
            hub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onNecroItemCast, true);
        }
        private onNecroItemCast(params: ModifierAbilityEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const ab = params.ability;
            if (ab === undefined || ab.IsNull() || ab.GetAbilityName() !== this.getPakItemName()) {
                return;
            }
            this.StartIntervalThink(math.max(FrameTime(), Tw.ivAllowZero(ab, "summon_search_delay")));
        }
        OnIntervalThink(): void {
            this.StartIntervalThink(-1);
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            const item = this.resolveActivePakItem(p);
            const lv = typeof p.GetLevel === "function" ? math.max(1, p.GetLevel()) : 1;
            if (item === undefined) return;
            const perLevel = Tw.ivBaseNoOverride(item, "summon_level_pct", 0);
            const power = Tw.ivAllowZero(item, "summon_power_pct");
            const mult = (1 + perLevel * 0.01 * lv) * power * 0.01;
            const allies = FindUnitsInRadius(
                p.GetTeamNumber(),
                p.GetAbsOrigin(),
                undefined,
                Tw.ivAllowZero(item, "summon_search_radius"),
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            const pPid = typeof p.GetPlayerOwnerID === "function" ? p.GetPlayerOwnerID() : (-1 as PlayerID);
            for (let i = 0; i < allies.length; i++) {
                const u = allies[i];
                if (u === undefined || u.IsNull() || !u.IsAlive() || u.HasModifier("modifier_ot_tw_necro_summon_scaled")) {
                    continue;
                }
                const un = u.GetUnitName();
                const source = BOOK_SUMMON_BASES[un];
                if (!source) continue;
                const ownerMatch =
                    u.GetOwnerEntity() === p ||
                    (pPid >= 0 && typeof u.GetPlayerOwnerID === "function" && u.GetPlayerOwnerID() === pPid);
                if (!ownerMatch) continue;
                // Both books can summon a native archer. Retire only the allied
                // speed aura when initializing it. Purge and true sight stay intact.
                const speedAura = u.FindAbilityByName("necronomicon_archer_aoe") ?? u.FindAbilityByName("necronomicon_archer_aura");
                if (speedAura !== undefined && !speedAura.IsNull()) {
                    const intrinsic = speedAura.GetIntrinsicModifierName();
                    if (intrinsic !== undefined && intrinsic !== "") u.RemoveModifierByName(intrinsic);
                    speedAura.SetActivated(false);
                    if (speedAura.NumModifiersUsingAbility() === 0) speedAura.SetLevel(0);
                }
                u.AddNewModifier(p, item, "modifier_ot_tw_necro_summon_scaled", {});
                const nextHp = validateProjectedHealth(math.max(1, source.hp * mult), "book summon health");
                u.SetBaseMaxHealth(nextHp);
                u.SetMaxHealth(nextHp);
                u.SetHealth(nextHp);
                u.SetBaseDamageMin(requireNativeStat(source.attackMin * mult, "book summon minimum attack"));
                u.SetBaseDamageMax(requireNativeStat(source.attackMax * mult, "book summon maximum attack"));
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_pak_necro3_scale")
    class modifier_ot_pak_necro3_scale extends OtNecroSummonScaleBase {
        protected getPakItemName(): string {
            return "item_necronomicon_3";
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_pak_demonicon_scale")
    class modifier_ot_pak_demonicon_scale extends OtNecroSummonScaleBase {
        protected getPakItemName(): string {
            return "item_demonicon";
        }
    }
}
registerTimewarpedItemsGroupF3();

// ============================================================================
// Group F4: `1.12` `item_ot_tw_manta` & `1.16` `item_ot_tw_starforge` (< 45 LuaJIT locals)
// ============================================================================

function registerTimewarpedItemsGroupF4(): void {
    function clearMantaIllusionsForRound(): void {
        for (const [k] of pairs(M.mantaIllusionsByCaster)) {
            M.mantaIllusionsByCaster[k] = undefined;
        }
    }

    if (Tw.IS_SRV) {
        Tw.registerMantaRegistry(M.mantaIllusionsByCaster);
        Tw.registerRoundBoundaryHook("ot_tw_manta_illusions", () => {
            clearMantaIllusionsForRound();
        });
    }

    function killPreviousMantaIllusions(caster: CDOTA_BaseNPC): void {
        const cIdx = Tw.uEntIdx(caster);
        if (cIdx < 0) return;
        const prev = M.mantaIllusionsByCaster[cIdx];
        if (prev === undefined) return;
        M.mantaIllusionsByCaster[cIdx] = undefined;
        if (prev.caster !== caster) return;
        const team = caster.GetTeamNumber();
        const list = prev.illusions;
        for (let i = 0; i < list.length; i++) {
            const ill = list[i];
            if (ill === undefined || ill.IsNull() || !ill.IsAlive()) continue;
            if (!ill.IsIllusion() || !Tw.hasEntFlag2(ill, Tw.TwUnitFlag2.STRONG_ILLUSION)) continue;
            if (ill.GetTeamNumber() !== team) continue;
            const mod = ill.FindModifierByName("modifier_ot_tw_manta_strong_illusion");
            if (mod !== undefined && !mod.IsNull() && mod.GetCaster() === caster) {
                ill.ForceKill(false);
            }
        }
    }

    function syncStrongIllusionSlotsAndToggles(illu: CDOTA_BaseNPC, caster: CDOTA_BaseNPC): void {
        if (!caster.HasInventory() || !illu.HasInventory()) return;
        for (let s = 16; s >= 15; s--) {
            const srcIt = caster.GetItemInSlot(s);
            if (srcIt === undefined || srcIt.IsNull()) continue;
            const wantName = srcIt.GetAbilityName();
            if (isBossRelic(wantName) || wantName.indexOf("item_ot_boss_") === 0) continue;
            const existing = illu.GetItemInSlot(s);
            if (existing !== undefined && !existing.IsNull()) {
                if (existing.GetAbilityName() === wantName) {
                    continue;
                }
                Tw.safeRemoveItem(existing);
            }
            let foundSlot = -1;
            for (let scan = 6; scan <= 8; scan++) {
                const cand = illu.GetItemInSlot(scan);
                if (cand !== undefined && !cand.IsNull() && cand.GetAbilityName() === wantName) {
                    // A matching original in this backpack slot is a real second copy.
                    const original = caster.GetItemInSlot(scan);
                    if (original && !original.IsNull() && original.GetAbilityName() === wantName) continue;
                    foundSlot = scan;
                    break;
                }
            }
            if (foundSlot >= 0) {
                illu.SwapItems(foundSlot, s);
            } else {
                let hasFreeSlot = false;
                for (let scan = 0; scan <= 8; scan++) {
                    const occ = illu.GetItemInSlot(scan);
                    if (occ === undefined || occ.IsNull()) {
                        hasFreeSlot = true;
                        break;
                    }
                }
                let stashed: CDOTA_Item | undefined;
                if (!hasFreeSlot) {
                    const slot8 = illu.GetItemInSlot(8);
                    if (slot8 !== undefined && !slot8.IsNull()) {
                        stashed = illu.TakeItem(slot8);
                    }
                }
                const added = illu.AddItemByName(wantName);
                if (added !== undefined && !added.IsNull()) {
                    added.SetSellable(false);
                    added.SetDroppable(false);
                    const chg = srcIt.GetCurrentCharges();
                    if (chg > 0 || srcIt.RequiresCharges()) added.SetCurrentCharges(chg);
                    const secChg = srcIt.GetSecondaryCharges();
                    if (secChg > 0) added.SetSecondaryCharges(secChg);
                    const curSlot =
                        typeof added.GetItemSlot === "function" ? (added.GetItemSlot() as number) : -1;
                    if (curSlot >= 0 && curSlot !== s) {
                        illu.SwapItems(curSlot, s);
                    }
                }
                if (stashed !== undefined && !stashed.IsNull()) {
                    illu.AddItem(stashed);
                    const retSlot =
                        typeof stashed.GetItemSlot === "function" ? (stashed.GetItemSlot() as number) : -1;
                    if (retSlot >= 0 && retSlot !== 8) {
                        illu.SwapItems(retSlot, 8);
                    }
                }
            }
        }
        for (const s of ACTIVE_ITEM_SLOTS) {
            const srcIt = caster.GetItemInSlot(s);
            const dstIt = illu.GetItemInSlot(s);
            if (
                srcIt !== undefined &&
                !srcIt.IsNull() &&
                dstIt !== undefined &&
                !dstIt.IsNull() &&
                srcIt.GetAbilityName() === dstIt.GetAbilityName()
            ) {
                const chg = srcIt.GetCurrentCharges();
                if ((chg > 0 || srcIt.RequiresCharges()) && dstIt.GetCurrentCharges() !== chg) {
                    dstIt.SetCurrentCharges(chg);
                }
                const secChg = srcIt.GetSecondaryCharges();
                if (secChg > 0 && dstIt.GetSecondaryCharges() !== secChg) {
                    dstIt.SetSecondaryCharges(secChg);
                }
                if (
                    (getSafeBehaviorBits(dstIt) & AbilityBehavior.TOGGLE) !== 0 &&
                    Tw.isEquippedItemActiveUnmuted(illu, dstIt, s) &&
                    typeof srcIt.GetToggleState === "function" &&
                    typeof dstIt.GetToggleState === "function" &&
                    srcIt.GetToggleState() !== dstIt.GetToggleState()
                ) {
                    dstIt.ToggleAbility();
                }
            }
        }
    }

    function activateStrongIllusionPotency(
        illu: CDOTA_BaseNPC,
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        dur: number,
    ): void {
        Tw.setEntFlag2(illu, Tw.TwUnitFlag2.STRONG_ILLUSION, true);
        illu.AddNewModifier(caster, ab, "modifier_ot_tw_manta_strong_illusion", { duration: dur + 1.0 });
        syncStrongIllusionSlotsAndToggles(illu, caster);
        Tw.playOneShotFollowFx(
            "particles/econ/items/spectre/spectre_arcana/spectre_arcana_illusion_created_v2.vpcf",
            illu,
        );
        Tw.refreshCarrierCustomItemSpecials(illu, -1, true);
        const mods = illu.FindAllModifiers();
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i] as (CDOTA_Buff & { rebindHubSubscriptions?: (force?: boolean) => void }) | undefined;
            if (m !== undefined && !m.IsNull() && typeof m.rebindHubSubscriptions === "function") {
                m.rebindHubSubscriptions(false);
            }
        }
    }

    function spawnCreatureStrongIllusions(
        caster: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        count: number,
        outDmgDelta: number,
        inDmgExtra: number,
        dur: number,
    ): CDOTA_BaseNPC[] {
        const out: CDOTA_BaseNPC[] = [];
        const basePos = caster.GetAbsOrigin();
        const team = caster.GetTeamNumber();
        const unitName = caster.GetUnitName();
        const owner = caster.GetOwner();
        const maxHp = math.max(1, caster.GetMaxHealth());
        const curHp = math.max(1, math.min(maxHp, caster.GetHealth()));
        const maxMp = caster.GetMaxMana();
        const curMp = math.max(0, math.min(maxMp, caster.GetMana()));
        const dmgMin = caster.GetBaseDamageMin();
        const dmgMax = caster.GetBaseDamageMax();
        const baseArmor = caster.GetPhysicalArmorBaseValue();
        const baseMr = caster.GetBaseMagicalResistanceValue();
        const baseMs = caster.GetBaseMoveSpeed();
        const spacing = Tw.ivAllowZero(ab, "image_spacing");

        for (let i = 0; i < count; i++) {
            const ang = (i * 2.0 * math.pi) / math.max(1, count) + 0.6;
            const pos = Vector(basePos.x + math.cos(ang) * spacing, basePos.y + math.sin(ang) * spacing, basePos.z);
            const illu = CreateUnitByName(unitName, pos, true, caster, owner, team);
            if (illu === undefined || illu.IsNull()) continue;
            illu.SetBaseMaxHealth(maxHp);
            illu.SetMaxHealth(maxHp);
            illu.SetHealth(curHp);
            if (maxMp > 0) {
                illu.SetMaxMana(maxMp);
                illu.SetMana(curMp);
            }
            illu.SetBaseDamageMin(dmgMin);
            illu.SetBaseDamageMax(dmgMax);
            illu.SetPhysicalArmorBaseValue(baseArmor);
            illu.SetBaseMagicalResistanceValue(baseMr);
            illu.SetBaseMoveSpeed(baseMs);
            if (caster.HasInventory() && illu.HasInventory()) {
                for (const s of ITEM_ATTACH_ORDER) {
                    const srcIt = caster.GetItemInSlot(s);
                    if (srcIt === undefined || srcIt.IsNull()) continue;
                    const itemName = srcIt.GetAbilityName();
                    if (isBossRelic(itemName)) continue;
                    const cloned = illu.AddItemByName(itemName);
                    if (cloned !== undefined && !cloned.IsNull()) {
                        cloned.SetSellable(false);
                        cloned.SetDroppable(false);
                        const chg = srcIt.GetCurrentCharges();
                        if (chg > 0 || srcIt.RequiresCharges()) cloned.SetCurrentCharges(chg);
                        const secChg = srcIt.GetSecondaryCharges();
                        if (secChg > 0) cloned.SetSecondaryCharges(secChg);
                        const curSlot =
                            typeof cloned.GetItemSlot === "function" ? (cloned.GetItemSlot() as number) : -1;
                        if (curSlot >= 0 && curSlot !== s) {
                            illu.SwapItems(curSlot, s);
                        }
                    }
                }
            }
            illu.MakeIllusion();
            illu.AddNewModifier(caster, ab, "modifier_illusion", {
                duration: dur,
                outgoing_damage: outDmgDelta,
                incoming_damage: inDmgExtra,
            });
            illu.AddNewModifier(caster, ab, "modifier_kill", { duration: dur });
            FindClearSpaceForUnit(illu, pos, true);
            out.push(illu);
        }
        return out;
    }

    // 1.12 `item_ot_tw_manta` (90% Max Mana Cost -> Weak Dispel + 0.1s Invuln + 2x 100%-Potency Strong Illusions)
    @registerAbility("item_ot_tw_manta")
    class item_ot_tw_manta extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_manta_passive";
        }
        GetManaCost(level: number): number {
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || typeof caster.GetMaxMana !== "function") {
                return super.GetManaCost(level);
            }
            const maxMp = caster.GetMaxMana();
            const pct = Tw.ivAllowZero(this, "mana_cost_max_pct");
            return maxMp > 0 ? Math.floor(maxMp * pct * 0.01 + 0.5) : 0;
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive()) return;
            caster.Purge(false, true, false, false, false);
            ProjectileManager.ProjectileDodge(caster);
            Tw.emitItemSound("DOTA_Item.Manta.Activate", caster);
            Tw.playOneShotFollowFx(
                "particles/econ/items/spectre/spectre_arcana/spectre_arcana_illusion_created_v2.vpcf",
                caster,
            );
            const invulnDur = Tw.ivAllowZero(this, "invuln_duration");
            caster.AddNewModifier(caster, this, "modifier_ot_tw_manta_invuln", { duration: invulnDur });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_manta_passive")
    class modifier_ot_tw_manta_passive extends Tw.OtItemPassiveBase {
        private msPct = 0;

        protected cacheSpecials(): void {
            this.msPct = Tw.ivAllowZero(this.GetAbility(), "bonus_movement_speed");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.mantaPassFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.isPrimaryFast() ? this.msPct : 0;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_manta_invuln")
    class modifier_ot_tw_manta_invuln extends BaseModifier {
        private imageCount = 0;
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const ab = this.GetAbility();
            const full = math.max(0, math.floor(Tw.ivAllowZero(ab, "images_count")));
            const baseCount = math.max(0, math.floor(Tw.ivAllowZero(ab, "base_images_count")));
            const wounded = healthPercent(this.GetParent()) <= Tw.ivAllowZero(ab, "full_images_hp_pct");
            this.imageCount = wounded ? full : math.min(baseCount, full);
        }
        OnRefresh(): void { this.OnCreated(); }
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (M.mantaInvulnStates ??= {
                [ModifierState.INVULNERABLE]: true,
                [ModifierState.NO_UNIT_COLLISION]: true,
                [ModifierState.OUT_OF_GAME]: true,
            });
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetParent();
            const ab = this.GetAbility();
            if (
                caster === undefined ||
                caster.IsNull() ||
                !caster.IsAlive() ||
                Tw.hasEntFlag(caster, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(caster)) {
                return;
            }

            killPreviousMantaIllusions(caster);

            const count = this.imageCount;
            const dur = Tw.ivAllowZero(ab, "illusion_duration");
            if (count <= 0 || dur <= 0) return;
            const outPct = Tw.ivAllowZero(ab, "outgoing_damage_pct");
            const inExtra = Tw.ivAllowZero(ab, "incoming_damage_extra_pct");
            const outDelta = outPct - 100;

            let spawned: CDOTA_BaseNPC[];
            if (Tw.isHeroOrSpiritBear(caster)) {
                spawned = CreateIllusions(
                    caster,
                    caster as CDOTA_BaseNPC_Hero,
                    {
                        outgoing_damage: outDelta,
                        incoming_damage: inExtra,
                        duration: dur,
                    } as CreateIllusionsModifierKeys & { duration: number },
                    count,
                    Tw.ivAllowZero(ab, "image_spacing"),
                    true,
                    true,
                );
                if (spawned === undefined || spawned.length === 0) {
                    spawned = spawnCreatureStrongIllusions(caster, ab, count, outDelta, inExtra, dur);
                }
            } else {
                spawned = spawnCreatureStrongIllusions(caster, ab, count, outDelta, inExtra, dur);
            }

            const dressFn = (
                globalThis as unknown as {
                    __otDressSpawnedIllusionOrClone?: (
                        npc: CDOTA_BaseNPC | undefined,
                        sourceUnit?: CDOTA_BaseNPC,
                    ) => void;
                }
            ).__otDressSpawnedIllusionOrClone;
            const illusions: CDOTA_BaseNPC[] = [];
            for (let i = 0; i < spawned.length; i++) {
                const illu = spawned[i];
                if (illu === undefined || illu.IsNull()) continue;
                if (dressFn !== undefined) {
                    dressFn(illu, caster);
                }
                activateStrongIllusionPotency(illu, caster, ab, dur);
                if (!illu.IsNull() && illu.IsAlive()) {
                    illusions.push(illu);
                }
            }
            const cIdx = Tw.uEntIdx(caster);
            if (cIdx >= 0 && illusions.length > 0) {
                M.mantaIllusionsByCaster[cIdx] = { caster, illusions };
            }
            FindClearSpaceForUnit(caster, caster.GetAbsOrigin(), true);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_manta_strong_illusion")
    class modifier_ot_tw_manta_strong_illusion extends BaseModifier {
        private ownerCaster?: CDOTA_BaseNPC;
        private ownerIdx = -1;

        OnCreated(): void {
            if (Tw.IS_SRV) {
                const c = this.GetCaster();
                if (c !== undefined && !c.IsNull()) {
                    this.ownerCaster = c;
                    this.ownerIdx = Tw.uEntIdx(c);
                }
            } else {
                bindCarrierModifier(this, "manta");
            }
        }
        OnDestroy(): void {
            if (Tw.IS_SRV) {
                const parent = this.GetParent();
                if (parent !== undefined && !parent.IsNull()) {
                    Tw.setEntFlag2(parent, Tw.TwUnitFlag2.STRONG_ILLUSION, false);
                }
                const idx = this.ownerIdx;
                const rec = idx >= 0 ? M.mantaIllusionsByCaster[idx] : undefined;
                if (rec !== undefined) {
                    if (this.ownerCaster !== undefined && rec.caster === this.ownerCaster) {
                        const list = rec.illusions;
                        for (let i = list.length - 1; i >= 0; i--) {
                            const ill = list[i];
                            if (ill === parent || ill === undefined || ill.IsNull() || !ill.IsAlive()) {
                                list.splice(i, 1);
                            }
                        }
                        if (list.length === 0) {
                            M.mantaIllusionsByCaster[idx] = undefined;
                        }
                    } else if (rec.caster.IsNull()) {
                        M.mantaIllusionsByCaster[idx] = undefined;
                    }
                }
                this.ownerCaster = undefined;
                this.ownerIdx = -1;
            } else {
                unbindCarrierModifier(this, "manta");
            }
        }
        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        RemoveOnDeath(): boolean {
            return true;
        }
        GetStatusEffectName(): string {
            return "particles/econ/items/vengeful/vengeful_arcana/status_effect_vengeful_arcana_illusion_v2.vpcf";
        }
        StatusEffectPriority(): ModifierPriority {
            return 18 as ModifierPriority;
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return Tw.carrierItemStates();
        }
        DeclareFunctions(): ModifierFunction[] {
            return Tw.getStrongIllusionOverrideFuncs();
        }
        GetModifierOverrideAbilitySpecial(event: ModifierOverrideAbilitySpecialEvent): 0 | 1 {
            return Tw.hasStrongIllusionItemSpecialOverride(this.GetCaster(), this.GetParent(), event);
        }
        GetModifierOverrideAbilitySpecialValue(event: ModifierOverrideAbilitySpecialEvent): number {
            return Tw.evalStrongIllusionItemSpecialOverride(this.GetCaster(), this.GetParent(), event);
        }
    }

    // 1.16 Starforge shares one burn between the meteor and allied stuns.
    @registerAbility("item_ot_tw_starforge")
    class item_ot_tw_starforge extends BaseItem {
        GetIntrinsicModifierName(): string {
            return "modifier_ot_tw_starforge_passive";
        }
        GetAOERadius(): number {
            return Tw.resolveUnitEffectiveRadius(this.GetCaster(), Tw.ivAllowZero(this, "impact_radius"));
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const pt = this.GetCursorPosition();
            const landTime = Tw.ivAllowZero(this, "land_time");
            const effRad = this.GetAOERadius();

            Tw.emitItemSound("DOTA_Item.MeteorHammer.Cast", caster);
            CreateModifierThinker(
                caster,
                this,
                "modifier_ot_tw_starforge_meteor_thinker",
                { duration: landTime, eff_rad: effRad },
                pt,
                caster.GetTeamNumber(),
                false,
            );
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_starforge_passive")
    class modifier_ot_tw_starforge_passive extends Tw.OtItemPassiveBase {
        private spellAmp = 0;
        private mpRegenAmp = 0;

        protected cacheSpecials(): void {
            const ab = this.GetAbility();
            this.spellAmp = Tw.ivAllowZero(ab, "spell_amp");
            this.mpRegenAmp = Tw.ivAllowZero(ab, "mana_regen_multiplier");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.starforgePassFuncs ??= [
                ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
                ModifierFunction.MP_REGEN_AMPLIFY_PERCENTAGE,
                ModifierFunction.ON_MODIFIER_ADDED,
                ModifierFunction.ON_MODIFIER_REFRESHED,
            ]);
        }
        OnModifierRefreshed(event: ModifierAddedEvent): void {
            this.OnModifierAdded(event);
        }
        OnModifierAdded(event: ModifierAddedEvent): void {
            if (!Tw.IS_SRV || event === undefined || !this.isPrimaryFast()) return;
            const stun = event.added_buff;
            if (stun === undefined || stun.IsNull() || !stun.IsDebuff()) return;
            const victim = event.unit;
            const caster = this.GetParent();
            const ab = this.GetAbility();
            if (caster === undefined || caster.IsNull() || !caster.IsAlive() || caster.PassivesDisabled() ||
                caster.IsMuted() || ab === undefined || ab.IsNull() || !Tw.isEquippedItemActiveUnmuted(caster, ab) ||
                stun.GetAbility() === ab ||
                victim === undefined || victim.IsNull() || !victim.IsAlive() ||
                victim.GetTeamNumber() === caster.GetTeamNumber() || victim.IsBuilding() || victim.IsOther() ||
                victim.IsDebuffImmune() || victim.IsMagicImmune() || Tw.isWeakIllusion(caster)) return;
            const source = stun.GetCaster();
            if (source === undefined || source.IsNull() || source.GetTeamNumber() !== caster.GetTeamNumber()) return;
            // Some scripted stuns set the state without declaring IsStunDebuff. Inspect the new
            // modifier itself, so unrelated debuffs on an already-stunned enemy never refresh burn.
            if (!stun.IsStunDebuff()) {
                const states = M.starforgeStateScratch;
                const stunKey = M.stunnedStateKey !== "" ? M.stunnedStateKey : (M.stunnedStateKey = tostring(ModifierState.STUNNED));
                states[stunKey] = undefined;
                states[ModifierState.STUNNED] = undefined;
                stun.CheckStateToTable(states);
                if (!states[stunKey] && !states[ModifierState.STUNNED]) return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(caster)) return;
            applyStarforgeBurnKeepLonger(caster, ab, victim, Tw.ivAllowZero(ab, "passive_debuff_duration"), false);
        }
        GetModifierSpellAmplify_Percentage(): number {
            return this.isPrimaryFast() ? this.spellAmp : 0;
        }
        GetModifierMPRegenAmplify_Percentage(): number {
            return this.isPrimaryFast() ? this.mpRegenAmp : 0;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_starforge_meteor_thinker")
    class modifier_ot_tw_starforge_meteor_thinker extends BaseModifier {
        private effRad = 0;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params: { eff_rad?: number }): void {
            this.effRad =
                params !== undefined && typeof params.eff_rad === "number" && params.eff_rad > 0
                    ? params.eff_rad
                    : Tw.ivAllowZero(this.GetAbility(), "impact_radius");
            if (!Tw.IS_SRV) return;
            // Both the target marker and the falling meteor vanish if this cast is interrupted.
            const pt = this.GetParent().GetAbsOrigin();
            const aoeFx = ParticleManager.CreateParticle(
                "particles/items5_fx/starforge_aoe.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(aoeFx, 0, pt);
            ParticleManager.SetParticleControl(aoeFx, 1, Vector(this.effRad, 0, 0));
            ParticleManager.SetParticleControl(aoeFx, 4, Vector(0, this.GetDuration(), 0));
            this.AddParticle(aoeFx, true, false, -1, false, false);

            const fallFx = ParticleManager.CreateParticle(
                "particles/items5_fx/starforge_spell.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(fallFx, 0, Vector(pt.x, pt.y, pt.z + 900));
            ParticleManager.SetParticleControl(fallFx, 1, pt);
            ParticleManager.SetParticleControl(fallFx, 2, Vector(this.GetDuration(), 0, 0));
            ParticleManager.SetParticleControl(fallFx, 7, Vector(this.effRad, 0, 0));
            this.AddParticle(fallFx, true, false, -1, false, false);
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            if (this.GetRemainingTime() > 0.05) return;
            const thinker = this.GetParent();
            const caster = this.GetCaster();
            const ab = this.GetAbility();
            if (
                thinker === undefined ||
                thinker.IsNull() ||
                ab === undefined ||
                ab.IsNull() ||
                caster === undefined ||
                caster.IsNull() ||
                Tw.hasEntFlag(caster, Tw.TwUnitFlag.STANDBY_OR_OUT_MASK)
            ) {
                return;
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && !hub.isUnitInActiveCombat(caster, true)) {
                return;
            }

            const pos = thinker.GetAbsOrigin();
            const rad = this.effRad;
            Tw.emitItemSound("DOTA_Item.MeteorHammer.Impact", thinker);

            const impactFx = ParticleManager.CreateParticle(
                "particles/econ/items/outworld_devourer/od_ti8/od_ti8_santies_eclipse_area.vpcf",
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(impactFx, 0, pos);
            ParticleManager.SetParticleControl(impactFx, 1, Vector(rad, rad, 1));
            ParticleManager.SetParticleControl(impactFx, 2, Vector(rad, rad, rad));
            ParticleManager.ReleaseParticleIndex(impactFx);

            const stunDur = Tw.ivAllowZero(ab, "stun_duration");
            const burnDur = Tw.ivAllowZero(ab, "burn_duration");
            const flatDmg = Tw.ivBaseNoOverride(ab, "impact_damage_units", 0);
            const maxHpPct = Tw.ivBaseNoOverride(ab, "impact_damage_units_pct_health", 0);
            const flatShare = Tw.itemDamageShare(ab.GetAbilityName(), "impact_damage_units");
            const hpShare = Tw.itemDamageShare(ab.GetAbilityName(), "impact_damage_units_pct_health");

            const enemies = FindUnitsInRadius(
                caster.GetTeamNumber(),
                pos,
                undefined,
                rad,
                UnitTargetTeam.ENEMY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsBuilding() || e.IsOther() || e.IsMagicImmune()) {
                    continue;
                }
                if (!e.IsDebuffImmune()) {
                    if (stunDur > 0) {
                        e.AddNewModifier(caster, ab, "modifier_stunned", {
                            duration: Tw.scaleEnemyDebuffDur(caster, e, stunDur),
                        });
                    }
                    applyStarforgeBurnKeepLonger(caster, ab, e, burnDur, true);
                }
                if (flatDmg > 0) {
                    Tw.dealNoSpellAmpItemDamage(caster, e, ab, flatDmg, DamageTypes.MAGICAL, flatShare);
                }
                const pctDmg = !e.IsNull() && e.IsAlive() ? e.GetMaxHealth() * (maxHpPct * 0.01) : 0;
                if (pctDmg > 0) {
                    Tw.dealNoSpellAmpItemDamage(caster, e, ab, pctDmg, DamageTypes.MAGICAL, hpShare);
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_starforge_meteor_sunder")
    class modifier_ot_tw_starforge_meteor_sunder extends BaseModifier {
        private sunderReduction = 0;

        IsHidden(): boolean { return true; }
        IsDebuff(): boolean { return true; }
        IsPurgable(): boolean { return true; }
        OnCreated(): void {
            this.sunderReduction = -Tw.ivAllowZero(this.GetAbility(), "burn_status_resist_reduction");
        }
        OnRefresh(): void {
            this.sunderReduction = -Tw.ivAllowZero(this.GetAbility(), "burn_status_resist_reduction");
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.starforgeSunderFuncs ??= [ModifierFunction.STATUS_RESISTANCE_STACKING]);
        }
        GetModifierStatusResistanceStacking(): number {
            return this.sunderReduction;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_tw_starforge_burn")
    class modifier_ot_tw_starforge_burn extends BaseModifier {
        private burnDps = 0;
        private burnSlow = 0;
        private lastTickAt = 0;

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
            return Tw.resolveItemStemTex("item_ot_tw_starforge", "starforge");
        }
        GetEffectName(): string {
            return "particles/items5_fx/starforge_burn.vpcf";
        }
        GetEffectAttachType(): ParticleAttachment {
            return ParticleAttachment.ABSORIGIN_FOLLOW;
        }
        private cacheBurn(): void {
            const ab = this.GetAbility();
            this.burnDps = Tw.ivBaseNoOverride(ab, "burn_dps_units", 0);
            this.burnSlow = Tw.ivAllowZero(ab, "burn_slow");
        }
        OnCreated(): void {
            this.cacheBurn();
            if (Tw.IS_SRV) {
                this.lastTickAt = GameRules.GetGameTime();
                this.StartIntervalThink(math.max(FrameTime(), Tw.ivAllowZero(this.GetAbility(), "burn_interval")));
            }
        }
        OnRefresh(): void {
            this.cacheBurn();
        }
        OnDestroy(): void {
            // Pay the final fraction of a tick on expiry only. A dispel cancels the rest.
            if (Tw.IS_SRV && this.GetRemainingTime() <= 0) this.OnIntervalThink();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV || this.burnDps <= 0) return;
            const now = GameRules.GetGameTime();
            const elapsed = now + math.min(0, this.GetRemainingTime()) - this.lastTickAt;
            this.lastTickAt = now;
            if (elapsed <= 0) return;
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
            if (hub !== undefined && !hub.isUnitInActiveCombat(caster, true)) {
                return;
            }
            Tw.dealNoSpellAmpItemDamage(
                caster, victim, ab, this.burnDps * elapsed, DamageTypes.MAGICAL,
                Tw.itemDamageShare(ab.GetAbilityName(), "burn_dps_units"), DamageFlag.PROPERTY_FIRE,
            );
        }
        DeclareFunctions(): ModifierFunction[] {
            return (M.starforgeBurnFuncs ??= [
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.TOOLTIP,
            ]);
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return -this.burnSlow;
        }
        OnTooltip(): number {
            return this.burnSlow;
        }
    }
}
registerTimewarpedItemsGroupF4();

if (Tw.IS_SRV) {
    Tw.registerPakItemHookSpecs(M.pakHookSpecs);
}
