/**
 * Body Forge Engine (`core/body_forge_engine.ts`):
 * Pure Body Forge progression (token drafts, furnace heat tiers, epic pity, focus preferences,
 * masteries, gold rerolls, optional score-to-token exchange, bulk auto-forge, and earned XP).
 * Decoupled from Sanctuary 3D statues, bookmarks, doors, and `GameModeHost`:
 * stat commits delegate to `CommanderBuildCommitter`, Boss Relics delegate to `BossRelicController`.
 */

import { BALANCE, BODY_FORGE_STAT_MAP } from "../data/balance_generated";
import { HERO_BASE_MANA } from "../data/hero_birth_generated";
import { reloadable } from "../lib/tstl-utils";
import { RPG_ATTRIBUTES_GEN } from "../shared/rpg_attributes_generated";
import * as ForgeCat from "./body_forge_catalog";
import type {
    CommanderArchetypeProfile,
    EffectiveBodyForgeStats,
    LegendarySpec,
    StatSpec,
} from "./body_forge_catalog";
import type { BossRelicController } from "./boss_relic_controller";
import {
    CommanderBuildCommitter,
    buildBatHud,
    computeCommanderTotalItemPotencyPct,
} from "./commander_build_commit";
import { getRuntimeHost, isCombatActive } from "./combat_runtime_host";
import { fmtServerDisp, goldText, publishTable } from "./numeric_text";
import * as PerfTrace from "./perf_trace";
import { SeededRng } from "./seeded_rng";
import { UnitStateSoA, uEntIdx } from "./unit_state_soa";

export type { EffectiveBodyForgeStats } from "./body_forge_catalog";

export interface RawForgeAccum {
    str: number;
    agi: number;
    int: number;
    atk: number;
    atk_speed: number;
    hp: number;
    mp: number;
    hp_regen: number;
    mana_regen: number;
    armor: number;
    evasion: number;
    move_speed: number;
    buff_dur_pct: number;
    debuff_dur_pct: number;
    gold_gained: number;
    xp_gained: number;
    atk_range: number;
    cast_range: number;
    aoe_bonus: number;
    bat_reduction: number;
    ms_max: number;
}

export interface BodyForgeNetMasks {
    readonly state: number;
    readonly bodyForge: number;
    readonly omg: number;
    readonly omgUpgrades: number;
    readonly timewarp: number;
}

export interface BodyForgeHooks {
    grantForgeXp(xp: number, deferSync: boolean): boolean;
    onPostForgeLevelUp?(deferSync: boolean): void;
    getArchetypeSlotBalance(): { passiveOrAtkSlots: number; activeSpellSlots: number };
    getScoreBalance?(): number;
    trySpendScore?(cost: number): boolean;
    onRefreshModifiers?(): void;
    flushNetTables?(): void;
    getForgeStreams?(): { forgeRarity: SeededRng; forgeStat: SeededRng; forgeLegendary: SeededRng };
    getRelics?(): BossRelicController | undefined;
    getBuildCommitter?(): CommanderBuildCommitter | undefined;
    readonly netMasks?: BodyForgeNetMasks;
}

const FX_QUENCH_BURST = "particles/units/heroes/hero_jakiro/jakiro_liquid_fire_explosion.vpcf";
const FORGE_OPTION_INDICES = [0, 1, 2, 3, 4] as const;

export type BodyForgeBalanceCfg = typeof BALANCE.bodyForge;

function getCfg(): BodyForgeBalanceCfg {
    return BALANCE.bodyForge;
}

function makeZeroRawAccum(): RawForgeAccum {
    return {
        str: 0,
        agi: 0,
        int: 0,
        atk: 0,
        atk_speed: 0,
        hp: 0,
        mp: 0,
        hp_regen: 0,
        mana_regen: 0,
        armor: 0,
        evasion: 0,
        move_speed: 0,
        buff_dur_pct: 0,
        debuff_dur_pct: 0,
        gold_gained: 0,
        xp_gained: 0,
        atk_range: 0,
        cast_range: 0,
        aoe_bonus: 0,
        bat_reduction: 0,
        ms_max: 0,
    };
}

function makeZeroPickCounts(): Record<OtBodyForgeStatId, number> {
    const out = {} as Record<OtBodyForgeStatId, number>;
    for (let i = 0; i < ForgeCat.STAT_SPECS.length; i++) {
        out[ForgeCat.STAT_SPECS[i].id] = 0;
    }
    return out;
}

function clampNum(v: number, lo: number, hi: number): number {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

@reloadable
export class BodyForgeEngine {
    private rev = 0;
    private draftRev = 0;
    private freeTokens = 0;
    private totalForges = 0;
    private preference = 0;
    private masteryMask = 0;
    private retainedOption = -1;
    private streakCommon = 0;
    private distinctMask = 0;
    private legendaryMask = 0;
    private freeReforgesProc = 0;
    private defensivePickCount = 0;
    private rollsWithoutEpicPlus = 0;
    private optionsOpen = false;
    private currentOptions: OtBodyForgeOptionPayload[] = [];
    private raw: RawForgeAccum = makeZeroRawAccum();
    private pickCounts: Record<OtBodyForgeStatId, number> = makeZeroPickCounts();
    private scoreTokenBuysActIdx = -1;
    private scoreTokenBuysUsedInAct = 0;
    private hudLedger?: Record<string, string>;
    private hooks?: BodyForgeHooks;
    private readonly fallbackRng = new SeededRng(1);
    private readonly fallbackCommitter = new CommanderBuildCommitter();

    private cachedEff: EffectiveBodyForgeStats = {
        str: 0,
        agi: 0,
        int: 0,
        atk: 0,
        asFlat: 0,
        hp: 0,
        mp: 0,
        hpRegen: 0,
        manaRegen: 0,
        armor: 0,
        evasionPct: 0,
        msFlat: 0,
        buffDurPct: 0,
        debuffDurPct: 0,
        goldGained: 0,
        xpGained: 0,
        atkRange: 0,
        castRange: 0,
        aoeBonus: 0,
        batReduction: 0,
        msMaxBonus: 0,
    };

    public SetHooks(hooks: BodyForgeHooks): void {
        this.hooks = hooks;
    }

    private bumpDraftRev(): void {
        this.draftRev = this.rev + 1;
    }

    private isStaleDraftRev(clientRev: number | undefined): boolean {
        return clientRev !== undefined && clientRev > 0 && (clientRev < this.draftRev || clientRev > this.rev);
    }

    private markDirty(mask: number): void {
        if (mask !== 0) {
            getRuntimeHost()?.markNetDirty(mask);
        }
    }

    private flush(): void {
        if (this.hooks?.flushNetTables !== undefined) {
            this.hooks.flushNetTables();
        }
    }

    private getCommitter(): CommanderBuildCommitter {
        return this.hooks?.getBuildCommitter?.() ?? this.fallbackCommitter;
    }

    private getRelics(): BossRelicController | undefined {
        return this.hooks?.getRelics?.();
    }

    private getMasks(): BodyForgeNetMasks {
        return (
            this.hooks?.netMasks ?? {
                state: 1,
                bodyForge: 0,
                omg: 0,
                omgUpgrades: 0,
                timewarp: 0,
            }
        );
    }

    private canUseNow(): boolean {
        return !isCombatActive();
    }

    public ResetForNewRun(seed?: number): void {
        if (seed !== undefined) {
            this.fallbackRng.reseed(seed);
        }
        this.freeTokens = math.max(0, math.floor(BALANCE.economy.startingForgeTokens));
        this.totalForges = 0;
        this.preference = 0;
        this.masteryMask = 0;
        this.retainedOption = -1;
        this.streakCommon = 0;
        this.distinctMask = 0;
        this.legendaryMask = 0;
        this.freeReforgesProc = 0;
        this.defensivePickCount = 0;
        this.rollsWithoutEpicPlus = 0;
        this.optionsOpen = false;
        this.currentOptions = [];
        this.bumpDraftRev();
        this.raw = makeZeroRawAccum();
        for (let i = 0; i < ForgeCat.STAT_SPECS.length; i++) {
            this.pickCounts[ForgeCat.STAT_SPECS[i].id] = 0;
        }
        this.scoreTokenBuysActIdx = -1;
        this.scoreTokenBuysUsedInAct = 0;
        this.hudLedger = undefined;
        this.getCommitter().Reset();
        this.RecomputeEffectiveStats();
    }

    public DispatchUiEvent(evName: string, ev: Record<string, unknown>): void {
        if (evName === "ot_body_forge_open") {
            this.OnOpenEvent();
        } else if (evName === "ot_body_forge_roll_free") {
            this.OnRollFreeTokenEvent();
        } else if (evName === "ot_body_forge_reroll_options") {
            const expectedRev = typeof ev.expected_rev === "number" ? math.floor(ev.expected_rev) : undefined;
            this.OnRerollOptionsWithGold(expectedRev);
        } else if (evName === "ot_body_forge_buy_token_score") {
            this.OnBuyTokenWithScore();
        } else if (evName === "ot_body_forge_choose") {
            const idx = typeof ev.option_index === "number" ? math.floor(ev.option_index) : -1;
            const reqRev = typeof ev.rev === "number" ? math.floor(ev.rev) : undefined;
            this.OnChooseOptionEvent(idx, reqRev);
        } else if (evName === "ot_body_forge_bulk") {
            const expectedRev = typeof ev.expected_rev === "number" ? math.floor(ev.expected_rev) : undefined;
            this.OnBulkForgeEvent({ expected_rev: expectedRev });
        } else if (evName === "ot_body_forge_style") {
            this.OnForgeStyle(ev.action, ev.index, ev.rev);
        }
    }

    public GrantFreeTokens(count: number): void {
        const add = math.max(0, math.floor(count));
        if (add > 0) {
            this.freeTokens += add;
        }
    }

    public GetFreeTokens(): number {
        return this.freeTokens;
    }

    public GetTotalForges(): number {
        return this.totalForges;
    }

    public GetCommanderEffectiveStats(): EffectiveBodyForgeStats {
        return this.cachedEff;
    }

    public RecomputeEffectiveStats(): EffectiveBodyForgeStats {
        this.hudLedger = undefined;
        const r = this.raw;
        const out = this.cachedEff;
        const cfg = getCfg();
        const sm = BODY_FORGE_STAT_MAP;
        const lm = ForgeCat.LEGENDARY_SPEC_MAP;

        out.str = r.str;
        out.agi = r.agi;
        out.int = r.int;
        out.atk = r.atk;
        out.asFlat = r.atk_speed;
        out.hp = r.hp;
        out.mp = r.mp;
        out.hpRegen = r.hp_regen;
        out.manaRegen = r.mana_regen;
        out.armor = r.armor;
        out.evasionPct = math.min(sm.evasion.capA!, r.evasion);
        out.msFlat = math.min(sm.move_speed.capA!, r.move_speed);
        const buffDurCap = math.min(sm.buff_duration.capA!, cfg.durationCapPct);
        const debuffDurCap = math.min(sm.debuff_duration.capA!, cfg.durationCapPct);
        out.buffDurPct = buffDurCap > 0 ? math.min(buffDurCap, r.buff_dur_pct) : 0;
        out.debuffDurPct = debuffDurCap > 0 ? math.min(debuffDurCap, r.debuff_dur_pct) : 0;
        out.goldGained = r.gold_gained;
        out.xpGained = r.xp_gained;
        out.atkRange = math.min(lm.attack_range.cap!, r.atk_range);
        out.castRange = math.min(lm.cast_range.cap!, r.cast_range);
        out.aoeBonus = math.min(lm.aoe_effect.cap!, r.aoe_bonus);
        out.batReduction = math.min(lm.bat_reduction.cap!, r.bat_reduction);
        out.msMaxBonus = math.min(lm.movespeed_max.cap!, r.ms_max);
        return out;
    }

    public ApplyCommanderStats(cmd: CDOTA_BaseNPC_Hero): void {
        this.getCommitter().ApplyCommanderStats(cmd, this.cachedEff, this.getRelics());
    }

    public GetCommanderHudCdrPct(cmd?: CDOTA_BaseNPC_Hero): number {
        return this.getCommitter().GetCommanderHudCdrPct(cmd ?? getRuntimeHost()?.getCommander());
    }

    public GetCommanderTotalItemPotencyPct(cmd?: CDOTA_BaseNPC_Hero): number {
        return computeCommanderTotalItemPotencyPct(cmd ?? getRuntimeHost()?.getCommander());
    }

    private isStatRetired(id: OtBodyForgeStatId): boolean {
        const eff = this.cachedEff;
        const sp = BODY_FORGE_STAT_MAP[id];
        if (id === "xp") {
            return this.getCommanderXpHeadroom().xpToMax <= BALANCE.bodyForge.fixedXpPerForge;
        }
        if (id === "mp" || id === "mana_regen") {
            const cmd = getRuntimeHost()?.getCommander();
            const npc = cmd !== undefined && !cmd.IsNull() ? cmd.GetUnitName() : "";
            return (
                npc !== "" &&
                (HERO_BASE_MANA[npc] === 0 || RPG_ATTRIBUTES_GEN.zeroManaHeroes.indexOf(npc) >= 0)
            );
        }
        if (id === "evasion") return eff.evasionPct >= sp.capA!;
        if (id === "move_speed") return eff.msFlat >= sp.capA!;
        if (id === "buff_duration") {
            const cap = math.min(sp.capA!, getCfg().durationCapPct);
            return cap <= 0 || eff.buffDurPct >= cap;
        }
        if (id === "debuff_duration") {
            const cap = math.min(sp.capA!, getCfg().durationCapPct);
            return cap <= 0 || eff.debuffDurPct >= cap;
        }
        return false;
    }

    private isLegendaryRetired(id: OtBodyForgeLegendaryId): boolean {
        const eff = this.cachedEff;
        const sp = ForgeCat.LEGENDARY_SPEC_MAP[id];
        if (id === "attack_range") return eff.atkRange >= sp.cap!;
        if (id === "cast_range") return eff.castRange >= sp.cap!;
        if (id === "aoe_effect") return eff.aoeBonus >= sp.cap!;
        if (id === "bat_reduction") return eff.batReduction >= sp.cap!;
        if (id === "movespeed_max") return eff.msMaxBonus >= sp.cap!;
        return false;
    }

    public ComputeFurnaceHeat(): {
        heat: number;
        tier: 1 | 2 | 3 | 4 | 5 | 6;
        nextReq: number;
        odds: readonly number[];
    } {
        const cfg = getCfg();
        const heat = this.totalForges;
        const th = cfg.heatThresholds;
        let tier: 1 | 2 | 3 | 4 | 5 | 6 = 1;
        for (let tIdx = 5; tIdx >= 0; tIdx--) {
            if (heat >= th[tIdx]) {
                tier = (tIdx + 1) as 1 | 2 | 3 | 4 | 5 | 6;
                break;
            }
        }
        const nextReq = th[math.min(tier, th.length - 1)];
        const odds = cfg.furnaceOdds[tier - 1];
        return { heat, tier, nextReq, odds };
    }

    private bitCount(mask: number): number {
        let count = 0;
        while (mask > 0) {
            mask &= mask - 1;
            count++;
        }
        return count;
    }

    private hasPendingMastery(): boolean {
        const threshold = BALANCE.bodyForge.masteryThresholds[this.bitCount(this.masteryMask)];
        return threshold !== undefined && this.totalForges >= threshold;
    }

    private hasMastery(index: number): boolean {
        return (this.masteryMask & (1 << index)) !== 0;
    }

    public OnForgeStyle(action: unknown, index: unknown, rev: unknown): void {
        if (
            !this.canUseNow() ||
            typeof index !== "number" ||
            index !== math.floor(index) ||
            index < 0 ||
            typeof rev !== "number" ||
            rev <= 0 ||
            this.isStaleDraftRev(rev)
        ) {
            return;
        }
        if (action === "preference") {
            if (index >= BALANCE.bodyForge.forgeFamilies.length) return;
            this.preference = index;
        } else if (action === "mastery") {
            if (
                index >= BALANCE.bodyForge.masteryNames.length ||
                this.hasMastery(index) ||
                this.optionsOpen ||
                !this.hasPendingMastery()
            ) {
                return;
            }
            this.masteryMask |= 1 << index;
            EmitGlobalSound("General.ButtonClick");
        } else if (action === "retain") {
            if (!this.hasMastery(0) || !this.optionsOpen || index >= this.currentOptions.length) return;
            this.retainedOption = this.retainedOption === index ? -1 : index;
        } else {
            return;
        }
        this.bumpDraftRev();
        this.markDirty(this.getMasks().bodyForge);
        this.flush();
    }

    private rollStatValues(id: OtBodyForgeStatId, rarity: OtBodyForgeRarity): { v1: number; specialized: boolean } {
        const specialized =
            this.hasMastery(4) && (this.pickCounts[id] + 1) % BALANCE.bodyForge.specialtyInterval === 0;
        let v1 = ForgeCat.nominalGrant(id, rarity, specialized);
        if (id === "evasion" || id === "move_speed") {
            v1 = math.max(0, math.min(v1, BODY_FORGE_STAT_MAP[id].capA! - this.raw[id]));
        } else if (id === "buff_duration") {
            const cap = math.min(BODY_FORGE_STAT_MAP.buff_duration.capA!, getCfg().durationCapPct);
            v1 = math.max(0, math.min(v1, cap - this.raw.buff_dur_pct));
        } else if (id === "debuff_duration") {
            const cap = math.min(BODY_FORGE_STAT_MAP.debuff_duration.capA!, getCfg().durationCapPct);
            v1 = math.max(0, math.min(v1, cap - this.raw.debuff_dur_pct));
        }
        return { v1, specialized };
    }

    private legendaryGrant(sp: LegendarySpec): number {
        const id = sp.id;
        if (id === "free_reforge") return sp.val;
        const field =
            id === "attack_range"
                ? "atk_range"
                : id === "aoe_effect"
                  ? "aoe_bonus"
                  : id === "movespeed_max"
                    ? "ms_max"
                    : id;
        const rem = sp.cap! - this.raw[field];
        const cleanRem = id === "bat_reduction" ? math.floor(rem * 100 + 0.5) / 100 : rem;
        return math.max(0, math.min(sp.val, cleanRem));
    }

    private getStreams(): { forgeRarity: SeededRng; forgeStat: SeededRng; forgeLegendary: SeededRng } {
        return (
            this.hooks?.getForgeStreams?.() ?? {
                forgeRarity: this.fallbackRng,
                forgeStat: this.fallbackRng,
                forgeLegendary: this.fallbackRng,
            }
        );
    }

    private rollSingleRarity(rng: SeededRng, odds: readonly number[]): OtBodyForgeRarity {
        const r = rng.nextInt(1, 100);
        const c0 = odds[0];
        const c1 = c0 + odds[1];
        const c2 = c1 + odds[2];
        if (r <= c0) return "common";
        if (r <= c1) return "rare";
        if (r <= c2) return "epic";
        return "legendary";
    }

    private rollDraftOptions(): OtBodyForgeOptionPayload[] {
        const cfg = getCfg();
        const streams = this.getStreams();
        const heatInfo = this.computeFurnaceHeatAndProfile();
        const profile = heatInfo.profile;
        const needSurvival =
            this.totalForges >= cfg.needSurvivalMinForges &&
            this.defensivePickCount < this.totalForges * cfg.needSurvivalDefRatio;

        const preferred = cfg.forgeFamilies[this.preference].stats;
        const bias = this.preference > 0 && streams.forgeStat.nextInt(1, 100) <= cfg.focusOfferChance;
        const held = this.retainedOption >= 0 ? this.currentOptions[this.retainedOption] : undefined;
        this.retainedOption = -1;
        const rarities: OtBodyForgeRarity[] = [];
        let hasEpicPlus = false;
        for (const i of FORGE_OPTION_INDICES) {
            const rarity = held?.option_index === i ? held.rarity : this.rollSingleRarity(streams.forgeRarity, heatInfo.odds);
            rarities[i] = rarity;
            if (rarity === "epic" || rarity === "legendary") hasEpicPlus = true;
        }
        if (this.hasMastery(2) && this.streakCommon >= cfg.temperStreak) {
            for (const idx of FORGE_OPTION_INDICES) {
                if (idx === held?.option_index || rarities[idx] === "legendary" || rarities[idx] === "epic") continue;
                rarities[idx] = rarities[idx] === "common" ? "rare" : "epic";
                if (rarities[idx] === "epic") hasEpicPlus = true;
                this.streakCommon = 0;
                break;
            }
        }
        if (!hasEpicPlus) {
            this.rollsWithoutEpicPlus += 1;
            if (this.rollsWithoutEpicPlus >= cfg.epicPityRolls) {
                let pityIdx = streams.forgeRarity.nextInt(0, rarities.length - (held ? 2 : 1));
                if (held && pityIdx >= held.option_index) pityIdx++;
                rarities[pityIdx] = "epic";
                hasEpicPlus = true;
            }
        }
        if (hasEpicPlus) this.rollsWithoutEpicPlus = 0;

        const usedStats: Record<string, boolean | undefined> = {};
        const usedLegs: Record<string, boolean | undefined> = {};
        const options: OtBodyForgeOptionPayload[] = [];
        if (held?.stat_a !== undefined) usedStats[held.stat_a] = true;
        if (held?.leg_id !== undefined) usedLegs[held.leg_id] = true;
        for (const optIdx of FORGE_OPTION_INDICES) {
            if (held?.option_index === optIdx) {
                options.push(held);
                continue;
            }
            const rarity = rarities[optIdx];
            const pool: StatSpec[] = [];
            for (let s = 0; s < ForgeCat.STAT_SPECS.length; s++) {
                const sp = ForgeCat.STAT_SPECS[s];
                if (usedStats[sp.id] !== true && !this.isStatRetired(sp.id)) pool.push(sp);
            }
            if (pool.length === 0) {
                for (let s = 0; s < ForgeCat.STAT_SPECS.length; s++) {
                    const sp = ForgeCat.STAT_SPECS[s];
                    if (!this.isStatRetired(sp.id)) pool.push(sp);
                }
            }
            let rolePool: StatSpec[] = [];
            let role = "";
            if (optIdx === 1 && bias) {
                role = "偏好";
                rolePool = pool.filter((sp) => preferred.indexOf(sp.id) >= 0);
            } else if (optIdx === 0) {
                role = "主属性";
                rolePool = pool.filter((sp) =>
                    profile.primaryAttr === "all"
                        ? cfg.forgeFamilies[0].stats.indexOf(sp.id) >= 0
                        : sp.id === profile.primaryAttr,
                );
            } else if (
                optIdx === 2 ||
                (optIdx === 3 && this.hasMastery(1) && (this.totalForges + 1) % cfg.defenseInterval === 0)
            ) {
                role = "防御";
                rolePool = pool.filter((sp) => sp.isDefense);
            }
            const chosen =
                ForgeCat.pickWeightedStatSpec(streams.forgeStat, rolePool.length > 0 ? rolePool : pool, profile, needSurvival) ??
                ForgeCat.STAT_SPEC_MAP.atk;
            usedStats[chosen.id] = true;

            const rolled = this.rollStatValues(chosen.id, rarity);
            if (chosen.id === "xp") {
                rolled.v1 = math.min(rolled.v1, this.getCommanderXpHeadroom().xpToMax - cfg.fixedXpPerForge);
            }
            const opt: OtBodyForgeOptionPayload = {
                option_index: optIdx,
                rarity,
                stat_a: chosen.id,
                offer_role: rolePool.length > 0 ? role : undefined,
                specialized: rolled.specialized ? 1 : undefined,
                val_a: rolled.v1,
            };

            if (rarity === "legendary") {
                const legPool: LegendarySpec[] = [];
                for (let li = 0; li < ForgeCat.LEGENDARY_SPECS.length; li++) {
                    const lp = ForgeCat.LEGENDARY_SPECS[li];
                    if (usedLegs[lp.id] !== true && !this.isLegendaryRetired(lp.id)) legPool.push(lp);
                }
                if (legPool.length === 0) {
                    for (let li = 0; li < ForgeCat.LEGENDARY_SPECS.length; li++) {
                        const lp = ForgeCat.LEGENDARY_SPECS[li];
                        if (!this.isLegendaryRetired(lp.id)) legPool.push(lp);
                    }
                }
                const fresh = legPool.filter(
                    (leg) => (this.legendaryMask & (1 << ForgeCat.LEGENDARY_SPECS.indexOf(leg))) === 0,
                );
                if (fresh.length === 0) this.legendaryMask = 0;
                const chosenLeg =
                    ForgeCat.pickWeightedLegendarySpec(
                        streams.forgeLegendary,
                        fresh.length > 0 ? fresh : legPool,
                        profile,
                        needSurvival,
                    ) ?? ForgeCat.LEGENDARY_SPEC_MAP.free_reforge;
                this.legendaryMask |= 1 << ForgeCat.LEGENDARY_SPECS.indexOf(chosenLeg);
                usedLegs[chosenLeg.id] = true;
                opt.leg_id = chosenLeg.id;
                opt.leg_val = this.legendaryGrant(chosenLeg);
            }
            options.push(opt);
        }
        return options;
    }

    private computeFurnaceHeatAndProfile() {
        const heat = this.ComputeFurnaceHeat();
        return { odds: heat.odds, profile: this.computeCommanderArchetypeProfile() };
    }

    private applyStatGrantToRaw(id: OtBodyForgeStatId, v1: number, deferXpSync: boolean): boolean {
        this.pickCounts[id] = (this.pickCounts[id] ?? 0) + 1;
        if (ForgeCat.STAT_SPEC_MAP[id]?.isDefense) {
            this.defensivePickCount += 1;
        }
        const r = this.raw;
        const sp = BODY_FORGE_STAT_MAP[id];
        if (id === "gold") {
            if (v1 > 0) {
                const amount = math.max(1, math.floor(v1));
                r.gold_gained += amount;
                getRuntimeHost()?.grantGold(amount, "body_forge");
            }
        } else if (id === "xp") {
            const cmd = getRuntimeHost()?.getCommander();
            if (v1 > 0 && cmd !== undefined && !cmd.IsNull() && cmd.GetLevel() < getCfg().customHeroXpTable.length) {
                r.xp_gained += v1;
                return this.hooks?.grantForgeXp(v1, deferXpSync) ?? false;
            }
        } else if (id === "all_stats") {
            r.str += v1;
            r.agi += v1;
            r.int += v1;
        } else {
            const field = id === "buff_duration" ? "buff_dur_pct" : id === "debuff_duration" ? "debuff_dur_pct" : id;
            const total = r[field] + v1;
            if (id === "evasion" || id === "move_speed") {
                r[field] = math.min(sp.capA!, total);
            } else if (id === "buff_duration" || id === "debuff_duration") {
                const cap = math.min(sp.capA!, getCfg().durationCapPct);
                r[field] = cap > 0 ? math.min(cap, total) : 0;
            } else {
                r[field] = total;
            }
        }
        return false;
    }

    private applyLegendaryGrantToRaw(legId: OtBodyForgeLegendaryId, offered?: number): void {
        const r = this.raw;
        const sp = ForgeCat.LEGENDARY_SPEC_MAP[legId];
        const amount = offered ?? this.legendaryGrant(sp);
        if (legId === "free_reforge") {
            this.freeTokens += amount;
            this.freeReforgesProc += 1;
        } else {
            const field =
                legId === "attack_range"
                    ? "atk_range"
                    : legId === "aoe_effect"
                      ? "aoe_bonus"
                      : legId === "movespeed_max"
                        ? "ms_max"
                        : legId;
            const next = r[field] + amount;
            const cleanNext = legId === "bat_reduction" ? math.floor(next * 100 + 0.5) / 100 : next;
            r[field] = math.min(sp.cap!, cleanNext);
        }
    }

    private commitOptionChoice(
        opt: OtBodyForgeOptionPayload,
        deferXpSync: boolean,
    ): { wasHighImpact: boolean; leveledUp: boolean } {
        this.totalForges += 1;
        this.retainedOption = -1;
        if (this.hasMastery(2)) {
            this.streakCommon = opt.rarity === "common" || opt.rarity === "rare" ? this.streakCommon + 1 : 0;
        }
        if (this.hasMastery(3)) {
            this.distinctMask |= 1 << ForgeCat.STAT_SPECS.indexOf(ForgeCat.STAT_SPEC_MAP[opt.stat_a]);
            if (this.bitCount(this.distinctMask) >= BALANCE.bodyForge.diversityTarget) {
                this.distinctMask = 0;
                this.freeTokens++;
            }
        }
        const wasHighImpact = opt.rarity === "legendary";
        let leveledUp = false;

        const cfg = getCfg();
        const fixedXp = math.min(this.getCommanderXpHeadroom().xpToMax, cfg.fixedXpPerForge);
        const cmd = getRuntimeHost()?.getCommander();
        if (fixedXp > 0 && cmd !== undefined && !cmd.IsNull() && cmd.GetLevel() < cfg.customHeroXpTable.length) {
            this.raw.xp_gained += fixedXp;
            if (this.hooks?.grantForgeXp(fixedXp, deferXpSync)) {
                leveledUp = true;
            }
        }
        if (this.applyStatGrantToRaw(opt.stat_a, opt.val_a, deferXpSync)) leveledUp = true;
        if (opt.leg_id !== undefined) {
            this.applyLegendaryGrantToRaw(opt.leg_id, opt.leg_val);
        }
        this.RecomputeEffectiveStats();
        return { wasHighImpact, leveledUp };
    }

    private getScoreTokenBuysRemaining(cfg: BodyForgeBalanceCfg): { left: number; max: number } {
        const maxBuys = math.max(1, math.floor(cfg.maxScoreTokenBuysPerAct));
        const actIdx = getRuntimeHost()?.getAct() ?? 1;
        const used = actIdx === this.scoreTokenBuysActIdx ? this.scoreTokenBuysUsedInAct : 0;
        return { left: math.max(0, maxBuys - used), max: maxBuys };
    }

    public OnOpenEvent(): void {
        if (!this.canUseNow()) return;
        this.markDirty(this.getMasks().bodyForge);
        this.flush();
    }

    public OnRollFreeTokenEvent(): void {
        const host = getRuntimeHost();
        if (!this.canUseNow()) {
            host?.sendToast("战斗中无法锻体", true);
            return;
        }
        if (this.optionsOpen || this.hasPendingMastery() || this.freeTokens <= 0) {
            this.markDirty(this.getMasks().bodyForge);
            this.flush();
            return;
        }
        this.freeTokens -= 1;
        this.currentOptions = this.rollDraftOptions();
        this.optionsOpen = true;
        this.bumpDraftRev();
        EmitGlobalSound("General.ButtonClick");
        this.markDirty(this.getMasks().bodyForge);
        this.flush();
    }

    public OnRerollOptionsWithGold(expectedRev?: number): void {
        const host = getRuntimeHost();
        if (!this.canUseNow()) {
            host?.sendToast("战斗中无法刷新锻体", true);
            return;
        }
        if (!this.optionsOpen) {
            this.markDirty(this.getMasks().bodyForge);
            this.flush();
            return;
        }
        if (this.isStaleDraftRev(expectedRev)) {
            host?.sendToast("属性已更新，请重选", true);
            this.SyncNetTable();
            return;
        }
        const cost = getCfg().optionRerollGoldCost;
        if (!host?.spendGold(cost)) {
            host?.sendToast(`金币不足（需 ${goldText(cost)} 金）`, true);
            return;
        }
        this.currentOptions = this.rollDraftOptions();
        this.bumpDraftRev();
        EmitGlobalSound("General.ButtonClick");
        const masks = this.getMasks();
        this.markDirty(masks.state | masks.bodyForge);
        this.flush();
    }

    public OnBuyTokenWithScore(): void {
        const host = getRuntimeHost();
        if (!this.canUseNow() || !host?.isCommanderReady()) return;
        const cfg = getCfg();
        const actIdx = host.getAct();
        if (actIdx !== this.scoreTokenBuysActIdx) {
            this.scoreTokenBuysActIdx = actIdx;
            this.scoreTokenBuysUsedInAct = 0;
        }
        const maxBuys = math.max(1, math.floor(cfg.maxScoreTokenBuysPerAct));
        if (this.scoreTokenBuysUsedInAct >= maxBuys) {
            host.sendToast(`本幕已兑换 ${maxBuys} 枚锻体令`, true);
            return;
        }
        const cost = math.max(1, math.floor(cfg.scorePerForgeToken));
        if (!this.hooks?.trySpendScore?.(cost)) {
            host.sendToast(`积分不足（需 ${cost} 分）`, true);
            return;
        }
        this.scoreTokenBuysUsedInAct += 1;
        this.freeTokens += 1;
        EmitGlobalSound("Relic.Received");
        const masks = this.getMasks();
        this.markDirty(masks.bodyForge | masks.timewarp | masks.state);
        this.flush();
    }

    public OnChooseOptionEvent(optionIdx: number, reqRev?: number): void {
        const host = getRuntimeHost();
        if (!this.canUseNow() || !this.optionsOpen) return;
        if (this.isStaleDraftRev(reqRev)) {
            host?.sendToast("属性已更新，请重选", true);
            this.SyncNetTable();
            return;
        }
        if (optionIdx < 0 || optionIdx >= this.currentOptions.length) return;
        const chosen = this.currentOptions[optionIdx];
        if (chosen === undefined) return;

        this.optionsOpen = false;
        const outcome = this.commitOptionChoice(chosen, true);
        if (outcome.leveledUp) {
            this.hooks?.onPostForgeLevelUp?.(true);
        }
        if (this.freeTokens > 0 && !this.hasPendingMastery()) {
            this.freeTokens -= 1;
            this.currentOptions = this.rollDraftOptions();
            this.optionsOpen = true;
        } else {
            this.currentOptions = [];
            this.optionsOpen = false;
        }
        this.bumpDraftRev();
        this.PlayForgeStrikeVfx(outcome.wasHighImpact);
        this.hooks?.onRefreshModifiers?.();
        const masks = this.getMasks();
        this.markDirty(
            masks.state | masks.omgUpgrades | masks.bodyForge | (outcome.leveledUp ? masks.omg : 0),
        );
        this.flush();
    }

    private computeCommanderArchetypeProfile(): CommanderArchetypeProfile {
        let primaryAttr: "str" | "agi" | "int" | "all" = "str";
        const cmd = getRuntimeHost()?.getCommander();
        if (cmd !== undefined && !cmd.IsNull()) {
            const pa = cmd.GetPrimaryAttribute();
            if (pa === Attributes.AGILITY) primaryAttr = "agi";
            else if (pa === Attributes.INTELLECT) primaryAttr = "int";
            else if (pa === Attributes.ALL) primaryAttr = "all";
        }
        const bal = this.hooks?.getArchetypeSlotBalance() ?? { passiveOrAtkSlots: 1, activeSpellSlots: 2 };
        const primaryInt = primaryAttr === "int";
        const casterScore = (primaryInt ? 2 : 0) + bal.activeSpellSlots;
        const rightClickScore = (!primaryInt ? 1 : 0) + bal.passiveOrAtkSlots * 2;
        return {
            primaryAttr,
            casterLeaning: casterScore >= rightClickScore,
            rightClickLeaning: rightClickScore >= casterScore - 1,
        };
    }

    private getCommanderXpHeadroom(): { cmdLv: number; xpToMax: number } {
        const xpTable = getCfg().customHeroXpTable;
        const maxXp = xpTable[xpTable.length - 1];
        const cmd = getRuntimeHost()?.getCommander();
        if (cmd === undefined || cmd.IsNull()) return { cmdLv: 2, xpToMax: maxXp - xpTable[1] };
        const cmdLv = clampNum(math.floor(cmd.GetLevel()), 1, xpTable.length);
        if (cmdLv >= xpTable.length) return { cmdLv, xpToMax: 0 };
        const curXp = math.max(xpTable[cmdLv - 1], cmd.GetCurrentXP());
        return { cmdLv, xpToMax: math.max(0, maxXp - curXp) };
    }

    public OnBulkForgeEvent(event?: { expected_rev?: number }): void {
        const host = getRuntimeHost();
        if (!this.canUseNow()) {
            host?.sendToast("战斗中无法批量锻体", true);
            return;
        }
        if (this.hasPendingMastery()) {
            host?.sendToast("请先选择锻体专长", true);
            return;
        }
        if (this.isStaleDraftRev(event?.expected_rev)) {
            host?.sendToast("属性已更新，请重选", true);
            this.SyncNetTable();
            return;
        }

        const profile = this.computeCommanderArchetypeProfile();
        let executed = 0;
        let anyHighImpact = false;
        let anyLeveledUp = false;
        const maxBatch = math.max(1, math.floor(getCfg().maxBulkForges));

        if (this.optionsOpen || this.freeTokens > 0) {
            if (this.optionsOpen && this.currentOptions.length > 0) {
                const xpHead = this.getCommanderXpHeadroom();
                const pickIdx = ForgeCat.pickBestBulkOptionIndex(
                    this.currentOptions,
                    this.cachedEff,
                    this.pickCounts,
                    this.totalForges,
                    this.defensivePickCount,
                    profile,
                    xpHead.cmdLv,
                    xpHead.xpToMax,
                    this.preference,
                );
                const openOpts = this.currentOptions;
                this.currentOptions = [];
                this.optionsOpen = false;
                const res = this.commitOptionChoice(openOpts[pickIdx], true);
                if (res.wasHighImpact) anyHighImpact = true;
                if (res.leveledUp) anyLeveledUp = true;
                executed += 1;
            }
            while (this.freeTokens > 0 && executed < maxBatch && !this.hasPendingMastery()) {
                this.freeTokens -= 1;
                const rolled = this.rollDraftOptions();
                const xpHead = this.getCommanderXpHeadroom();
                const pickIdx = ForgeCat.pickBestBulkOptionIndex(
                    rolled,
                    this.cachedEff,
                    this.pickCounts,
                    this.totalForges,
                    this.defensivePickCount,
                    profile,
                    xpHead.cmdLv,
                    xpHead.xpToMax,
                    this.preference,
                );
                const res = this.commitOptionChoice(rolled[pickIdx], true);
                if (res.wasHighImpact) anyHighImpact = true;
                if (res.leveledUp) anyLeveledUp = true;
                executed += 1;
            }
        } else {
            host?.sendToast("当前无可用锻体令", true);
            return;
        }

        if (executed <= 0) return;
        if (anyLeveledUp) {
            this.hooks?.onPostForgeLevelUp?.(true);
        }
        this.bumpDraftRev();
        this.PlayForgeStrikeVfx(anyHighImpact || executed >= 3);
        this.hooks?.onRefreshModifiers?.();
        const masks = this.getMasks();
        this.markDirty(masks.state | masks.omgUpgrades | masks.bodyForge | (anyLeveledUp ? masks.omg : 0));
        this.flush();
    }

    public PlayForgeStrikeVfx(highImpact = false): void {
        const cmd = getRuntimeHost()?.getCommander();
        if (cmd !== undefined && !cmd.IsNull()) {
            const cmdOrigin = cmd.GetAbsOrigin();
            const cmdHitPos = Vector(cmdOrigin.x, cmdOrigin.y, cmdOrigin.z + 68);
            const cmdBurst = ParticleManager.CreateParticle(
                FX_QUENCH_BURST,
                ParticleAttachment.WORLDORIGIN,
                undefined,
            );
            ParticleManager.SetParticleControl(cmdBurst, 0, cmdHitPos);
            ParticleManager.SetParticleControl(cmdBurst, 3, cmdHitPos);
            ParticleManager.ReleaseParticleIndex(cmdBurst);
        }
        EmitGlobalSound("DOTA_Item.HavocHammer.Cast");
        if (highImpact) {
            EmitGlobalSound("DOTA_Item.BlackKingBar.Activate");
        }
    }

    private buildLedgerMap(): Record<string, string> {
        const eff = this.cachedEff;
        return {
            str: `+${fmtServerDisp(eff.str)}`,
            agi: `+${fmtServerDisp(eff.agi)}`,
            int: `+${fmtServerDisp(eff.int)}`,
            all_stats: `+${fmtServerDisp(eff.str)}/+${fmtServerDisp(eff.agi)}/+${fmtServerDisp(eff.int)}`,
            atk: `+${fmtServerDisp(eff.atk)}`,
            atk_speed: `+${fmtServerDisp(eff.asFlat)}`,
            hp: `+${fmtServerDisp(eff.hp)}`,
            mp: `+${fmtServerDisp(eff.mp)}`,
            hp_regen: `+${fmtServerDisp(eff.hpRegen)}/秒`,
            mana_regen: `+${fmtServerDisp(eff.manaRegen)}/秒`,
            armor: `+${fmtServerDisp(eff.armor)}`,
            evasion: `+${fmtServerDisp(eff.evasionPct)}%`,
            move_speed: `+${fmtServerDisp(eff.msFlat)}`,
            buff_duration: `+${fmtServerDisp(eff.buffDurPct)}%`,
            debuff_duration: `+${fmtServerDisp(eff.debuffDurPct)}%`,
            gold: `+${goldText(eff.goldGained)}金`,
            xp: `+${fmtServerDisp(eff.xpGained, 0)}`,
            attack_range: `+${fmtServerDisp(eff.atkRange)}`,
            cast_range: `+${fmtServerDisp(eff.castRange)}`,
            aoe_effect: `+${fmtServerDisp(eff.aoeBonus)}`,
            bat_reduction: eff.batReduction > 0 ? `-${fmtServerDisp(eff.batReduction, 2)} 秒` : "0 秒",
            movespeed_max: `+${fmtServerDisp(eff.msMaxBonus)}`,
        };
    }

    public BuildNetTablePayload(): OtBodyForgeNetTable {
        const cfg = getCfg();
        const heat = this.ComputeFurnaceHeat();
        const buys = this.getScoreTokenBuysRemaining(cfg);
        const optsMap: Record<string, OtBodyForgeOptionPayload> = {};
        if (this.optionsOpen) {
            for (let i = 0; i < this.currentOptions.length; i++) {
                optsMap[tostring(i)] = this.currentOptions[i];
            }
        }
        const cmd = getRuntimeHost()?.getCommander();
        const readyCmd = cmd !== undefined && !cmd.IsNull() ? cmd : undefined;
        const committer = this.getCommitter();
        const relics = this.getRelics();
        const snap = committer.SnapshotLiveCommanderStats(readyCmd, this.cachedEff);
        const idx = readyCmd !== undefined ? uEntIdx(readyCmd) : -1;
        const totalItemPotencyPct =
            math.floor((snap.attrItemPotencyPct + snap.forgedItemPotencyPct + snap.equipItemPotencyPct) * 10 + 0.5) / 10;
        const relicValues = relics !== undefined ? relics.BuildRelicHudValues(readyCmd) : {};
        const bat = buildBatHud(readyCmd, idx);
        const runeCap = relics !== undefined ? relics.GetRuneHistoryCap() : 0;
        const runes = relics !== undefined ? math.min(relics.GetRubickRuneCount(), relicValues.maxRunes ?? runeCap) : 0;

        return {
            rev: this.rev,
            draft_rev: this.draftRev,
            cmd_entindex: idx,
            free_tokens: this.freeTokens,
            preference: this.preference,
            reserved_focus: 0,
            mastery_mask: this.masteryMask,
            mastery_pending: this.hasPendingMastery() ? 1 : 0,
            retained_option: this.retainedOption,
            streak_common: this.streakCommon,
            distinct_stats: this.bitCount(this.distinctMask),
            reroll_gold_cost: cfg.optionRerollGoldCost,
            score_token_cost: math.max(1, math.floor(cfg.scorePerForgeToken)),
            score_balance: this.hooks?.getScoreBalance?.() ?? 0,
            score_token_buys_left: buys.left,
            score_token_buys_max: buys.max,
            total_forges: this.totalForges,
            furnace_tier: heat.tier,
            furnace_heat: heat.heat,
            next_heat_req: heat.nextReq,
            odds_csv: `${heat.odds[0] ?? 0},${heat.odds[1] ?? 0},${heat.odds[2] ?? 0},${heat.odds[3] ?? 0}`,
            eff_buff_dur_pct: this.cachedEff.buffDurPct,
            raw_buff_dur_pct: this.raw.buff_dur_pct,
            eff_debuff_dur_pct: this.cachedEff.debuffDurPct,
            raw_debuff_dur_pct: this.raw.debuff_dur_pct,
            options_open: this.optionsOpen ? 1 : 0,
            options: optsMap,
            ledger: (this.hudLedger ??= this.buildLedgerMap()),
            keystones: relics !== undefined ? relics.BuildKeystonesMap() : {},
            owned_keystones_csv: relics !== undefined ? relics.GetEquippedRelicsCsv() : "",
            legacy_relic_values: relicValues,
            rubick_runes: runes,
            fixed_xp_per_forge: math.min(this.getCommanderXpHeadroom().xpToMax, cfg.fixedXpPerForge),
            cmd_level: snap.level,
            cmd_cur_xp: snap.curXp,
            cmd_level_start_xp: snap.levelStartXp,
            cmd_next_level_xp: snap.nextLevelXp,
            free_reforges_proc: this.freeReforgesProc,
            cmd_primary_attr: snap.primaryAttr,
            cmd_scaling_str: idx >= 0 ? UnitStateSoA.scalingStr[idx] : 0,
            cmd_scaling_agi: idx >= 0 ? UnitStateSoA.scalingAgi[idx] : 0,
            cmd_scaling_int: idx >= 0 ? UnitStateSoA.scalingInt[idx] : 0,
            cmd_total_str: snap.totalStr,
            cmd_total_agi: snap.totalAgi,
            cmd_total_int: snap.totalInt,
            cmd_bonus_str: snap.bonusStr,
            cmd_bonus_agi: snap.bonusAgi,
            cmd_bonus_int: snap.bonusInt,
            cmd_bonus_hp: snap.bonusHp,
            cmd_bonus_mp: snap.bonusMp,
            cmd_bonus_atk: snap.bonusAtk,
            cmd_bonus_as: snap.bonusAs,
            cmd_bonus_armor: snap.bonusArmor,
            cmd_total_armor: snap.totalArmor,
            cmd_mr_pct: snap.mrPct,
            cmd_dr_pct: idx >= 0 ? UnitStateSoA.damageReducPct[idx] : 0,
            cmd_status_res_pct: snap.statusResPct,
            cmd_evasion_pct: snap.evasionPct,
            cmd_attack_lifesteal_pct: idx >= 0 ? UnitStateSoA.attackLifestealPct[idx] : 0,
            cmd_spell_lifesteal_pct: idx >= 0 ? UnitStateSoA.spellLifestealPct[idx] : 0,
            cmd_bonus_ms: snap.bonusMs,
            cmd_hp_regen: snap.hpRegen,
            cmd_mana_regen: snap.manaRegen,
            cmd_atk_range_bonus: snap.atkRangeBonus,
            cmd_cast_range_bonus: snap.castRangeBonus,
            cmd_bat_adjust: snap.batAdjust,
            cmd_bat_total_adjust: bat.cmd_bat_total_adjust,
            cmd_bat_mutable_adjust: bat.cmd_bat_mutable_adjust,
            cmd_bat_sources: bat.cmd_bat_sources,
            cmd_bat_base: bat.cmd_bat_base,
            cmd_bat_effective: bat.cmd_bat_effective,
            cmd_attack_interval: bat.cmd_attack_interval,
            cmd_ms_cap_bonus: snap.msCapBonus,
            cmd_total_spell_amp_pct: snap.totalSpellAmpPct,
            cmd_total_cdr_pct: snap.totalCdrPct,
            cmd_total_aoe: snap.totalAoe,
            attr_spell_amp_frac: idx >= 0 ? UnitStateSoA.attrSpellAmpFrac[idx] : 0,
            attr_item_potency_frac: idx >= 0 ? UnitStateSoA.attrItemPotencyFrac[idx] : 0,
            forged_item_potency_frac: idx >= 0 ? UnitStateSoA.forgedItemPotencyFrac[idx] : 0,
            equip_item_potency_frac: idx >= 0 ? UnitStateSoA.equipItemPotencyFrac[idx] : 0,
            attr_spell_amp_pct: snap.attrSpellAmpPct,
            attr_item_potency_pct: snap.attrItemPotencyPct,
            forged_item_potency_pct: snap.forgedItemPotencyPct,
            equip_item_potency_pct: snap.equipItemPotencyPct,
            total_item_potency_pct: totalItemPotencyPct,
        };
    }

    public SyncNetTable(): void {
        this.rev += 1;
        if (PerfTrace.perfTraceEnabled) PerfTrace.recordNetTableWrite();
        publishTable("ot_body_forge", "commander", this.BuildNetTablePayload());
    }
}
