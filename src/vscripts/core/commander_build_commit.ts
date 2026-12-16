/**
 * Standalone Commander Build-Commit & Live HUD Stat Snapshotter (`core/commander_build_commit.ts`).
 * Extracted cleanly from `body_forge_engine.ts` so RPG stats, Items, Boss Relics, and OMG
 * work identically with or without Body Forge.
 */

import { BALANCE } from "../data/balance_generated";
import { HERO_BASE_MANA } from "../data/hero_birth_generated";
import {
    commitBuildEffects,
    computeCarrierTotalItemPotencyPct,
    refreshCarrierCustomItemSpecials,
    refreshPotencyFollowers,
} from "../items/ot_timewarped_common";
import { reloadable } from "../lib/tstl-utils";
import { applySquadStats, type SquadStatParams, type modifier_ot_squad_stats } from "../modifiers/ot_core_stat_modifiers";
import { computeCommanderTotalAoe, queryCommanderCombatCdrPct } from "../modifiers/ot_omg_modifiers";
import * as Relic from "../shared/legacy_relics";
import { commitAttributeBonuses } from "./attribute_bonus_ledger";
import type { EffectiveBodyForgeStats } from "./body_forge_catalog";
import type { BossRelicController } from "./boss_relic_controller";
import { getRuntimeHost, isCombatActive } from "./combat_runtime_host";
import { OverhaulHooks } from "./overhaul_hooks_bridge";
import * as BearStats from "./spirit_bear_stats";
import { freezeDeploymentAttrBasis, getTempAttrSpellAmpDeltaFrac } from "./temp_attr_ledger";
import { UnitFlag, UnitStateSoA, setUnitFlag, uEntIdx } from "./unit_state_soa";

export type BatHudFields = Required<
    Pick<
        OtBodyForgeNetTable,
        | "cmd_bat_total_adjust"
        | "cmd_bat_mutable_adjust"
        | "cmd_bat_sources"
        | "cmd_bat_base"
        | "cmd_bat_effective"
        | "cmd_attack_interval"
    >
>;

export interface LiveCommanderStatsSnap {
    level: number;
    curXp: number;
    levelStartXp: number;
    nextLevelXp: number;
    primaryAttr: number;
    totalStr: number;
    totalAgi: number;
    totalInt: number;
    bonusStr: number;
    bonusAgi: number;
    bonusInt: number;
    bonusHp: number;
    bonusMp: number;
    bonusAtk: number;
    bonusAs: number;
    bonusArmor: number;
    mrPct: number;
    statusResPct: number;
    evasionPct: number;
    totalArmor: number;
    bonusMs: number;
    hpRegen: number;
    manaRegen: number;
    atkRangeBonus: number;
    castRangeBonus: number;
    batAdjust: number;
    msCapBonus: number;
    totalSpellAmpPct: number;
    totalCdrPct: number;
    totalAoe: number;
    attrSpellAmpPct: number;
    attrItemPotencyPct: number;
    forgedItemPotencyPct: number;
    equipItemPotencyPct: number;
}

const BAT_HUD_SOURCE_KEYS: Record<string, OtBatSourceKey | undefined> = {
    modifier_ot_squad_stats: "forge",
    modifier_ot_tw_butterfly_passive: "butterfly",
    modifier_ot_keystone_fury_body: "fury_body",
};

const ZERO_FORGE_STATS: EffectiveBodyForgeStats = {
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
    atkRange: 0,
    castRange: 0,
    aoeBonus: 0,
    batReduction: 0,
    msMaxBonus: 0,
};

function roundMilli(v: number): number {
    const r = math.floor(v * 1000 + 0.5) / 1000;
    return math.abs(r) < 1e-9 ? 0 : r;
}

function clampNum(v: number, lo: number, hi: number): number {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

function makeZeroLiveStatsSnap(): LiveCommanderStatsSnap {
    const xpTable = BALANCE.bodyForge.customHeroXpTable;
    return {
        level: 2,
        curXp: xpTable[1],
        levelStartXp: xpTable[1],
        nextLevelXp: xpTable[2],
        primaryAttr: 0,
        totalStr: 0,
        totalAgi: 0,
        totalInt: 0,
        bonusStr: 0,
        bonusAgi: 0,
        bonusInt: 0,
        bonusHp: 0,
        bonusMp: 0,
        bonusAtk: 0,
        bonusAs: 0,
        bonusArmor: 0,
        mrPct: 0,
        statusResPct: 0,
        evasionPct: 0,
        totalArmor: 0,
        bonusMs: 0,
        hpRegen: 0,
        manaRegen: 0,
        atkRangeBonus: 0,
        castRangeBonus: 0,
        batAdjust: 0,
        msCapBonus: 0,
        totalSpellAmpPct: 0,
        totalCdrPct: 0,
        totalAoe: 0,
        attrSpellAmpPct: 0,
        attrItemPotencyPct: 0,
        forgedItemPotencyPct: 0,
        equipItemPotencyPct: 0,
    };
}

export function computeCommanderTotalItemPotencyPct(cmd: CDOTA_BaseNPC_Hero | undefined): number {
    return computeCarrierTotalItemPotencyPct(cmd);
}

export function buildBatHud(cmd: CDOTA_BaseNPC_Hero | undefined, idx: number): BatHudFields {
    const out: BatHudFields = {
        cmd_bat_total_adjust: 0,
        cmd_bat_mutable_adjust: 0,
        cmd_bat_sources: {},
        cmd_bat_base: 0,
        cmd_bat_effective: 0,
        cmd_attack_interval: 0,
    };
    if (cmd === undefined || cmd.IsNull() || idx < 0) return out;
    const grants = UnitStateSoA.batAdjustSources[idx];
    let total = 0;
    let mutable = 0;
    if (grants !== undefined) {
        for (let i = 0; i < grants.length; i++) {
            const g = grants[i];
            if (g.source.IsNull() || g.amount === 0) continue;
            const key = BAT_HUD_SOURCE_KEYS[g.source.GetName()] ?? "other";
            out.cmd_bat_sources[key] = roundMilli((out.cmd_bat_sources[key] ?? 0) + g.amount);
            total += g.amount;
            if (g.mutable) mutable += g.amount;
        }
    }
    const base =
        typeof cmd.GetBaseAttackTime === "function"
            ? (cmd as unknown as { GetBaseAttackTime(ignoreMods: boolean): number }).GetBaseAttackTime(true)
            : 0;
    const maxSafe = math.max(0, base - BALANCE.combat.batEngineSafetyFloor);
    const applied = total > maxSafe ? maxSafe : total;
    out.cmd_bat_total_adjust = roundMilli(total);
    out.cmd_bat_mutable_adjust = roundMilli(mutable);
    out.cmd_bat_base = roundMilli(base);
    out.cmd_bat_effective = roundMilli(base - applied);
    out.cmd_attack_interval =
        typeof cmd.GetSecondsPerAttack === "function" ? roundMilli(cmd.GetSecondsPerAttack(true)) : 0;
    return out;
}

@reloadable
export class CommanderBuildCommitter {
    public learnedStats = { str: 0, agi: 0, int: 0 };
    private snapBuild = -1;
    private snapHero = -1;
    private hudCdrPct?: number;
    private readonly scratchLiveSnap: LiveCommanderStatsSnap = makeZeroLiveStatsSnap();
    private readonly scratchModParams: SquadStatParams = {
        hp: 0,
        hpPct: 0,
        hpRegenFlat: 0,
        hpRegenPct: 0,
        mp: 0,
        manaRegenFlat: 0,
        atk: 0,
        as: 0,
        armor: 0,
        mr: 0,
        dr: 0,
        relicDr: 0,
        sp: 0,
        relicSp: 0,
        allDmgPct: 0,
        physBlock: 0,
        str: 0,
        agi: 0,
        int: 0,
        atkRange: 0,
        evasion: 0,
        relicEva: 0,
        msFlat: 0,
        msCapBonus: 0,
        cdrPct: 0,
        manaRedPct: 0,
        aoeBonus: 0,
        castRangeBonus: 0,
        statusResPct: 0,
        batAdjust: 0,
        buffAmpPct: 0,
        debuffAmpPct: 0,
    };

    public Reset(): void {
        this.learnedStats = { str: 0, agi: 0, int: 0 };
        this.snapBuild = -1;
        this.snapHero = -1;
        this.hudCdrPct = undefined;
    }

    public InvalidateSnapshot(): void {
        this.snapBuild = -1;
        this.hudCdrPct = undefined;
    }

    public GetCommanderHudCdrPct(cmd: CDOTA_BaseNPC_Hero | undefined): number {
        if (cmd === undefined || cmd.IsNull()) return 0;
        return (this.hudCdrPct ??= queryCommanderCombatCdrPct(cmd));
    }

    public ApplyCommanderStats(
        cmd: CDOTA_BaseNPC_Hero,
        effIn?: EffectiveBodyForgeStats,
        relics?: BossRelicController,
    ): void {
        if (!IsServer() || cmd.IsNull()) return;
        const eff = effIn ?? ZERO_FORGE_STATS;
        const cIdx = uEntIdx(cmd);
        const derived = BALANCE.combat.derivedStats;
        const prevSquad = cmd.FindModifierByName("modifier_ot_squad_stats") as modifier_ot_squad_stats | undefined;
        const prevSqHp = prevSquad !== undefined && !prevSquad.IsNull() ? (prevSquad.GetModifierHealthBonus() ?? 0) : 0;
        const prevSqStr =
            prevSquad !== undefined && !prevSquad.IsNull() ? (prevSquad.GetModifierBonusStats_Strength() ?? 0) : 0;
        const curHpMult = 1.0 + Relic.value(Relic.worn(cmd, "giant_tread"), "maxHpPct") * 0.01;
        const nonForgeBaseHp =
            BearStats.computeLogicalHeroMaxHp(cmd, prevSquad) / curHpMult - prevSqHp - prevSqStr * derived.hpPerStr;
        const projectedHp = math.max(0, (nonForgeBaseHp + eff.hp + eff.str * derived.hpPerStr) * curHpMult);
        BearStats.validateProjectedHealth(projectedHp, "Commander projected health");

        this.InvalidateSnapshot();
        relics?.InvalidateHudCache();
        commitAttributeBonuses(cmd, eff.str, eff.agi, eff.int, false, this.learnedStats);
        refreshCarrierCustomItemSpecials(cmd);
        refreshPotencyFollowers(cmd);
        const postHpMult = 1.0 + Relic.value(Relic.worn(cmd, "giant_tread"), "maxHpPct") * 0.01;
        BearStats.validateProjectedHealth(
            math.max(0, (nonForgeBaseHp + eff.hp + eff.str * derived.hpPerStr) * postHpMult),
            "Commander projected health",
        );

        const rBonus = relics
            ? relics.ResolveCommanderRelicStatBonuses(cmd, eff.evasionPct)
            : { relicDr: 0, relicSp: 0, relicEva: 0 };

        if (cIdx >= 0) {
            setUnitFlag(cIdx, UnitFlag.IS_COMMANDER | UnitFlag.PERSISTENT);
            UnitStateSoA.bonusHp[cIdx] = eff.hp;
            UnitStateSoA.bonusHpPct[cIdx] = 0;
            UnitStateSoA.bonusHpRegenPct[cIdx] = 0;
            UnitStateSoA.bonusAtk[cIdx] = eff.atk;
            UnitStateSoA.bonusAs[cIdx] = eff.asFlat;
            UnitStateSoA.bonusArmor[cIdx] = eff.armor;
            UnitStateSoA.bonusMr[cIdx] = 0;
            UnitStateSoA.damageReducPct[cIdx] = rBonus.relicDr;
            UnitStateSoA.spellAmpPct[cIdx] = rBonus.relicSp;
            UnitStateSoA.forgedItemPotencyFrac[cIdx] = 0;
            UnitStateSoA.bonusAllDmgPct[cIdx] = 0;
            UnitStateSoA.bonusStr[cIdx] = eff.str;
            UnitStateSoA.bonusAgi[cIdx] = eff.agi;
            UnitStateSoA.bonusInt[cIdx] = eff.int;
            UnitStateSoA.bonusEvasion[cIdx] = eff.evasionPct + rBonus.relicEva;
            UnitStateSoA.bonusAtkRange[cIdx] = eff.atkRange;
            UnitStateSoA.bonusPhysBlock[cIdx] = 0;
            UnitStateSoA.forgedCleavePct[cIdx] = 0;
            UnitStateSoA.manaRechargeAmp[cIdx] = 1.0;
        }

        const mp = this.scratchModParams;
        mp.hp = eff.hp;
        mp.hpPct = 0;
        mp.hpRegenFlat = eff.hpRegen;
        mp.hpRegenPct = 0;
        mp.mp = eff.mp;
        mp.manaRegenFlat = eff.manaRegen;
        mp.atk = eff.atk;
        mp.as = eff.asFlat;
        mp.armor = eff.armor;
        mp.mr = 0;
        mp.dr = 0;
        mp.relicDr = rBonus.relicDr;
        mp.sp = 0;
        mp.relicSp = rBonus.relicSp;
        mp.allDmgPct = 0;
        mp.physBlock = 0;
        mp.str = eff.str;
        mp.agi = eff.agi;
        mp.int = eff.int;
        mp.atkRange = eff.atkRange;
        mp.evasion = eff.evasionPct;
        mp.relicEva = rBonus.relicEva;
        mp.msFlat = eff.msFlat;
        mp.msCapBonus = eff.msMaxBonus;
        mp.cdrPct = 0;
        mp.manaRedPct = 0;
        mp.aoeBonus = eff.aoeBonus;
        mp.castRangeBonus = eff.castRange;
        mp.statusResPct = 0;
        mp.batAdjust = eff.batReduction;
        mp.buffAmpPct = eff.buffDurPct;
        mp.debuffAmpPct = eff.debuffDurPct;
        applySquadStats(cmd, mp);

        cmd.CalculateStatBonus(true);
        if (!isCombatActive()) {
            freezeDeploymentAttrBasis(cmd);
            commitBuildEffects(cmd);
            BearStats.commitSpiritBearBuild(cmd);
        }
        const host = getRuntimeHost();
        if (host !== undefined) {
            if (host.invalidateSelectedUnit !== undefined) host.invalidateSelectedUnit(cIdx);
            if (host.onPermanentBuildCommitted !== undefined) host.onPermanentBuildCommitted();
        }
        if (OverhaulHooks.onPermanentBuildCommitted !== undefined) {
            OverhaulHooks.onPermanentBuildCommitted(cmd);
        }
    }

    public SnapshotLiveCommanderStats(
        cmd: CDOTA_BaseNPC_Hero | undefined,
        effIn?: EffectiveBodyForgeStats,
    ): LiveCommanderStatsSnap {
        const snap = this.scratchLiveSnap;
        const cfg = BALANCE.bodyForge;
        const xpTable = cfg.customHeroXpTable;
        const eff = effIn ?? ZERO_FORGE_STATS;

        if (cmd === undefined || cmd.IsNull()) {
            this.snapHero = -1;
            const lvStart = xpTable[1];
            snap.level = 2;
            snap.curXp = lvStart;
            snap.levelStartXp = lvStart;
            snap.nextLevelXp = xpTable[2];
            snap.primaryAttr = 0;
            snap.totalStr = 0;
            snap.totalAgi = 0;
            snap.totalInt = 0;
            snap.bonusStr = eff.str;
            snap.bonusAgi = eff.agi;
            snap.bonusInt = eff.int;
            snap.bonusHp = eff.hp;
            snap.bonusMp = eff.mp;
            snap.bonusAtk = eff.atk;
            snap.bonusAs = eff.asFlat;
            snap.bonusArmor = eff.armor;
            snap.mrPct = 0;
            snap.statusResPct = 0;
            snap.evasionPct = eff.evasionPct;
            snap.totalArmor = eff.armor;
            snap.bonusMs = eff.msFlat;
            snap.hpRegen = eff.hpRegen;
            snap.manaRegen = eff.manaRegen;
            snap.atkRangeBonus = eff.atkRange;
            snap.castRangeBonus = eff.castRange;
            snap.batAdjust = eff.batReduction;
            snap.msCapBonus = eff.msMaxBonus;
            snap.totalSpellAmpPct = 0;
            snap.totalCdrPct = 0;
            snap.totalAoe = eff.aoeBonus;
            snap.attrSpellAmpPct = 0;
            snap.attrItemPotencyPct = 0;
            snap.forgedItemPotencyPct = 0;
            snap.equipItemPotencyPct = 0;
            return snap;
        }

        const cIdx = uEntIdx(cmd);
        const build = cIdx >= 0 ? UnitStateSoA.buildRevision[cIdx] : 0;
        if (build > 0 && cIdx === this.snapHero && build === this.snapBuild) return snap;
        this.snapHero = cIdx;
        this.snapBuild = build;
        const cmdLv = clampNum(math.floor(cmd.GetLevel()), 1, xpTable.length);
        snap.level = cmdLv;
        snap.levelStartXp = xpTable[cmdLv - 1];
        snap.nextLevelXp = xpTable[math.min(cmdLv, xpTable.length - 1)];
        snap.curXp = math.max(snap.levelStartXp, cmd.GetCurrentXP());

        const pa = typeof cmd.GetPrimaryAttribute === "function" ? (cmd.GetPrimaryAttribute() as number) : 0;
        const tempStr = cIdx >= 0 ? (UnitStateSoA.tempStr[cIdx] ?? 0) : 0;
        const tempAgi = cIdx >= 0 ? (UnitStateSoA.tempAgi[cIdx] ?? 0) : 0;
        const tempInt = cIdx >= 0 ? (UnitStateSoA.tempInt[cIdx] ?? 0) : 0;
        const tempSpellAmpDeltaFrac = getTempAttrSpellAmpDeltaFrac(cmd);
        const liveStr = typeof cmd.GetStrength === "function" ? math.max(0, cmd.GetStrength()) : 0;
        const liveAgi = typeof cmd.GetAgility === "function" ? math.max(0, cmd.GetAgility()) : 0;
        const liveInt = typeof cmd.GetIntellect === "function" ? math.max(0, cmd.GetIntellect(false)) : 0;
        const rawStr = math.max(0, liveStr - tempStr);
        const rawAgi = math.max(0, liveAgi - tempAgi);
        const rawInt = math.max(0, liveInt - tempInt);
        const baseStr = typeof cmd.GetBaseStrength === "function" ? math.max(0, cmd.GetBaseStrength()) : rawStr;
        const baseAgi = typeof cmd.GetBaseAgility === "function" ? math.max(0, cmd.GetBaseAgility()) : rawAgi;
        const baseInt = typeof cmd.GetBaseIntellect === "function" ? math.max(0, cmd.GetBaseIntellect()) : rawInt;

        snap.primaryAttr = pa;
        snap.totalStr = rawStr;
        snap.totalAgi = rawAgi;
        snap.totalInt = rawInt;
        snap.bonusStr = math.max(eff.str, rawStr - baseStr);
        snap.bonusAgi = math.max(eff.agi, rawAgi - baseAgi);
        snap.bonusInt = math.max(eff.int, rawInt - baseInt);

        snap.attrSpellAmpPct = cIdx >= 0 ? math.floor((UnitStateSoA.attrSpellAmpFrac[cIdx] ?? 0) * 1000 + 0.5) / 10 : 0;
        snap.attrItemPotencyPct =
            cIdx >= 0 ? math.floor((UnitStateSoA.attrItemPotencyFrac[cIdx] ?? 0) * 1000 + 0.5) / 10 : 0;
        snap.equipItemPotencyPct =
            cIdx >= 0 ? math.max(0, math.floor((UnitStateSoA.equipItemPotencyFrac[cIdx] ?? 0) * 1000 + 0.5) / 10) : 0;
        snap.forgedItemPotencyPct =
            cIdx >= 0 ? math.max(0, math.floor((UnitStateSoA.forgedItemPotencyFrac[cIdx] ?? 0) * 1000 + 0.5) / 10) : 0;

        const squadMod = cmd.FindModifierByName("modifier_ot_squad_stats") as modifier_ot_squad_stats | undefined;
        const extraHpMult = 1.0 + Relic.value(Relic.equipped(cmd, "giant_tread"), "maxHpPct") * 0.01;
        const derived = BALANCE.combat.derivedStats;
        const npc = cmd.GetUnitName();
        const logicalMaxHp = BearStats.computeLogicalHeroMaxHp(cmd, squadMod);
        const rawBonusHp = logicalMaxHp / extraHpMult - (cmd.GetBaseMaxHealth() + liveStr * derived.hpPerStr);
        snap.bonusHp = math.abs(rawBonusHp) < 1e-9 ? 0 : rawBonusHp;

        const logicalMaxMp = BearStats.computeLogicalHeroMaxMana(cmd, squadMod);
        const rawBonusMp = math.max(
            0,
            logicalMaxMp - ((HERO_BASE_MANA[npc] ?? derived.baseMana) + liveInt * derived.manaPerInt),
        );
        snap.bonusMp = math.abs(rawBonusMp) < 1e-9 ? 0 : rawBonusMp;

        const baseAvgAtk =
            typeof cmd.GetBaseDamageMin === "function" && typeof cmd.GetBaseDamageMax === "function"
                ? 0.5 * (cmd.GetBaseDamageMin() + cmd.GetBaseDamageMax())
                : 0;
        const sqAtk =
            squadMod !== undefined && !squadMod.IsNull() ? (squadMod.GetModifierPreAttack_BonusDamage() ?? 0) : 0;
        const sqAtkFrac = sqAtk > 0 ? sqAtk - math.floor(sqAtk) : 0;
        const rawBonusAtk = cmd.GetAverageTrueAttackDamage(undefined) - baseAvgAtk + sqAtkFrac;
        snap.bonusAtk = math.abs(rawBonusAtk) < 1e-9 ? 0 : rawBonusAtk;

        snap.bonusAs =
            typeof cmd.GetDisplayAttackSpeed === "function"
                ? math.max(
                      eff.asFlat,
                      cmd.GetDisplayAttackSpeed() - math.floor(cfg.baseAttackSpeed + liveAgi * derived.speedPerAgi + 0.5),
                  )
                : eff.asFlat;

        snap.bonusArmor = cmd.GetPhysicalArmorValue(true);
        snap.totalArmor = cmd.GetPhysicalArmorValue(false) - tempAgi * derived.armorPerAgi;

        let currentMrPct = 0;
        const mrReader = cmd as unknown as { Script_GetMagicalArmorValue?: (inflictor?: object) => number };
        if (typeof mrReader.Script_GetMagicalArmorValue === "function") {
            const rawMr = mrReader.Script_GetMagicalArmorValue(undefined as unknown as object);
            if (typeof rawMr === "number") currentMrPct = (rawMr - tempInt * 0.001) * 100;
        }
        snap.mrPct = currentMrPct;
        snap.statusResPct = typeof cmd.GetStatusResistance === "function" ? cmd.GetStatusResistance() * 100 : 0;
        snap.evasionPct = typeof cmd.GetEvasion === "function" ? cmd.GetEvasion() * 100 : eff.evasionPct;

        const baseMs = typeof cmd.GetBaseMoveSpeed === "function" ? cmd.GetBaseMoveSpeed() : 0;
        const liveMs =
            typeof cmd.GetMoveSpeedModifier === "function" ? cmd.GetMoveSpeedModifier(baseMs, false) : baseMs;
        snap.bonusMs = math.max(eff.msFlat, liveMs - baseMs);

        const baseHpReg = typeof cmd.GetBaseHealthRegen === "function" ? cmd.GetBaseHealthRegen() : 0;
        const liveHpReg = typeof cmd.GetHealthRegen === "function" ? cmd.GetHealthRegen() : baseHpReg;
        snap.hpRegen = math.max(eff.hpRegen, liveHpReg - (baseHpReg + liveStr * derived.hpRegenPerStr));

        const baseMpReg = typeof cmd.GetBaseManaRegen === "function" ? cmd.GetBaseManaRegen() : 0;
        const liveMpReg = typeof cmd.GetManaRegen === "function" ? cmd.GetManaRegen() : baseMpReg;
        snap.manaRegen = math.max(eff.manaRegen, liveMpReg - (baseMpReg + liveInt * derived.manaRegenPerInt));

        const baseAtkRng = typeof cmd.GetBaseAttackRange === "function" ? cmd.GetBaseAttackRange() : 0;
        const liveAtkRng = typeof cmd.Script_GetAttackRange === "function" ? cmd.Script_GetAttackRange() : baseAtkRng;
        snap.atkRangeBonus = math.max(eff.atkRange, liveAtkRng - baseAtkRng);

        snap.castRangeBonus =
            typeof cmd.GetCastRangeBonus === "function"
                ? math.max(eff.castRange, cmd.GetCastRangeBonus())
                : eff.castRange;
        snap.batAdjust = eff.batReduction;
        snap.msCapBonus = eff.msMaxBonus;

        snap.totalSpellAmpPct =
            typeof cmd.GetSpellAmplification === "function"
                ? (cmd.GetSpellAmplification(false) - tempSpellAmpDeltaFrac) * 100
                : 0;
        snap.totalCdrPct = this.GetCommanderHudCdrPct(cmd);
        snap.totalAoe = computeCommanderTotalAoe(cmd);
        return snap;
    }
}
