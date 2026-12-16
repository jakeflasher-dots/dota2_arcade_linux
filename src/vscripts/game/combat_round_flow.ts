/**
 * Lean Single Small-Grid Arena Combat Flow (`game/combat_round_flow.ts`):
 *  - `RefreshCommanderModifiers`
 *  - `BeginArenaFight(gm, kind)` (`CREEP` | `HERO` | `BOSS` | `MIRAGE`)
 *  - `OnCombatAiThink` (10 Hz `pcall`-guarded unified small-grid AI + Boss Relic combat pulses)
 *  - `StepCombatTick` (0.25s passive mana trickle, combat_tick NetTable, victory/defeat/timeout check)
 *  - `CheckSquadWipeImmediate`, `IsCommanderFightingAlive`, `CountLiveOrReincarnatingEnemies`
 *  - `AbortActiveCombatSession`, leaf-to-root `TeardownTransientCombatEntities`
 *  - `RestoreCommanderToPrep`, `ResetAbilitiesCooldowns`, `ResolveCombatEnd`
 *
 * Purged: 5-act 34-round campaign schedule, Doors, Dire Heart, Neutral Gauntlet, Creep Wave Trial,
 * Sovereign 2-stage finale, Assassin queue, Sanctuary training dummy & prep leash.
 */

import { makeNeutralAmonScalingPlan } from "../core/amon_director";
import * as Rotation from "../core/boss_rotation";
import { purgeCommanderTimedCombatModifiers } from "../core/combat_runtime_host";
import { quoteIncome } from "../core/commander_inventory";
import * as Lifecycle from "../core/entity_lifecycle";
import * as FurArmyGuard from "../core/fur_army_guard";
import * as MirageSpawner from "../core/mirage_duel_spawner";
import * as NoDraw from "../core/nodraw_lease";
import { goldText } from "../core/numeric_text";
import * as SmallGrid from "../core/small_grid_spawner";
import * as SoA from "../core/unit_state_soa";
import { UnitFlag, UnitFlag2 } from "../core/unit_state_soa";
import { BALANCE } from "../data/balance_generated";
import { releaseBossRelics } from "../items/ot_boss_relics";
import * as EncounterEdicts from "../modifiers/ot_encounter_edicts";
import * as OtMod from "../modifiers/ot_modifiers";
import * as OmgArbiter from "../omg/omg_arbiter";
import * as UnitAi from "../units/ai/unit_tactical_ai";
import * as Dresser from "../units/unit_dresser";
import * as GC from "./game_constants";
import type { GameModeHost } from "./game_host_types";

const AI_ERR_STATE = {
    lastAt: -999,
    lastMsg: "",
};

export function RefreshCommanderModifiers(gm: GameModeHost): boolean {
    if (gm.batchBuildSyncDepth > 0) {
        gm.batchBuildSyncPending = true;
        return false;
    }
    if (!gm.bossRelics.SyncEquippedRelics(gm.commanderHero)) {
        return false;
    }
    gm.omg.EnsureCommanderBlessings();
    if (gm.IsCommanderReady()) {
        const cmd = gm.commanderHero!;
        gm.inventory.SyncConsumedModifiers(cmd);
        gm.bodyForge.ApplyCommanderStats(cmd);
    }
    if (gm.phase !== "COMBAT") {
        gm.RefillAllAlliesVitality();
        gm.ScheduleVitalitySettlePass();
    }
    return true;
}

export function ResetAbilitiesCooldowns(unit: CDOTA_BaseNPC): void {
    const isBadguy = unit.GetTeamNumber() === DotaTeam.BADGUYS;
    const cnt = unit.GetAbilityCount();
    for (let i = 0; i < cnt; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (ab !== undefined && !ab.IsNull()) {
            if (isBadguy) {
                const abName = ab.GetAbilityName();
                if (abName === "undying_ceaseless_dirge") {
                    ab.StartCooldown(99999);
                    unit.RemoveModifierByName("modifier_undying_ceaseless_dirge");
                    continue;
                }
                if (abName === "bounty_hunter_cutpurse") continue;
            }
            ab.EndCooldown();
            const chargeAb = ab as CDOTABaseAbility & { RefreshCharges?: () => void };
            if (typeof chargeAb.RefreshCharges === "function") {
                chargeAb.RefreshCharges();
            }
        }
    }
}

export function IsCommanderFightingAlive(gm: GameModeHost): boolean {
    if (!gm.IsCommanderReady()) return false;
    const cmd = gm.commanderHero!;
    if (SoA.hasEntFlag(cmd, UnitFlag.DEFEATED | UnitFlag.BANISHED)) return false;
    return cmd.IsAlive() || GC.isHeroReincarnating(cmd) || GC.isUnitInWraithDelay(cmd);
}

export function CountLiveOrReincarnatingEnemies(gm: GameModeHost): number {
    let alive = 0;
    const enemies = gm.spawnedEnemies;
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e === undefined || e.IsNull()) continue;
        if (SoA.hasEntFlag(e, UnitFlag.BANISHED)) continue;
        if (e.IsAlive() || GC.isHeroReincarnating(e) || GC.isUnitInWraithDelay(e)) {
            alive += 1;
        }
    }
    return alive;
}

function commitDeploymentBuild(gm: GameModeHost): boolean {
    if (
        !gm.IsCommanderReady() ||
        gm.inBindCommanderHero ||
        gm.inSelectCommanderHero ||
        gm.batchBuildSyncDepth > 0 ||
        gm.inventory.HasPendingShopPurchase()
    ) {
        gm.SendHudErrorToast("装备正在更新，请稍后开战");
        return false;
    }
    if (gm.pendingInventoryReconcile) {
        gm.RunCommanderInventoryEventThink();
    }
    gm.omg.SyncCommanderProgression(gm.commanderHero!);
    if (!RefreshCommanderModifiers(gm)) {
        return false;
    }
    gm.inventory.MarkAllOwnedItemsCombatVetted();
    return true;
}

function deployCommanderIntoArena(gm: GameModeHost): void {
    if (!gm.IsCommanderReady()) {
        OmgArbiter.quiesceAndParkAll();
        return;
    }
    const cmd = gm.commanderHero!;
    NoDraw.clearAllNoDraw(cmd);
    cmd.RemoveModifierByName(OtMod.modifier_ot_banished.name);
    cmd.RemoveModifierByName("modifier_ot_tw_pipe_symmetry_barrier");
    cmd.RemoveModifierByName("modifier_ot_tw_crimson_symmetry_barrier");
    const cIdx = SoA.uEntIdx(cmd);
    if (cIdx >= 0) {
        SoA.clearUnitFlag(cIdx, UnitFlag.DEFEATED);
    }

    Dresser.setUnitOffscreenVfxSuspended(cmd, false);
    const pakSync = (globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void }).__otSyncPakItemHooks;
    if (pakSync !== undefined) pakSync(cmd);
    Lifecycle.rebindPersistentUnitHubPassives(cmd);
    Dresser.reassertDressedHeroVisuals(cmd);

    const arenaOrg = gm.arena.GetArenaOrigin();
    const destPos = gm.arena.GetBattlegroundCommanderPos();
    const dx = arenaOrg.x - destPos.x;
    const dy = arenaOrg.y + 420 - destPos.y;
    const len = math.sqrt(dx * dx + dy * dy);
    const faceDir = len > 1 ? Vector(dx / len, dy / len, 0) : Vector(0, 1, 0);

    FindClearSpaceForUnit(cmd, destPos, true);
    // Detached Boss Relic sources do not travel with a hero inventory; place each inside the arena for client debuffs.
    const binding = cIdx >= 0 ? SoA.UnitStateSoA.relicBindings[cIdx] : undefined;
    if (binding !== undefined && binding.wearer === cmd) {
        for (const [, power] of pairs(binding.powers)) {
            if (power !== undefined && power.source !== undefined && !power.source.IsNull()) {
                power.source.SetAbsOrigin(destPos);
            }
        }
    }

    OtMod.syncUnitStationaryFacing(cmd, faceDir, undefined, true, true);
    SmallGrid.applyCombatOnlyUnitAuras(cmd);
    gm.SyncUnitFullVitalityOnce(cmd);
    GC.GD.CmdLife.TeleportCommanderPersistentCompanions(gm, destPos, faceDir, "FRONTLINE");
    cmd.SetIdleAcquire(true);
}

function launchMountedArenaFight(gm: GameModeHost, kind: OtArenaFightKind): void {
    gm.arenaMountPending = false;
    if (gm.phase !== "PREP" || !gm.IsCommanderReady()) return;

    const cmd = gm.commanderHero!;
    const cmdName = cmd.GetUnitName();
    const now = GameRules.GetGameTime();

    gm.combatMountSeq += 1;
    gm.wipeCheckPendingMountSeq = -1;
    gm.activeArenaFightKind = kind;
    gm.phase = "COMBAT";
    gm.combatSubphase = kind;
    gm.mirageDuelActive = kind === "MIRAGE";
    gm.activeBossUid = "";
    gm.activeEnemyCmUid = "";
    gm.activeEdictsCsv = "";
    gm.bossAttempt = undefined;
    gm.ClearOverlayBossBar();
    GC.clearArray(gm.spawnedEnemies);
    GC.clearArray(gm.roundSpawnedEnemiesAll);
    GC.clearArray(gm.spawnedCombatExtras);

    gm.combatStartTime = now;
    gm.combatTimeLimit = kind === "MIRAGE" ? MirageSpawner.MIRAGE_DUEL_DURATION_SEC : 120;
    gm.manaTickAccum = 0;

    gm.arena.GrantFullArenaVision();
    const arenaOrg = gm.arena.GetArenaOrigin();
    const halfExt = gm.arena.GetArenaHalfExtent();
    SmallGrid.onCombatArenaActivated(arenaOrg, halfExt, halfExt);
    GC.setCombatActiveFlag(true);
    gm.bossRelics.OnCombatRoundResetTimers(now);
    gm.killBounty.BeginCombatEncounter();

    const cIdx = SoA.uEntIdx(cmd);
    UnitAi.setRoundKeystoneContext(now, cIdx, gm.bossRelics.GetKeystoneFlagsMask());

    GC.clearArray(gm.statSeedBuf);
    gm.statSeedBuf.push({
        key: "commander",
        label: cmdName,
        heroName: cmdName,
        iconName: cmdName,
        isHero: true,
    });
    gm.damageHub.BeginCombatRound(gm.round, gm.statSeedBuf);
    gm.damageHub.RegisterUnit({
        unit: cmd,
        team: DotaTeam.GOODGUYS,
        statKey: "commander",
        label: cmdName,
        heroName: cmdName,
        iconName: cmdName,
        isHero: true,
        isCommander: true,
        clampOneHp: true,
        grantAttackMana: true,
        applyFocusMarkOnHit: true,
    });

    deployCommanderIntoArena(gm);

    const registerEnemyDmg = (u: CDOTA_BaseNPC): void => {
        gm.damageHub.RegisterUnit({
            unit: u,
            team: DotaTeam.BADGUYS,
            statKey: "",
            isHero: u.IsHero(),
            clampOneHp: false,
            grantAttackMana: true,
        });
    };
    const onEnemySpawned = (u: CDOTA_BaseNPC): void => {
        gm.pushSpawnedEnemyUnique(u);
    };

    const act = gm.GetCurrentAct();
    if (kind === "CREEP") {
        const res = SmallGrid.spawnSmallGridCreepPack({
            arenaOrigin: arenaOrg,
            round: gm.round,
            act,
            seed: gm.runSeed,
            registerDamageUnit: registerEnemyDmg,
            onUnitSpawned: onEnemySpawned,
        });
        gm.activeEdictsCsv = res.edicts.join(",");
    } else if (kind === "HERO") {
        const tier = math.max(1, math.min(6, act + (gm.round >= 12 ? 1 : 0)));
        const res = SmallGrid.spawnSmallGridHeroEncounter({
            arenaOrigin: arenaOrg,
            round: gm.round,
            act,
            tier,
            runSeed: gm.runSeed,
            excludeHeroNpc: cmdName,
            excludeCmUids: gm.foughtEnemyCmUids,
            registerDamageUnit: registerEnemyDmg,
            onHeroSpawned: onEnemySpawned,
        });
        gm.activeEnemyCmUid = res.enemyCmUid ?? "";
        gm.activeEdictsCsv = res.edicts.join(",");
    } else if (kind === "BOSS") {
        const res = SmallGrid.spawnSmallGridBossEncounter({
            arenaOrigin: arenaOrg,
            round: gm.round,
            act,
            commanderLevel: cmd.GetLevel(),
            runSeed: gm.runSeed,
            usedBossUids: gm.usedActBossUids,
            registerDamageUnit: registerEnemyDmg,
            onUnitSpawned: onEnemySpawned,
        });
        gm.activeEdictsCsv = res.edicts.join(",");
        if (res.pair !== undefined) {
            gm.activeBossUid = res.pair.leader;
            gm.activeActBoss = res.leaderBoss;
            const bodies: Rotation.BossBodyRecord[] = [];
            for (let i = 0; i < res.spawned.length; i++) {
                const u = res.spawned[i];
                const bodyUid = i === 0 ? res.pair.leader : res.pair.twin;
                bodies.push({
                    unit: u,
                    uid: bodyUid,
                    pair: res.pair,
                    plan: makeNeutralAmonScalingPlan(gm.round),
                    defeated: false,
                });
            }
            gm.bossAttempt = {
                commanderRanged: cmd.IsRangedAttacker(),
                sequence: gm.combatMountSeq,
                level: cmd.GetLevel(),
                pair: res.pair,
                bodies,
                plans: {},
            };
        }
    } else {
        const res = MirageSpawner.spawnMirageDuel(cmd, arenaOrg, {
            actIdx: math.max(0, math.min(3, act - 1)),
            effectiveForgeStats: gm.bodyForge.GetCommanderEffectiveStats() as unknown as Readonly<Record<string, number>>,
            equippedRelics: gm.bossRelics.GetEquippedRelics(),
            rpgAlloc: gm.selectedRpgAlloc,
            mirrorKit: (m) => gm.omg.MirrorCommanderKitOntoHero(m),
            registerDamageUnit: registerEnemyDmg,
            onMirageSpawned: onEnemySpawned,
        });
        if (res.mirageBoss === undefined) {
            AbortActiveCombatSession(gm);
            RestoreCommanderToPrep(gm);
            gm.SendHudErrorToast("镜像对决未能生成");
            return;
        }
    }

    if (gm.spawnedEnemies.length === 0) {
        AbortActiveCombatSession(gm);
        RestoreCommanderToPrep(gm);
        gm.SendHudErrorToast("未能生成敌方阵容");
        return;
    }

    GC.clearArray(gm.poisonSeedUnitsBuf);
    gm.poisonSeedUnitsBuf.push(cmd);
    for (let i = 0; i < gm.spawnedEnemies.length; i++) {
        gm.poisonSeedUnitsBuf.push(gm.spawnedEnemies[i]);
    }
    gm.damageHub.SeedActiveRoundPoisonMods(gm.poisonSeedUnitsBuf);

    gm.SyncCameraLockForPhase();
    GameRules.GetGameModeEntity().SetContextThink("OtCombatAiThink", gm.combatAiThinkCb, 0.10);
    gm.MarkNetDirty(GC.NET_ALL | GC.NET_STATS | GC.NET_COMBAT_TICK);
    GC.GD.NetDoors.FlushNetTables(gm);
}

export function BeginArenaFight(gm: GameModeHost, kind: OtArenaFightKind): void {
    if (gm.phase !== "PREP" || gm.arenaMountPending || !gm.commanderLocked || !gm.IsCommanderReady()) {
        return;
    }
    if (kind === "MIRAGE" && !MirageSpawner.isMirageDuelEnabled()) {
        gm.SendHudErrorToast("镜像对决未启用");
        return;
    }
    if (!commitDeploymentBuild(gm)) {
        return;
    }
    gm.arenaMountPending = true;
    gm.arena.EnsureArenaLoaded(() => {
        launchMountedArenaFight(gm, kind);
    });
}

function stepCombatAiBody(this: void, gm: GameModeHost): void {
    const now = GameRules.GetGameTime();
    const liveAllies = gm.liveAlliesBuf;
    const liveEnemies = gm.liveEnemiesBuf;
    GC.clearArray(liveAllies);
    GC.clearArray(liveEnemies);

    if (gm.IsCommanderReady()) {
        const cmd = gm.commanderHero!;
        if (cmd.IsAlive() && !cmd.IsOutOfGame() && !SoA.hasEntFlag(cmd, UnitFlag.DEFEATED | UnitFlag.BANISHED)) {
            liveAllies.push(cmd);
        }
    }
    for (let i = 0; i < gm.spawnedCombatExtras.length; i++) {
        const r = gm.spawnedCombatExtras[i];
        if (r !== undefined && !r.IsNull() && r.IsAlive() && !SoA.hasEntFlag(r, UnitFlag.BANISHED)) {
            liveAllies.push(r);
        }
    }
    for (let i = 0; i < gm.spawnedEnemies.length; i++) {
        const e = gm.spawnedEnemies[i];
        if (e !== undefined && !e.IsNull() && e.IsAlive() && !SoA.hasEntFlag(e, UnitFlag.BANISHED)) {
            liveEnemies.push(e);
        }
    }

    SmallGrid.stepSmallGridCombatAiTick({
        now,
        commanderHero: gm.commanderHero,
        manualCommanderControl: gm.manualCommanderControl,
        spawnedCombatExtras: gm.spawnedCombatExtras,
        liveAllies,
        liveEnemies,
    });

    if (gm.IsCommanderReady() && gm.commanderHero!.IsAlive()) {
        gm.bossRelics.TickActiveCombatPulses(gm.commanderHero!, now);
    }
}

export function OnCombatAiThink(gm: GameModeHost): number | undefined {
    if (gm.phase !== "COMBAT" || !GC.isCombatActive()) {
        return undefined;
    }
    const [ok, err] = pcall(stepCombatAiBody, gm);
    if (!ok) {
        const now = GameRules.GetGameTime();
        const msg = tostring(err);
        if (msg !== AI_ERR_STATE.lastMsg || now - AI_ERR_STATE.lastAt >= 2.0) {
            AI_ERR_STATE.lastAt = now;
            AI_ERR_STATE.lastMsg = msg;
            Warning("[OT][CombatAiThink] " + msg + "\n");
        }
    }
    return 0.10;
}

export function StepCombatTick(gm: GameModeHost): void {
    if (gm.phase !== "COMBAT") return;
    if (CountLiveOrReincarnatingEnemies(gm) === 0) {
        ResolveCombatEnd(gm, true);
        return;
    }
    if (!IsCommanderFightingAlive(gm)) {
        ResolveCombatEnd(gm, false);
        return;
    }
    const now = GameRules.GetGameTime();
    if (gm.combatTimeLimit > 0 && now - gm.combatStartTime >= gm.combatTimeLimit) {
        ResolveCombatEnd(gm, false);
        return;
    }

    gm.manaTickAccum += 0.25;
    if (gm.manaTickAccum >= 1.0) {
        const manaStep = BALANCE.combat.manaGain.ordinaryPerSec;
        while (gm.manaTickAccum >= 1.0) {
            gm.manaTickAccum -= 1.0;
            if (manaStep > 0) {
                if (gm.IsCommanderReady() && gm.commanderHero!.IsAlive() && gm.commanderHero!.GetMaxMana() > 0) {
                    gm.commanderHero!.GiveMana(manaStep);
                }
                for (let i = 0; i < gm.spawnedEnemies.length; i++) {
                    const e = gm.spawnedEnemies[i];
                    if (e !== undefined && !e.IsNull() && e.IsAlive() && e.GetMaxMana() > 0) {
                        e.GiveMana(manaStep);
                    }
                }
            }
        }
    }

    gm.MarkNetDirty(GC.NET_COMBAT_TICK);
}

export function CheckSquadWipeImmediate(gm: GameModeHost, expectedMountSeq: number): void {
    if (gm.phase !== "COMBAT" || gm.combatMountSeq !== expectedMountSeq) return;
    if (!IsCommanderFightingAlive(gm)) {
        ResolveCombatEnd(gm, false);
        return;
    }
    if (CountLiveOrReincarnatingEnemies(gm) === 0) {
        ResolveCombatEnd(gm, true);
    }
}

export function AbortActiveCombatSession(gm: GameModeHost): void {
    const mode = GameRules.GetGameModeEntity();
    if (mode !== undefined && !mode.IsNull()) {
        mode.SetContextThink("OtCombatAiThink", undefined, -1);
    }
    gm.combatMountSeq += 1;
    gm.wipeCheckPendingMountSeq = -1;
    GC.setCombatActiveFlag(false);
    gm.damageHub.EndCombatRound();
    TeardownTransientCombatEntities(gm);
    SmallGrid.onCombatRoundEnded(gm.commanderHero);
    gm.arena.ClearArenaVision();
    gm.ClearOverlayBossBar();
    gm.activeBossUid = "";
    gm.activeEnemyCmUid = "";
    gm.activeEdictsCsv = "";
    gm.mirageDuelActive = false;
}

export function TeardownTransientCombatEntities(gm: GameModeHost): void {
    EncounterEdicts.resetEncounterEdictRoundState();
    OmgArbiter.quiesceAndParkAll();

    // 1. Leaf thinkers first so aura/zone modifiers detach before their casters/items are removed:
    const thinkers = Entities.FindAllByClassname("npc_dota_thinker") as CDOTA_BaseNPC[];
    const teardownBatch: CDOTA_BaseNPC[] = [];
    for (let i = 0; i < thinkers.length; i++) {
        const th = thinkers[i];
        if (th === undefined || th.IsNull() || SoA.hasEntFlag(th, UnitFlag.OMG_PROXY)) continue;
        teardownBatch.push(th);
    }
    if (teardownBatch.length > 0) {
        Lifecycle.safeRemoveEntitiesBatch(teardownBatch);
        teardownBatch.length = 0;
    }

    // 2. Non-persistent combat summons, turrets & wards across BOTH teams before parent heroes/enemies:
    for (let i = 0; i < gm.spawnedCombatExtras.length; i++) {
        const r = gm.spawnedCombatExtras[i];
        const isPersistentMeepoClone =
            r !== undefined &&
            !r.IsNull() &&
            r.GetTeamNumber() === DotaTeam.GOODGUYS &&
            r.IsClone() &&
            !r.IsIllusion() &&
            !r.HasModifier("modifier_dazzle_nothl_projection_soul_clone") &&
            !r.IsTempestDouble();
        if (
            r !== undefined &&
            !r.IsNull() &&
            !SoA.hasEntFlag(r, UnitFlag.OMG_PROXY) &&
            !isPersistentMeepoClone
        ) {
            FurArmyGuard.onOwnerEntityWillBeRemoved(r);
            teardownBatch.push(r);
        }
    }
    GC.clearArray(gm.spawnedCombatExtras);

    const allCombatUnits = FindUnitsInRadius(
        DotaTeam.NOTEAM,
        Vector(0, 0, 0),
        undefined,
        FIND_UNITS_EVERYWHERE,
        UnitTargetTeam.BOTH,
        UnitTargetType.ALL,
        UnitTargetFlags.INVULNERABLE |
            UnitTargetFlags.OUT_OF_WORLD |
            UnitTargetFlags.MAGIC_IMMUNE_ENEMIES |
            UnitTargetFlags.DEAD,
        FindOrder.ANY,
        false,
    );
    for (let i = 0; i < allCombatUnits.length; i++) {
        const u = allCombatUnits[i];
        if (u === undefined || u.IsNull()) continue;
        if (u.GetUnitName() === "npc_dota_elder_titan_ancestral_spirit") {
            const spMod = u.FindModifierByName("modifier_elder_titan_ancestral_spirit");
            if (spMod !== undefined && !spMod.IsNull()) spMod.Destroy();
            continue;
        }
        if (
            SoA.hasEntFlag(u, UnitFlag.PERSISTENT | UnitFlag.IS_COMMANDER | UnitFlag.OMG_PROXY) ||
            SoA.isEngineManagedHelperUnit(u, true) ||
            u.IsRealHero()
        ) {
            continue;
        }
        if (
            u.GetUnitName() === "npc_dota_tinker_turret" ||
            u.IsSummoned() ||
            u.IsOther() ||
            u.IsIllusion()
        ) {
            if (
                u !== gm.activeActBoss &&
                gm.spawnedEnemies.indexOf(u) < 0 &&
                gm.roundSpawnedEnemiesAll.indexOf(u) < 0
            ) {
                teardownBatch.push(u);
            }
        }
    }
    if (teardownBatch.length > 0) {
        Lifecycle.safeRemoveEntitiesBatch(teardownBatch);
        teardownBatch.length = 0;
    }

    // 3. Interrupt motion controllers on persistent Commander before enemy/item GC:
    if (gm.IsCommanderReady()) {
        gm.commanderHero!.InterruptMotionControllers(true);
    }

    // 4. Spawned enemies, stray BADGUYS, bosses, and pending corpses:
    const seenEnemyTeardown: Record<number, boolean | undefined> = {};
    const queueEnemyForTeardown = (e: CDOTA_BaseNPC | undefined): void => {
        if (e === undefined || e.IsNull()) return;
        const eIdx = SoA.uEntIdx(e);
        if (eIdx > 0) {
            if (seenEnemyTeardown[eIdx] === true) return;
            seenEnemyTeardown[eIdx] = true;
        }
        OmgArbiter.registerExternalUnitDrivers(e, []);
        FurArmyGuard.onOwnerEntityWillBeRemoved(e);
        teardownBatch.push(e);
    };
    for (let i = 0; i < gm.spawnedEnemies.length; i++) {
        queueEnemyForTeardown(gm.spawnedEnemies[i]);
    }
    for (let i = 0; i < gm.roundSpawnedEnemiesAll.length; i++) {
        queueEnemyForTeardown(gm.roundSpawnedEnemiesAll[i]);
    }
    for (let i = 0; i < allCombatUnits.length; i++) {
        const u = allCombatUnits[i];
        if (u === undefined || u.IsNull()) continue;
        if (
            u.GetTeamNumber() === DotaTeam.BADGUYS &&
            !SoA.hasEntFlag(u, UnitFlag.OMG_PROXY | UnitFlag.PERSISTENT)
        ) {
            queueEnemyForTeardown(u);
        }
    }
    GC.clearArray(gm.spawnedEnemies);
    GC.clearArray(gm.roundSpawnedEnemiesAll);
    if (gm.bossAttempt !== undefined) {
        for (let i = 0; i < gm.bossAttempt.bodies.length; i++) {
            const b = gm.bossAttempt.bodies[i];
            if (!b.unit.IsNull()) releaseBossRelics(b.unit);
        }
        gm.bossAttempt = undefined;
    }
    MirageSpawner.cleanupMirageState();
    queueEnemyForTeardown(gm.activeActBoss);
    gm.activeActBoss = undefined;

    for (let i = 0; i < gm.corpseEnts.length; i++) {
        const c = gm.corpseEnts[i];
        if (c !== undefined && !c.IsNull()) teardownBatch.push(c);
    }
    GC.clearArray(gm.corpseEnts);
    GC.clearArray(gm.corpseIdxs);
    GC.clearArray(gm.corpseDueAt);

    if (teardownBatch.length > 0) {
        Lifecycle.safeRemoveEntitiesBatch(teardownBatch);
        teardownBatch.length = 0;
    }
    FurArmyGuard.sweepAndHideAllFurArmySoldiers(gm);
    Lifecycle.drainDeferredRemovals();
}

export function RestoreCommanderToPrep(gm: GameModeHost): void {
    gm.UnlockCameraTarget();
    OmgArbiter.quiesceAndParkAll();
    if (GridNav !== undefined) {
        GridNav.RegrowAllTrees();
    }

    if (gm.IsCommanderReady()) {
        const cmd = gm.commanderHero!;
        GC.stripWraithDelayModifiers(cmd);
        cmd.RemoveModifierByName("modifier_ot_commander_rebirth");
        if (!cmd.IsAlive()) {
            cmd.RespawnHero(false, false);
            Dresser.reassertDressedHeroVisuals(cmd);
            gm.omg.EnsureCommanderBlessings();
        }
        if (NoDraw.hasNoDrawLease(cmd, "skin_wait")) {
            const cIdx = SoA.uEntIdx(cmd);
            if (cIdx >= 0) {
                SoA.UnitStateSoA.noDrawMask[cIdx] = NoDraw.NODRAW_BIT_SKIN_WAIT;
            }
        }
        cmd.Interrupt();
        cmd.InterruptMotionControllers(true);
        SmallGrid.removeCombatOnlyUnitAuras(cmd);
        cmd.RemoveModifierByName(OtMod.modifier_ot_banished.name);
        cmd.Purge(true, true, false, true, true);
        for (let m = 0; m < GC.COMBAT_END_STRIP_MODIFIERS.length; m++) {
            cmd.RemoveModifierByName(GC.COMBAT_END_STRIP_MODIFIERS[m]);
        }
        purgeCommanderTimedCombatModifiers(cmd);
        gm.omg.RestoreTwoStageSlotsForPrep(cmd);
        gm.omg.SuppressPuckJauntAcrossTeleport(4.0);
        gm.omg.StepDeferredAbilityGC(GameRules.GetGameTime(), true);

        const cmdAbCnt = math.min(32, cmd.GetAbilityCount());
        for (let a = 0; a < cmdAbCnt; a++) {
            const ab = cmd.GetAbilityByIndex(a);
            if (
                ab !== undefined &&
                !ab.IsNull() &&
                !ab.IsItem() &&
                ab.IsActivated() &&
                ab.GetLevel() > 0 &&
                ab.GetAbilityName() !== "kez_switch_weapons"
            ) {
                ab.RefreshIntrinsicModifier();
            }
        }
        SoA.setEntFlag(cmd, UnitFlag.DEFEATED, false);
        if (!NoDraw.hasNoDrawLease(cmd, "skin_wait")) {
            NoDraw.clearAllNoDraw(cmd);
        }
        Dresser.reassertDressedHeroVisuals(cmd);
        Dresser.setUnitOffscreenVfxSuspended(cmd, false);

        const homePos = gm.arena.GetCommanderFrontlinePos();
        const nDir = Vector(0, 1, 0);
        OtMod.syncUnitStationaryFacing(cmd, nDir, homePos, true, true);
        ResetAbilitiesCooldowns(cmd);
        GC.GD.CmdLife.TeleportCommanderPersistentCompanions(gm, homePos, nDir, "PREP");
    }

    gm.inventory.PostCombatResetAll();
    gm.phase = "PREP";
    gm.combatSubphase = "";
    gm.mirageDuelActive = false;
    gm.aegis.gameOver = false;
    RefreshCommanderModifiers(gm);
    if (gm.IsCommanderReady()) {
        Lifecycle.rebindPersistentUnitHubPassives(gm.commanderHero);
    }
    gm.RefillAllAlliesVitality();
    GC.GD.ShopCourt.SyncCommanderBazaar(gm, true);
    gm.ScheduleVitalitySettlePass();
    gm.MarkNetDirty(GC.NET_ALL);
    GC.GD.NetDoors.FlushNetTables(gm);
}

export function ResolveCombatEnd(gm: GameModeHost, won: boolean): void {
    if (gm.phase !== "COMBAT") return;

    const kind = gm.activeArenaFightKind;
    const finishedRound = gm.round;
    const bossPair = gm.bossAttempt?.pair;
    const enemyCmUid = gm.activeEnemyCmUid;

    gm.bossRelics.SettleRuneCasts(won);
    gm.aegis.settle(won, finishedRound);
    AbortActiveCombatSession(gm);

    if (won) {
        const inc = quoteIncome(BALANCE.economy.roundGoldBase, gm.inventory.HasInvestorBlessing(), gm.commanderHero);
        gm.AddUnifiedGold(inc.total);
        gm.bodyForge.GrantFreeTokens(BALANCE.economy.roundForgeTokensPerRound);
        const scoreGain = kind === "BOSS" ? 100 : kind === "HERO" ? 80 : 60;
        gm.skillBazaar.GrantScore(scoreGain);

        if (kind === "HERO" && enemyCmUid !== "" && gm.foughtEnemyCmUids.indexOf(enemyCmUid) < 0) {
            gm.foughtEnemyCmUids.push(enemyCmUid);
        }
        let relicMsg = "";
        if (kind === "BOSS" && bossPair !== undefined) {
            if (gm.usedActBossUids.indexOf(bossPair.leader) < 0) {
                gm.usedActBossUids.push(bossPair.leader);
            }
            const awarded = gm.bossRelics.AwardBossRelics(Rotation.getBossPairRelics(bossPair));
            if (awarded !== "") {
                relicMsg = ` · 遗物：${awarded}`;
            }
        }

        EmitGlobalSound("General.CoinsBig");
        GameRules.SendCustomMessage(
            `<font color='#6ce892'>战斗胜利</font> · 第 ${finishedRound} 战 +${goldText(inc.total)} 金币 · +${BALANCE.economy.roundForgeTokensPerRound} 锻体令 · +${scoreGain} 积分${relicMsg}`,
            0,
            0,
        );

        RestoreCommanderToPrep(gm);
        if (!gm.abilityLoot.OpenReward("NEXT_ROUND")) {
            gm.round += 1;
            GC.GD.ShopCourt.SyncCommanderBazaar(gm, true);
            gm.MarkNetDirty(GC.NET_ALL);
            GC.GD.NetDoors.FlushNetTables(gm);
        }
    } else {
        EmitGlobalSound("General.CastFail_InvalidTarget_Hero");
        GameRules.SendCustomMessage(
            `<font color='#ff7c6e'>战斗失败</font> · 第 ${finishedRound} 战，已返回备战状态`,
            0,
            0,
        );
        RestoreCommanderToPrep(gm);
    }
}
