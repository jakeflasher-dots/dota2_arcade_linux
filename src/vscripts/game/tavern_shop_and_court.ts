/**
 * Lean Client-to-Server Action Handlers (`game/tavern_shop_and_court.ts`):
 *  - `ot_start_arena_fight`, `ot_toggle_manual_cm`, `ot_cmd_equip_boss_relic`
 *  - Skill Bazaar (`ot_buy_tw_mut`, `ot_revert_tw_mut`, `ot_refresh_tw_muts`)
 *
 * Purged: 10-set Armory, 150-slot War Chest, SanctuaryPrep practice baseline, milestone shop finish.
 */

import { collectOfferBuild } from "../core/mutator_offers";
import type { BazaarLineupContext } from "../core/skill_bazaar";
import * as SmallGrid from "../core/small_grid_spawner";
import { UnitFlag, hasEntFlag } from "../core/unit_state_soa";
import { BALANCE } from "../data/balance_generated";
import * as Dresser from "../units/unit_dresser";
import * as GC from "./game_constants";
import type { GameModeHost } from "./game_host_types";

export function BuildBazaarLineupContext(gm: GameModeHost): BazaarLineupContext {
    return {
        commanderHero: gm.IsCommanderReady()
            ? gm.commanderHero!.GetUnitName()
            : gm.selectedCommanderHero !== ""
              ? gm.selectedCommanderHero
              : SmallGrid.getDefaultCommanderHeroNpc(),
        commanderSlots: gm.omg.GetCommanderBazaarSlotStates(),
        offerBuild: collectOfferBuild(gm.commanderHero),
    };
}

export function SyncCommanderBazaar(gm: GameModeHost, reset = false): void {
    const ctx = BuildBazaarLineupContext(gm);
    gm.skillBazaar.EnsureCommanderMutGrid(gm.round, ctx.commanderSlots!, ctx, reset, gm.GetCurrentAct());
}

function isBazaarActionAllowed(gm: GameModeHost): boolean {
    return gm.commanderLocked && gm.IsCommanderReady() && GC.GD.CmdLife.IsOmgForgeClientPhase(gm);
}

function currentBazaarAction(gm: GameModeHost, expectedRev?: number): boolean {
    if (expectedRev === undefined || gm.skillBazaar.GetOfferRevision() === expectedRev) return true;
    gm.MarkNetDirty(GC.NET_TIMEWARP);
    GC.GD.NetDoors.FlushNetTables(gm);
    return false;
}

export function OnStartArenaFight(gm: GameModeHost, kind: OtArenaFightKind): void {
    if (kind !== "CREEP" && kind !== "HERO" && kind !== "BOSS" && kind !== "MIRAGE") return;
    GC.GD.CombatFlow.BeginArenaFight(gm, kind);
}

export function OnToggleManualCm(gm: GameModeHost, manual?: number): void {
    const nextManual = typeof manual === "number" ? manual === 1 : !gm.manualCommanderControl;
    if (gm.manualCommanderControl === nextManual) return;
    gm.manualCommanderControl = nextManual;
    if (gm.IsCommanderReady() && gm.phase === "COMBAT") {
        const cmd = gm.commanderHero!;
        cmd.SetIdleAcquire(true);
        if (nextManual) cmd.Stop();
    }
    gm.SyncCameraLockForPhase();
    gm.MarkNetDirty(GC.NET_STATE);
    GC.GD.NetDoors.FlushNetTables(gm);
}

export function OnEquipBossRelic(gm: GameModeHost, relicUid: string, slotIndex: number): void {
    if (!gm.commanderLocked || !gm.IsCommanderReady() || gm.phase !== "PREP" || gm.arenaMountPending) return;
    if (typeof relicUid !== "string" || typeof slotIndex !== "number") return;
    const slot = math.floor(slotIndex);
    if (slot < 0 || slot > 2) return;
    let ok = false;
    gm.withBatchBuildSync(() => {
        ok = gm.bossRelics.EquipBossRelic(relicUid, slot, gm.commanderHero, true);
        if (ok) {
            GC.GD.CombatFlow.RefreshCommanderModifiers(gm);
        }
    });
    if (ok) {
        EmitGlobalSound(relicUid === "" ? "General.ButtonClick" : "Relic.Received");
        gm.MarkNetDirty(GC.NET_STATE | GC.NET_RELICS | GC.NET_OMG_UPGRADES | GC.NET_BODY_FORGE);
        GC.GD.NetDoors.FlushNetTables(gm);
    }
}

export function OnBuyTwMut(gm: GameModeHost, cellIdx: number, expectedRev?: number): void {
    if (gm.arenaMountPending || !isBazaarActionAllowed(gm)) return;
    if (
        typeof cellIdx !== "number" ||
        cellIdx < 0 ||
        cellIdx >= BALANCE.omg.bazaarShelfRoles.length ||
        math.floor(cellIdx) !== cellIdx
    ) {
        return;
    }
    if (gm.mirageDuelActive) {
        gm.SendHudErrorToast("镜像挑战中无法更换技能改造");
        return;
    }
    const isCombat = gm.phase === "COMBAT";
    if (isCombat) {
        const cmd = gm.commanderHero!;
        if (!cmd.IsAlive() || GC.isHeroReincarnating(cmd) || hasEntFlag(cmd, UnitFlag.DEFEATED)) {
            gm.SendHudErrorToast("主帅复活后才能购买技能改造");
            return;
        }
    }
    const idx = math.floor(cellIdx);
    SyncCommanderBazaar(gm);
    if (!currentBazaarAction(gm, expectedRev)) return;
    const buy = gm.skillBazaar.BuyMutCell(idx);
    if (!buy.ok || buy.offer === undefined) {
        if (buy.reason !== undefined && buy.reason !== "") gm.SendHudErrorToast(buy.reason);
        gm.MarkNetDirty(GC.NET_TIMEWARP);
        GC.GD.NetDoors.FlushNetTables(gm);
        return;
    }

    const rollGen = gm.skillBazaar.GetMutGridRollGen();
    const applied = gm.omg.ApplyBazaarCommanderOffer(gm.commanderHero, buy.offer, {
        scoreCost: buy.cost,
        cellIndex: idx,
        gridRollGen: rollGen,
        boughtTitle: buy.offer.name !== "" ? buy.offer.name : buy.offer.ability_name,
    });
    if (!applied.ok) {
        gm.skillBazaar.RefundMutCell(idx, buy.cost);
        gm.SendHudErrorToast(applied.reason ?? "无法装配该技能改造");
        gm.MarkNetDirty(GC.NET_STATE | GC.NET_TIMEWARP);
        GC.GD.NetDoors.FlushNetTables(gm);
        return;
    }

    gm.amonDirector.OnOmgLoadoutMutated(1);
    if (isCombat) {
        gm.omg.ClearLastBazaarUndo();
        gm.skillBazaar.ClearBazaarUndoMeta();
    } else {
        const undoMeta = gm.omg.GetLastBazaarUndoMeta();
        if (undoMeta !== undefined) {
            gm.skillBazaar.SetBazaarUndoMeta(true, undoMeta.label);
        } else {
            gm.skillBazaar.ClearBazaarUndoMeta();
        }
    }
    gm.skillBazaar.UpdateCommanderSlots(gm.omg.GetCommanderBazaarSlotStates());
    EmitGlobalSound("Relic.Received");
    Dresser.reassertDressedHeroVisuals(gm.commanderHero);
    GC.GD.CombatFlow.RefreshCommanderModifiers(gm);
    gm.MarkNetDirty(GC.NET_STATE | GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_TIMEWARP | GC.NET_BODY_FORGE);
    GC.GD.NetDoors.FlushNetTables(gm);
}

export function OnRevertTwMut(gm: GameModeHost, expectedRev?: number): void {
    if (gm.arenaMountPending || !isBazaarActionAllowed(gm)) return;
    if (!currentBazaarAction(gm, expectedRev)) return;
    if (gm.phase === "COMBAT") {
        gm.SendHudErrorToast("战斗中无法撤销改造购买");
        return;
    }
    const rev = gm.omg.RevertLastBazaarCommanderOffer(gm.commanderHero);
    if (!rev.ok) {
        if (rev.reason !== undefined && rev.reason !== "") gm.SendHudErrorToast(rev.reason);
        if (gm.omg.GetLastBazaarUndoMeta() === undefined) gm.skillBazaar.ClearBazaarUndoMeta();
        gm.MarkNetDirty(GC.NET_TIMEWARP);
        GC.GD.NetDoors.FlushNetTables(gm);
        return;
    }

    const refundCost = math.max(0, rev.scoreCost ?? 0);
    if (
        rev.cellIndex !== undefined &&
        rev.cellIndex >= 0 &&
        rev.gridRollGen !== undefined &&
        gm.skillBazaar.GetMutGridRollGen() === rev.gridRollGen
    ) {
        gm.skillBazaar.RefundMutCell(rev.cellIndex, refundCost);
    } else if (refundCost > 0) {
        gm.skillBazaar.SetScoreBalance(gm.skillBazaar.GetScoreBalance() + refundCost);
    }

    gm.amonDirector.OnOmgLoadoutMutated(-1);
    gm.skillBazaar.ClearBazaarUndoMeta();
    gm.skillBazaar.UpdateCommanderSlots(gm.omg.GetCommanderBazaarSlotStates());
    EmitGlobalSound("General.Sell");
    Dresser.reassertDressedHeroVisuals(gm.commanderHero);
    GC.GD.CombatFlow.RefreshCommanderModifiers(gm);
    gm.MarkNetDirty(GC.NET_STATE | GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_TIMEWARP | GC.NET_BODY_FORGE);
    GC.GD.NetDoors.FlushNetTables(gm);
}

export function OnRefreshTwMuts(gm: GameModeHost, expectedRev?: number): void {
    if (gm.arenaMountPending || !isBazaarActionAllowed(gm)) return;
    if (gm.mirageDuelActive) {
        gm.SendHudErrorToast("镜像挑战中无法刷新技能改造");
        return;
    }
    SyncCommanderBazaar(gm);
    if (!currentBazaarAction(gm, expectedRev)) return;
    const res = gm.skillBazaar.RefreshMutGrid();
    if (res.ok) {
        EmitGlobalSound("General.ButtonClick");
        gm.MarkNetDirty(GC.NET_STATE | GC.NET_TIMEWARP);
        GC.GD.NetDoors.FlushNetTables(gm);
    } else if (res.reason !== undefined && res.reason !== "") {
        gm.SendHudErrorToast(res.reason);
    }
}
