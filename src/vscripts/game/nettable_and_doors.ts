/**
 * Dirty-Bit NetTable Publisher (`game/nettable_and_doors.ts`) aligned 1:1 with the 7 surviving
 * Custom NetTables in `src/shared/contracts.d.ts`:
 *  1. `ot_state`: `{ status, combat_tick, selected_effects }`
 *  2. `ot_relics`: `{ commander }`
 *  3. `ot_timewarp`: `{ current }`
 *  4. `ot_combat_stats`: `{ live }`
 *  5. `ot_omg`: `{ current, loot, savant }` (`savant` written by `omg_arbiter`)
 *  6. `ot_omg_upgrades`: `{ commander }`
 *  7. `ot_body_forge`: `{ commander }`
 */

import { collectOfferBuild } from "../core/mutator_offers";
import { publishTable, publishTableRaw } from "../core/numeric_text";
import * as PerfTrace from "../core/perf_trace";
import { flushModifierAmounts } from "../shared/amount_modifier";
import * as GC from "./game_constants";
import type { GameModeHost } from "./game_host_types";
import { dirtyEffect, flushSelectedEffects } from "./selected_effects";

export { forgetEffects, invalidateSelectedUnit, requestEffects } from "./selected_effects";

export interface LiveCombatTickSnapshot {
    readonly timer: number;
    readonly cmdValid: boolean;
    readonly cmdHp: number;
    readonly cmdMaxHp: number;
    readonly cmdMana: number;
    readonly cmdMaxMana: number;
    readonly cmdHpPct: number;
    readonly cmdManaPct: number;
}

const tickState = {
    rev: 0,
};

export function ComputeLiveCombatTickSnapshot(gm: GameModeHost): LiveCombatTickSnapshot {
    const now = GameRules.GetGameTime();
    const timer =
        gm.phase === "COMBAT" && gm.combatTimeLimit > 0
            ? math.max(0, gm.combatTimeLimit - (now - gm.combatStartTime))
            : gm.phase === "COMBAT"
              ? math.max(0, now - gm.combatStartTime)
              : 0;

    const cmdValid = gm.IsCommanderReady();
    const cmdHp = cmdValid ? gm.commanderHero!.GetHealth() : 0;
    const cmdMaxHp = cmdValid ? gm.commanderHero!.GetMaxHealth() : 0;
    const cmdMaxMana = cmdValid ? gm.commanderHero!.GetMaxMana() : 0;
    const cmdMana = cmdMaxMana > 0 ? gm.commanderHero!.GetMana() : 0;
    const cmdHpPct = gm.phase === "DEFEAT" ? 0 : cmdMaxHp > 0 ? (cmdHp * 100) / cmdMaxHp : 100;
    const cmdManaPct = cmdMaxMana > 0 ? (cmdMana * 100) / cmdMaxMana : 0;

    return { timer, cmdValid, cmdHp, cmdMaxHp, cmdMana, cmdMaxMana, cmdHpPct, cmdManaPct };
}

function WriteCombatTickNetTable(gm: GameModeHost, snapOverride?: LiveCombatTickSnapshot): void {
    const snap = snapOverride ?? ComputeLiveCombatTickSnapshot(gm);
    tickState.rev += 1;
    const payload: OtCombatTickPayload = {
        rev: tickState.rev,
        phase_timer_sec: snap.timer,
        commander_hp_pct: snap.cmdHpPct,
        commander_hp: snap.cmdHp,
        commander_max_hp: snap.cmdMaxHp,
        commander_mana: snap.cmdMana,
        commander_max_mana: snap.cmdMaxMana,
        commander_mana_pct: snap.cmdManaPct,
    };
    if (PerfTrace.perfTraceEnabled) PerfTrace.recordNetTableWrite();
    publishTableRaw("ot_state", "combat_tick", payload);
}

function WriteStateNetTable(gm: GameModeHost, snap: LiveCombatTickSnapshot): void {
    gm.revState += 1;
    const cmd = gm.IsCommanderReady() ? gm.commanderHero! : undefined;
    const arenaOrg = gm.arena.GetArenaOrigin();
    const payload: OtStateNetTable = {
        rev: gm.revState,
        round: gm.round,
        phase: gm.phase,
        ability_reward_rev: gm.abilityLoot.ReadyRevision(),
        combat_subphase: gm.combatSubphase as OtCombatSubphase,
        manual_cm_ai: gm.manualCommanderControl ? 1 : 0,
        phase_timer_sec: snap.timer,
        gold: gm.gold,
        timewarp_score: gm.skillBazaar.GetScoreBalance(),
        aegis_charges: gm.aegis.charges,
        aegis_game_over: gm.aegis.gameOver ? 1 : 0,
        commander_hero: cmd !== undefined ? cmd.GetUnitName() : gm.selectedCommanderHero,
        commander_entindex: cmd !== undefined ? (cmd.entindex() as number) : -1,
        commander_level: cmd !== undefined ? cmd.GetLevel() : 1,
        commander_hp_pct: snap.cmdHpPct,
        commander_hp: snap.cmdHp,
        commander_max_hp: snap.cmdMaxHp,
        commander_mana: snap.cmdMana,
        commander_max_mana: snap.cmdMaxMana,
        commander_mana_pct: snap.cmdManaPct,
        commander_unspent_sp: cmd !== undefined ? cmd.GetAbilityPoints() : 0,
        cmd_cdr_pct: gm.bodyForge.GetCommanderHudCdrPct(cmd),
        enemy_cm_uid: gm.activeEnemyCmUid,
        boss_uid: gm.activeBossUid,
        active_edicts_csv: gm.activeEdictsCsv,
        selected_commander_hero: gm.selectedCommanderHero,
        selected_commander_uid: gm.selectedCommanderUid,
        commander_locked: gm.commanderLocked ? 1 : 0,
        selected_rpg_alloc: gm.selectedRpgAlloc,
        arena_origin_x: arenaOrg.x,
        arena_origin_y: arenaOrg.y,
    };
    if (PerfTrace.perfTraceEnabled) PerfTrace.recordNetTableWrite();
    publishTable("ot_state", "status", payload);
}

export function FlushNetTables(gm: GameModeHost): void {
    flushModifierAmounts(dirtyEffect);
    flushSelectedEffects(gm.phase, gm.round);

    if ((gm.netDirtyMask & GC.NET_OMG_UPGRADES) !== 0 && gm.commanderLocked && gm.IsCommanderReady()) {
        const supportChanged = gm.skillBazaar.UpdateOfferBuild(collectOfferBuild(gm.commanderHero));
        if (supportChanged) gm.netDirtyMask = gm.netDirtyMask | GC.NET_TIMEWARP;
    }

    const mask = gm.netDirtyMask;
    if (mask === 0) return;
    gm.netDirtyMask = 0;

    const inCombat = gm.phase === "COMBAT";

    if ((mask & GC.NET_RELICS) !== 0) {
        gm.bossRelics.SyncNetTable();
    }

    if ((mask & GC.NET_OMG_UPGRADES) !== 0) {
        GC.GD.CmdLife.SyncOmgUpgradesSnapshotNow(gm);
    }

    if ((mask & GC.NET_BODY_FORGE) !== 0) {
        gm.bodyForge.SyncNetTable();
    }

    if ((mask & GC.NET_OMG) !== 0) {
        gm.revOmg += 1;
        if (PerfTrace.perfTraceEnabled) PerfTrace.recordNetTableWrite();
        publishTableRaw("ot_omg", "current", gm.omg.BuildOmgNetTable(gm.revOmg));
    }

    if ((mask & GC.NET_ABILITY_LOOT) !== 0) {
        if (PerfTrace.perfTraceEnabled) PerfTrace.recordNetTableWrite();
        publishTable("ot_omg", "loot", gm.abilityLoot.BuildNetTable());
    }

    if ((mask & GC.NET_TIMEWARP) !== 0) {
        gm.revTimewarp += 1;
        if (PerfTrace.perfTraceEnabled) PerfTrace.recordNetTableWrite();
        publishTableRaw("ot_timewarp", "current", gm.skillBazaar.BuildTimewarpNetTable(gm.revTimewarp));
    }

    if ((mask & GC.NET_STATS) !== 0) {
        gm.revStats += 1;
        gm.lastStatsPushTime = GameRules.GetGameTime();
        if (PerfTrace.perfTraceEnabled) PerfTrace.recordNetTableWrite();
        publishTableRaw("ot_combat_stats", "live", gm.damageHub.BuildStatsPayload(gm.revStats, inCombat));
    }

    if ((mask & GC.NET_STATE) !== 0) {
        const snap = ComputeLiveCombatTickSnapshot(gm);
        WriteStateNetTable(gm, snap);
        if (inCombat || (mask & GC.NET_COMBAT_TICK) !== 0) {
            WriteCombatTickNetTable(gm, snap);
        }
    } else if ((mask & GC.NET_COMBAT_TICK) !== 0) {
        WriteCombatTickNetTable(gm);
    }
}
