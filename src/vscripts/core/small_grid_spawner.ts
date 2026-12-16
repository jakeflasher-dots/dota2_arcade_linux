/**
 * Small-Grid CHC Arena Encounter Spawner & Unified 10 Hz AI Driver (`src/vscripts/core/small_grid_spawner.ts`).
 *
 * Replaces the retired 4,214-LOC `unit_roster_bridge.ts` with a lean, portable arena core:
 *  - Side-effect registration of `ot_u_*` abilities & `mod_ot_u_*` modifiers (`unit_abilities_entry`).
 *  - Server init, reload hooks, crash-ability stripping, Boss blocked-spell audit, and Commander selection/prewarm helpers.
 *  - Clean small-grid arena spawners for Hero Encounters (`CM*`) and Act Bosses
 *    (with optional Twin Bosses gated behind `BALANCE.combat.optionalMechanics.twinBossesEnabled`).
 *  - Unified 10 Hz small-grid Combat AI tick (`stepSmallGridCombatAiTick`) delegating to `unit_tactical_ai`
 *    and `small_grid_nav` with ZERO `PairDirector` / `RtsFlow` / `Steer` coupling.
 */

import { reloadUnitAbilitySpecs } from "../units/abilities/unit_abilities_entry";

import * as AutoAi from "../ai/auto_ai";
import * as AiSpecs from "../data/ai_cast_specs_generated";
import * as CmdGen from "../data/commanders_generated";
import * as Catalog from "../data/catalog";
import * as Enc from "../data/encounters_generated";
import * as UnitCat from "../data/units_catalog_generated";
import { bindBossRelics } from "../items/ot_boss_relics";
import { startBossRecovery } from "../modifiers/ot_boss_recovery";
import * as EncounterEdicts from "../modifiers/ot_encounter_edicts";
import * as Mods from "../modifiers/ot_modifiers";
import * as EnemyItems from "../units/ai/enemy_item_dispenser";
import * as IausCore from "../units/ai/iaus_core";
import * as SmallGridNav from "../units/ai/small_grid_nav";
import * as UnitAi from "../units/ai/unit_tactical_ai";
import { UnitEventHub } from "../units/combat_event_hub";
import * as Dresser from "../units/unit_dresser";
import { isAmonDirectorEnabled, makeNeutralAmonScalingPlan, type AmonScalingPlan } from "./amon_director";
import * as Rotation from "./boss_rotation";
import { getRuntimeHost } from "./combat_runtime_host";
import * as EnemyCmSpawner from "./enemy_cm_encounter_spawner";
import * as KillBounty from "./enemy_kill_bounty";
import * as StatBaker from "./enemy_stat_baker";
import { safeRemoveEntity, safeRemoveItem, syncLifecycleQueues } from "./entity_lifecycle";
import { resolveAbilityExtraPrecacheUnit, type HeroPrecacheQueue } from "./hero_precache_queue";
import { deriveSubSeed, SeededRng } from "./seeded_rng";
import { clearAllTempAttrSources, freezeDeploymentAttrBasis } from "./temp_attr_ledger";
import * as SoA from "./unit_state_soa";

export { mountBoggRoll } from "./bogg_roll";

interface LazyKitDriversWardBridge {
    tryStepStaticWardFromBridge?(unit: CDOTA_BaseNPC, now: number): boolean;
}

const CREATURE_CRASH_BLACKLIST_MODS: Readonly<Record<string, string | undefined>> = {
    bounty_hunter_jinada: "modifier_bounty_hunter_jinada",
    bounty_hunter_cutpurse: "modifier_bounty_hunter_cutpurse",
    tiny_tree_grab: "modifier_tiny_tree_grab",
    tidehunter_leviathans_catch: "modifier_tidehunter_leviathans_catch",
};

const TACTICAL_UNIT_AI_MASK =
    SoA.UnitFlag.IS_CAPTAIN | SoA.UnitFlag.HAS_ACTIVE_SPELLS | SoA.UnitFlag.IS_ENEMY_LEADER;

const SUMMON_SKIP_DEF_MASK =
    IausCore.TargetDefenseFlag.BORROWED_TIME |
    IausCore.TargetDefenseFlag.AEON_DISK |
    IausCore.TargetDefenseFlag.WINTERS_CURSE |
    IausCore.TargetDefenseFlag.WRAITH_GHOST |
    IausCore.TargetDefenseFlag.ETHEREAL_GHOST;

const ROUND_END_TEMP_ATTR_MODS: readonly string[] = [
    "modifier_ot_oh_scion_shield",
    "modifier_slark_essence_shift_buff",
    "modifier_slark_essence_shift_debuff",
    "modifier_silencer_glaives_of_wisdom_buff",
    "modifier_silencer_glaives_of_wisdom_debuff",
    "modifier_magnataur_reverse_polarity_stats",
    "modifier_treant_super_bloom",
    "modifier_undying_flesh_golem",
    "modifier_centaur_doubleedge_buff",
    "modifier_omniknight_repel",
];

let kitDriversWardBridge: LazyKitDriversWardBridge | undefined;

function getKitDriversWardBridge(): LazyKitDriversWardBridge | undefined {
    if (kitDriversWardBridge === undefined) {
        const dynReq = require as unknown as (this: void, modName: string) => LazyKitDriversWardBridge;
        kitDriversWardBridge = dynReq("units.ai.unit_kit_drivers");
    }
    return kitDriversWardBridge;
}

// =============================================================================
// 1. Server Lifecycle, Sanitization & Commander Selection Helpers
// =============================================================================

export function ensureUnitServerInitialized(): void {
    if (!IsServer()) return;
    syncLifecycleQueues();
    SoA.registerSafeNpcRemoveHook(safeRemoveEntity);
    SoA.registerSafeItemRemoveHook(safeRemoveItem);
    UnitEventHub.ensureInstalled();
}

export function onUnitScriptReload(): void {
    if (!IsServer()) return;
    syncLifecycleQueues();
    reloadUnitAbilitySpecs();
    SoA.registerSafeNpcRemoveHook(safeRemoveEntity);
    SoA.registerSafeItemRemoveHook(safeRemoveItem);
    UnitEventHub.onScriptReload();
}

export function getActiveTransientFXCount(): number {
    return UnitEventHub.getActiveTransientFXCount();
}

export function stripCreatureCrashAbilities(unit: CDOTA_BaseNPC): void {
    if (unit.IsNull() || unit.IsRealHero()) return;
    const cnt = math.min(24, unit.GetAbilityCount());
    for (let i = 0; i < cnt; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        const crashMod = CREATURE_CRASH_BLACKLIST_MODS[ab.GetAbilityName()];
        if (crashMod !== undefined) {
            ab.SetActivated(false);
            ab.SetHidden(true);
            unit.RemoveAbilityByHandle(ab);
            unit.RemoveModifierByName(crashMod);
        }
    }
}

export function auditBossBlockedSpells(unit: CDOTA_BaseNPC | undefined): void {
    if (unit === undefined || unit.IsNull() || !unit.IsAlive()) return;
    let hasBossBlocked = false;
    const cnt = math.min(24, unit.GetAbilityCount());
    for (let i = 0; i < cnt; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        const nm = ab.GetAbilityName();
        if (nm !== "" && AiSpecs.BLOCKED_BOSS_TARGET_SPELLS_GEN[nm] === true) {
            hasBossBlocked = true;
            break;
        }
    }
    SoA.setEntFlag2(unit, SoA.UnitFlag2.HAS_BOSS_BLOCKED_SPELL, hasBossBlocked);
}

export function onCombatArenaActivated(
    origin: Vector,
    halfExtentX: number,
    halfExtentY: number,
    commander?: CDOTA_BaseNPC_Hero,
): void {
    ensureUnitServerInitialized();
    UnitEventHub.setActiveArenaBounds(origin, halfExtentX, halfExtentY);
    AutoAi.initSmallGridCombatArena(origin, halfExtentX, halfExtentY);
    KillBounty.clearEnemyKillBountyRegistry();
    const cmd = commander ?? getRuntimeHost()?.getCommander();
    if (cmd !== undefined && !cmd.IsNull()) {
        freezeDeploymentAttrBasis(cmd);
    }
}

export function onCombatRoundEnded(commander: CDOTA_BaseNPC_Hero | undefined): void {
    KillBounty.clearEnemyKillBountyRegistry();
    UnitEventHub.endCombatRoundCleanup();
    UnitAi.resetUnitTacticalAiState();
    if (commander !== undefined && !commander.IsNull()) {
        Dresser.removeUnitCombatFreePath(commander);
        commander.SetIdleAcquire(false);
        UnitEventHub.purgeTransientUnitModifiers(commander);
        let strippedAny = false;
        for (let i = 0; i < ROUND_END_TEMP_ATTR_MODS.length; i++) {
            const mods = commander.FindAllModifiersByName(ROUND_END_TEMP_ATTR_MODS[i]);
            for (let j = 0; j < mods.length; j++) {
                const m = mods[j];
                if (m !== undefined && !m.IsNull()) {
                    m.Destroy();
                    strippedAny = true;
                }
            }
        }
        clearAllTempAttrSources(commander);
        if (strippedAny && commander.IsAlive()) {
            commander.CalculateStatBonus(true);
        }
    }
}

export function normalizeCommanderHeroNpc(raw: string | undefined): string {
    if (typeof raw !== "string" || raw === "") return "";
    return raw.indexOf("npc_dota_hero_") === 0 ? raw : `npc_dota_hero_${raw}`;
}

export function getDefaultCommanderHeroNpc(): string {
    if (CmdGen.COMMANDERS.length > 0 && CmdGen.COMMANDERS[0].heroNpc !== "") {
        return CmdGen.COMMANDERS[0].heroNpc;
    }
    return "npc_dota_hero_sven";
}

export function isRegisteredCommander(heroNpc: string, cmdUid?: string): boolean {
    if (cmdUid !== undefined && cmdUid !== "" && CmdGen.COMMANDER_BY_UID[cmdUid] !== undefined) return true;
    if (heroNpc === "") return false;
    if (CmdGen.COMMANDER_BY_HERO[heroNpc] !== undefined) return true;
    return CmdGen.COMMANDERS.length === 0 && heroNpc.indexOf("npc_dota_hero_") === 0;
}

export function resolveCommanderSkinCarrierNpc(heroNpc: string, cmdUid?: string): string {
    const meta =
        cmdUid !== undefined && cmdUid !== "" && CmdGen.COMMANDER_BY_UID[cmdUid] !== undefined
            ? CmdGen.COMMANDER_BY_UID[cmdUid]
            : CmdGen.COMMANDER_BY_HERO[heroNpc];
    if (meta !== undefined && meta.skinCarrierNpc !== "") {
        return meta.skinCarrierNpc;
    }
    if (heroNpc.indexOf("npc_dota_hero_") === 0) {
        const short = string.sub(heroNpc, 15);
        if (short !== "") {
            return `npc_ot_cmd_skin_${short}`;
        }
    }
    return "";
}

export function prewarmCommanderSelection(
    precacheQueue: HeroPrecacheQueue,
    heroNpc: string,
    _pid: PlayerID,
    onReady?: () => void,
    cmdUid?: string,
): void {
    if (heroNpc === "") {
        if (onReady !== undefined) onReady();
        return;
    }
    const skinCarrier = resolveCommanderSkinCarrierNpc(heroNpc, cmdUid);
    const units = skinCarrier !== "" ? [skinCarrier, heroNpc] : [heroNpc];
    const extra = resolveAbilityExtraPrecacheUnit(heroNpc);
    if (extra !== undefined && extra !== "" && units.indexOf(extra) < 0) {
        units.push(extra);
    }
    for (let i = units.length - 1; i >= 0; i--) {
        precacheQueue.EnqueuePriority(units[i]);
    }
    precacheQueue.EnsureUnitsReady(units, () => {
        if (onReady !== undefined) onReady();
    });
}

// =============================================================================
// 2. Curated Edict Roll & Dispatch
// =============================================================================

export function rollCuratedEdicts(count: number, seed: number): Catalog.EdictId[] {
    const want = math.max(0, math.floor(count));
    if (want <= 0 || Catalog.EDICT_IDS.length === 0) return [];
    const pool = Catalog.EDICT_IDS.slice();
    const rng = new SeededRng(seed);
    rng.shuffle(pool);
    const chosen: Catalog.EdictId[] = [];
    const exPairs = Enc.EDICT_ROLL_RULES_GEN.exclusionPairs;
    for (let i = 0; i < pool.length && chosen.length < want; i++) {
        const cand = pool[i];
        let conflicts = false;
        for (let j = 0; j < chosen.length && !conflicts; j++) {
            const prev = chosen[j];
            for (let p = 0; p < exPairs.length; p++) {
                const [a, b] = exPairs[p];
                if ((a === cand && b === prev) || (b === cand && a === prev)) {
                    conflicts = true;
                    break;
                }
            }
        }
        if (!conflicts) chosen.push(cand);
    }
    return chosen;
}

function applyEdictsToSpawnedUnit(
    unit: CDOTA_BaseNPC,
    edicts: readonly string[],
    isCaptain: boolean,
): void {
    for (let i = 0; i < edicts.length; i++) {
        const id = edicts[i];
        if (id !== undefined && id !== "" && id !== "NONE") {
            EncounterEdicts.applyEncounterEdictModifier(unit, id, isCaptain);
        }
    }
}

// =============================================================================
// 3. Small-Grid CHC Arena Encounter Spawners
// =============================================================================

export interface SmallGridSpawnResult {
    readonly spawned: CDOTA_BaseNPC[];
    readonly edicts: Catalog.EdictId[];
    readonly initialEnemyHp: number;
    readonly enemyCmUid?: string;
}

export interface SmallGridHeroParams {
    readonly arenaOrigin: Vector;
    readonly round: number;
    readonly act: 1 | 2 | 3 | 4 | 5;
    readonly tier: number;
    readonly runSeed: number;
    readonly excludeHeroNpc: string;
    readonly excludeCmUids: readonly string[];
    readonly cmUid?: string;
    readonly edicts?: readonly Catalog.EdictId[];
    readonly amonPlan?: AmonScalingPlan;
    readonly registerDamageUnit?: (h: CDOTA_BaseNPC_Hero) => void;
    readonly onHeroSpawned?: (h: CDOTA_BaseNPC_Hero) => void;
}

export function spawnSmallGridHeroEncounter(params: SmallGridHeroParams): SmallGridSpawnResult {
    const cmUid =
        params.cmUid !== undefined && params.cmUid !== ""
            ? params.cmUid
            : EnemyCmSpawner.pickRandomEnemyCommanderUid(
                  params.excludeHeroNpc,
                  params.excludeCmUids,
                  deriveSubSeed(params.runSeed, params.round * 257 + 0x55),
              );
    if (cmUid === undefined || cmUid === "") {
        return { spawned: [], edicts: [], initialEnemyHp: 0 };
    }
    const edicts: Catalog.EdictId[] =
        params.edicts !== undefined
            ? params.edicts.slice()
            : rollCuratedEdicts(params.tier >= 4 ? 2 : 1, deriveSubSeed(params.runSeed, params.round * 113 + 0x19));

    const anchor = Vector(params.arenaOrigin.x, params.arenaOrigin.y + 460, params.arenaOrigin.z);
    const faceDir = Vector(0, -1, 0);
    const spawned: CDOTA_BaseNPC[] = [];
    let totalHp = 0;

    const hero = EnemyCmSpawner.spawnEnemyHeroEncounter({
        cmUid,
        tier: params.tier,
        anchor,
        faceDir,
        act: params.act,
        round: params.round,
        runSeed: params.runSeed,
        edicts,
        amonPlan: params.amonPlan,
        applyEdictsToEnemy: (e, list, isCap) => applyEdictsToSpawnedUnit(e, list, isCap),
        registerDamageUnit: params.registerDamageUnit,
        onHeroSpawned: params.onHeroSpawned,
    });
    if (hero !== undefined && !hero.IsNull()) {
        spawned.push(hero);
        totalHp += math.max(1, hero.GetMaxHealth());
    }

    // Optional Twin Hero partner ONLY when `twinBossesEnabled === true`:
    if (Rotation.isTwinBossesEnabled() && params.tier >= 3 && hero !== undefined && !hero.IsNull()) {
        const twinUid = EnemyCmSpawner.pickRandomEnemyCommanderUid(
            params.excludeHeroNpc,
            params.excludeCmUids.concat([cmUid]),
            deriveSubSeed(params.runSeed, params.round * 419 + 0x77),
        );
        if (twinUid !== undefined && twinUid !== "") {
            const twinAnchor = Vector(params.arenaOrigin.x + 220, params.arenaOrigin.y + 480, params.arenaOrigin.z);
            const twin = EnemyCmSpawner.spawnEnemyHeroEncounter({
                cmUid: twinUid,
                tier: params.tier,
                anchor: twinAnchor,
                faceDir,
                act: params.act,
                round: params.round,
                runSeed: params.runSeed,
                edicts,
                isTwin: true,
                tankUnit: hero,
                amonPlan: params.amonPlan,
                applyEdictsToEnemy: (e, list, isCap) => applyEdictsToSpawnedUnit(e, list, isCap),
                registerDamageUnit: params.registerDamageUnit,
                onHeroSpawned: params.onHeroSpawned,
            });
            if (twin !== undefined && !twin.IsNull()) {
                spawned.push(twin);
                totalHp += math.max(1, twin.GetMaxHealth());
            }
        }
    }

    return { spawned, edicts, initialEnemyHp: math.max(1, totalHp), enemyCmUid: cmUid };
}

export interface SmallGridBossParams {
    readonly arenaOrigin: Vector;
    readonly round: number;
    readonly act: number;
    readonly commanderLevel: number;
    readonly runSeed: number;
    readonly usedBossUids: readonly string[];
    readonly bossUid?: string;
    readonly edicts?: readonly Catalog.EdictId[];
    readonly amonPlan?: AmonScalingPlan;
    readonly registerDamageUnit?: (u: CDOTA_BaseNPC) => void;
    readonly onUnitSpawned?: (u: CDOTA_BaseNPC) => void;
}

export interface SmallGridBossSpawnResult extends SmallGridSpawnResult {
    readonly pair?: Rotation.BossPairLoadout;
    readonly leaderBoss?: CDOTA_BaseNPC;
}

function spawnSingleBossBody(
    uid: string,
    role: "TANK" | "ASSASSIN",
    pos: Vector,
    faceDir: Vector,
    params: SmallGridBossParams,
    pair: Rotation.BossPairLoadout,
    edicts: readonly Catalog.EdictId[],
    plan: AmonScalingPlan,
): CDOTA_BaseNPC | undefined {
    const spec = UnitCat.BOSS_BY_UID[uid];
    if (spec === undefined || spec.bossNpc === "") return undefined;
    const boss = CreateUnitByName(spec.bossNpc, pos, false, undefined, undefined, DotaTeam.BADGUYS);
    if (boss === undefined || boss.IsNull()) return undefined;

    FindClearSpaceForUnit(boss, pos, true);
    boss.SetForwardVector(faceDir);
    boss.SetIdleAcquire(true);
    boss.SetAcquisitionRange(9999);

    const eIdx = SoA.uEntIdx(boss);
    if (eIdx >= 0) {
        SoA.UnitStateSoA.enemyCombatRole[eIdx] = role === "ASSASSIN" ? SoA.ENEMY_ROLE_ASSASSIN : SoA.ENEMY_ROLE_TANK;
        SoA.setUnitFlag(eIdx, SoA.UnitFlag.IS_ENEMY_LEADER | SoA.UnitFlag.IS_CAPTAIN | SoA.UnitFlag.HAS_ACTIVE_SPELLS);
    }

    const actSpec = Enc.ACT_SCALING_GEN[StatBaker.resolveActTier(params.act, true)];
    Dresser.dressSpawnedCreature(boss, uid, undefined, false, false, actSpec.abilityRank);
    stripCreatureCrashAbilities(boss);
    Dresser.initUnitAbilitiesAndAnim(boss, "ACT_BOSS", actSpec.abilityRank);
    StatBaker.bakeBoss(boss, params.act, role, params.commanderLevel);
    EnemyItems.equipEnemyLeaderOrBossLoadout(boss, uid, params.round);

    const relics = Rotation.getBossPairRelics(pair);
    if (relics.length > 0) {
        bindBossRelics(boss, relics);
    }
    Mods.applyBossMenaceAura(boss, role === "ASSASSIN");
    if (role === "TANK") {
        startBossRecovery(boss, Enc.ACT_BOSS_ENCOUNTERS_GEN[uid]?.recovery);
    }
    if (isAmonDirectorEnabled() && (plan.hpBonusPct > 0 || plan.atkBonusPct > 0 || plan.armorBonus > 0)) {
        Mods.applyAstralProjection(boss, {
            hp_pct: math.max(0, plan.hpBonusPct),
            hp_flat: 0,
            atk_pct: math.max(0, plan.atkBonusPct),
            as_bonus: math.max(0, plan.attackSpeedBonus),
            armor_bonus: math.max(0, plan.armorBonus),
            mr_bonus: math.min(60, math.max(0, plan.magicResistBonusPct)),
            status_res: math.min(65, math.max(0, plan.statusResistPct)),
            spell_amp: math.max(0, plan.spellAmpBonusPct),
        });
    }
    if (edicts.length > 0) {
        applyEdictsToSpawnedUnit(boss, edicts, true);
    }
    auditBossBlockedSpells(boss);
    UnitEventHub.rebindUnitPassives(boss);
    if (eIdx >= 0) UnitAi.notifyUnitAbilitiesChanged(eIdx);

    KillBounty.registerEnemyKillBountyTarget(boss, KillBounty.KillBountyTier.EB);
    if (params.registerDamageUnit !== undefined) params.registerDamageUnit(boss);
    if (params.onUnitSpawned !== undefined) params.onUnitSpawned(boss);
    return boss;
}

export function spawnSmallGridBossEncounter(params: SmallGridBossParams): SmallGridBossSpawnResult {
    const pair =
        params.bossUid !== undefined && params.bossUid !== ""
            ? Rotation.buildBossPairLoadout(params.bossUid, params.act)
            : Rotation.selectActBossPair(params.act, params.usedBossUids, params.runSeed);
    if (pair === undefined) {
        return { spawned: [], edicts: [], initialEnemyHp: 0 };
    }

    const edicts: Catalog.EdictId[] =
        params.edicts !== undefined
            ? params.edicts.slice()
            : rollCuratedEdicts(2, deriveSubSeed(params.runSeed, params.round * 197 + 0x91));
    const plan = isAmonDirectorEnabled() && params.amonPlan !== undefined
        ? params.amonPlan
        : makeNeutralAmonScalingPlan(params.round);

    const faceDir = Vector(0, -1, 0);
    const leaderPos = Vector(params.arenaOrigin.x, params.arenaOrigin.y + 460, params.arenaOrigin.z);
    const spawned: CDOTA_BaseNPC[] = [];
    let totalHp = 0;

    const leader = spawnSingleBossBody(pair.leader, "TANK", leaderPos, faceDir, params, pair, edicts, plan);
    if (leader !== undefined && !leader.IsNull()) {
        spawned.push(leader);
        totalHp += math.max(1, leader.GetMaxHealth());
        GameRules.SetOverlayHealthBarUnit(leader, 1);
        Mods.triggerDarkCarnivalBossRoar(leader);
    }

    // Twin Boss companion spawns ONLY when `BALANCE.combat.optionalMechanics.twinBossesEnabled === true`:
    if (Rotation.isTwinBossesEnabled() && pair.twinEnabled && pair.twin !== "") {
        const twinPos = Vector(params.arenaOrigin.x + 240, params.arenaOrigin.y + 480, params.arenaOrigin.z);
        const twin = spawnSingleBossBody(pair.twin, "ASSASSIN", twinPos, faceDir, params, pair, edicts, plan);
        if (twin !== undefined && !twin.IsNull()) {
            spawned.push(twin);
            totalHp += math.max(1, twin.GetMaxHealth());
            if (leader !== undefined && !leader.IsNull()) {
                const lIdx = SoA.uEntIdx(leader);
                const tIdx = SoA.uEntIdx(twin);
                if (lIdx >= 0 && tIdx >= 0) {
                    SoA.UnitStateSoA.pairPartnerEntIdx[lIdx] = tIdx;
                    SoA.UnitStateSoA.pairPartnerEntIdx[tIdx] = lIdx;
                }
            }
        }
    }

    return {
        spawned,
        edicts,
        initialEnemyHp: math.max(1, totalHp),
        pair,
        leaderBoss: leader,
    };
}

// =============================================================================
// 4. Unified 10 Hz Small-Grid Combat AI Tick
// =============================================================================

function driveImmobileConstruct(unit: CDOTA_BaseNPC, now: number): void {
    const uNum = unit.entindex() as number;
    if (uNum <= 0 || uNum > 16382 || now < (SoA.UnitStateSoA.manualOrderHoldUntil[uNum] ?? 0)) return;
    if (unit.GetAttackCapability() === UnitAttackCapability.NO_ATTACK) return;
    const isWard = unit.IsOther();
    if (isWard) {
        if (unit.IsOutOfGame() || unit.IsStunned() || unit.IsDisarmed()) return;
        const kd = getKitDriversWardBridge();
        if (kd !== undefined && typeof kd.tryStepStaticWardFromBridge === "function") {
            kd.tryStepStaticWardFromBridge(unit, now);
            return;
        }
    }
    if (unit.IsAttacking() || (!isWard && !IausCore.isUnitControllableForAi(unit, now))) return;
    const myTeam = unit.GetTeamNumber();
    const enemyCache = IausCore.getEnemyTeamCache(myTeam);
    if (enemyCache.count <= 0) return;

    const uPos = unit.GetAbsOrigin();
    const atkRange = unit.Script_GetAttackRange() + 64;
    const rangeSq = atkRange * atkRange;
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestDistSq = rangeSq;
    for (let i = 0; i < enemyCache.count; i++) {
        if (enemyCache.seenByOpponent[i] !== 1 || enemyCache.isAtkImmune[i]) continue;
        const cand = enemyCache.ent[i];
        if (cand === undefined || cand.IsNull() || !cand.IsAlive() || cand.IsInvulnerable()) continue;
        if ((IausCore.getTargetDefenseFlags(enemyCache, i) & SUMMON_SKIP_DEF_MASK) !== 0) continue;
        const dx = enemyCache.x[i] - uPos.x;
        const dy = enemyCache.y[i] - uPos.y;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
            bestDistSq = dSq;
            bestTgt = cand;
        }
    }
    if (bestTgt !== undefined && unit.GetAttackTarget() !== bestTgt) {
        IausCore.issueDirectAttackTarget(unit, unit.entindex(), bestTgt, bestTgt.entindex());
    }
}

function pickSummonPriorityTarget(
    ux: number,
    uy: number,
    oppCache: IausCore.TeamSpatialCache,
    now: number,
): CDOTA_BaseNPC | undefined {
    let bestTgt: CDOTA_BaseNPC | undefined;
    let bestRank = 0;
    let bestDistSq = 1e15;
    const maxObjSq = 1100.0 * 1100.0;
    for (let s = 0; s < oppCache.specialCount; s++) {
        const ci = oppCache.specialCacheIdx[s];
        if (ci < 0 || ci >= oppCache.count || oppCache.seenByOpponent[ci] !== 1 || oppCache.isAtkImmune[ci]) continue;
        const cand = oppCache.ent[ci];
        if (cand === undefined || cand.IsNull() || !cand.IsAlive() || cand.IsInvulnerable()) continue;
        const dx = oppCache.x[ci] - ux;
        const dy = oppCache.y[ci] - uy;
        const dSq = dx * dx + dy * dy;
        if (dSq > maxObjSq) continue;
        if ((IausCore.getTargetDefenseFlags(oppCache, ci) & SUMMON_SKIP_DEF_MASK) !== 0) continue;
        const nm = cand.GetUnitName();
        let rank = 0;
        if (nm.indexOf("ot_prop_blood_chalice") >= 0) rank = 4;
        else if (nm.indexOf("brood_egg_clutch") >= 0) rank = 3;
        else if (nm.indexOf("healing_totem") >= 0) rank = 2;
        if (rank > bestRank || (rank > 0 && rank === bestRank && dSq < bestDistSq)) {
            bestRank = rank;
            bestDistSq = dSq;
            bestTgt = cand;
        }
    }
    if (bestTgt !== undefined) return bestTgt;

    bestDistSq = 950.0 * 950.0;
    for (let m = 0; m < oppCache.markedCount; m++) {
        const ci = oppCache.markedCacheIdx[m];
        if (ci < 0 || ci >= oppCache.count || oppCache.seenByOpponent[ci] !== 1 || oppCache.isAtkImmune[ci]) continue;
        const cand = oppCache.ent[ci];
        const eIdx = oppCache.entIdx[ci];
        if (cand === undefined || cand.IsNull() || !cand.IsAlive() || cand.IsInvulnerable()) continue;
        if ((SoA.UnitStateSoA.focusMarkedUntil[eIdx] ?? 0) <= now) continue;
        if ((IausCore.getTargetDefenseFlags(oppCache, ci) & SUMMON_SKIP_DEF_MASK) !== 0) continue;
        const dx = oppCache.x[ci] - ux;
        const dy = oppCache.y[ci] - uy;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
            bestDistSq = dSq;
            bestTgt = cand;
        }
    }
    return bestTgt;
}

function stepSmallGridSummonMicro(
    u: CDOTA_BaseNPC,
    uIdx: number,
    myCache: IausCore.TeamSpatialCache,
    oppCache: IausCore.TeamSpatialCache,
    tickSeq: number,
    now: number,
): void {
    Dresser.applyUnitCombatFreePath(u, true);
    if (SmallGridNav.hasActiveLocoLease(uIdx, now)) return;
    if (oppCache.count <= 0 || ((tickSeq + uIdx) & 3) !== 0) return;
    if (!IausCore.isUnitControllableForAi(u, now)) return;

    const myCi = myCache.idxByEnt[uIdx];
    const ux = myCi >= 0 ? myCache.x[myCi] : u.GetAbsOrigin().x;
    const uy = myCi >= 0 ? myCache.y[myCi] : u.GetAbsOrigin().y;

    // P1: Lethal AoE Escape
    if (!u.IsRooted() && IausCore.trySampleSummonAoeEscape(ux, uy, uIdx, u.GetTeamNumber(), now)) {
        const ex = IausCore.clampUnitArenaX(IausCore.getSummonEscapeX());
        const ey = IausCore.clampUnitArenaY(IausCore.getSummonEscapeY());
        const ez = SmallGridNav.getArenaCellZ(ex, ey);
        IausCore.issueValidatedOrder(
            u.entindex(),
            UnitOrder.MOVE_TO_POSITION,
            undefined,
            undefined,
            IausCore.getScratchOrderVec(ex, ey, ez),
        );
        return;
    }

    if (u.GetAttackCapability() === UnitAttackCapability.NO_ATTACK) return;

    // P2: Objective & Focus-Mark Sniping
    const prioTgt = pickSummonPriorityTarget(ux, uy, oppCache, now);
    if (prioTgt !== undefined) {
        if (u.GetAttackTarget() !== prioTgt) {
            IausCore.issueDirectAttackTarget(u, u.entindex(), prioTgt, prioTgt.entindex());
        }
        return;
    }

    // P3: Owner Target Sync or Frontline ATTACK_MOVE
    const curTgt = u.GetAttackTarget();
    let curBad = false;
    if (curTgt !== undefined && !curTgt.IsNull()) {
        const ctIdx = SoA.uEntIdx(curTgt);
        const ctCi = ctIdx >= 0 ? oppCache.idxByEnt[ctIdx] : -1;
        if (
            !curTgt.IsAlive() ||
            curTgt.IsInvulnerable() ||
            curTgt.IsAttackImmune() ||
            (ctCi >= 0 && (IausCore.getTargetDefenseFlags(oppCache, ctCi) & SUMMON_SKIP_DEF_MASK) !== 0)
        ) {
            curBad = true;
        }
    }

    const ownerIdx = SoA.UnitStateSoA.summonOwnerEntIdx[uIdx] ?? 0;
    if (ownerIdx > 0 && ownerIdx <= 16382) {
        const ownerCi = myCache.idxByEnt[ownerIdx];
        const ownerEnt = ownerCi >= 0 ? myCache.ent[ownerCi] : undefined;
        const ownerTgt =
            ownerEnt !== undefined && !ownerEnt.IsNull() && ownerEnt.IsAlive() ? ownerEnt.GetAttackTarget() : undefined;
        if (
            ownerTgt !== undefined &&
            !ownerTgt.IsNull() &&
            ownerTgt.IsAlive() &&
            !ownerTgt.IsInvulnerable() &&
            !ownerTgt.IsAttackImmune()
        ) {
            const otIdx = SoA.uEntIdx(ownerTgt);
            const otCi = otIdx >= 0 ? oppCache.idxByEnt[otIdx] : -1;
            if (
                otCi >= 0 &&
                oppCache.seenByOpponent[otCi] === 1 &&
                (IausCore.getTargetDefenseFlags(oppCache, otCi) & SUMMON_SKIP_DEF_MASK) === 0
            ) {
                const odx = oppCache.x[otCi] - ux;
                const ody = oppCache.y[otCi] - uy;
                if (odx * odx + ody * ody <= 1400.0 * 1400.0) {
                    if (curTgt !== ownerTgt) {
                        IausCore.issueDirectAttackTarget(u, u.entindex(), ownerTgt, ownerTgt.entindex());
                    }
                    return;
                }
            }
        }
    }

    if (!u.IsIdle() && !curBad) return;
    const fIdx = oppCache.bestFrontlineIdx >= 0 ? oppCache.bestFrontlineIdx : 0;
    const tx = IausCore.clampUnitArenaX(oppCache.x[fIdx]);
    const ty = IausCore.clampUnitArenaY(oppCache.y[fIdx]);
    const tz = oppCache.z[fIdx];
    IausCore.issueValidatedOrder(
        u.entindex(),
        UnitOrder.ATTACK_MOVE,
        undefined,
        undefined,
        IausCore.getScratchOrderVec(tx, ty, tz),
    );
}

export interface SmallGridAiTickContext {
    readonly now: number;
    readonly commanderHero?: CDOTA_BaseNPC_Hero;
    readonly manualCommanderControl?: boolean;
    readonly spawnedCombatExtras: readonly CDOTA_BaseNPC[];
    readonly liveAllies: readonly CDOTA_BaseNPC[];
    readonly liveEnemies: readonly CDOTA_BaseNPC[];
}

export function stepSmallGridCombatAiTick(ctx: SmallGridAiTickContext): void {
    if (ctx.liveAllies.length === 0 || ctx.liveEnemies.length === 0) return;

    UnitAi.beginUnitAiCombatTick(ctx.liveAllies, ctx.liveEnemies);

    const now = ctx.now;
    const cmd = ctx.commanderHero;
    const tickSeq = IausCore.getUnitAiTickSeq();
    const goodCache = IausCore.getTeamCache(DotaTeam.GOODGUYS);
    const badCache = IausCore.getTeamCache(DotaTeam.BADGUYS);

    // 1. Commander
    const manualCmd = ctx.manualCommanderControl === true;
    if (cmd !== undefined && !cmd.IsNull() && cmd.IsAlive() && !cmd.IsOutOfGame()) {
        const cIdx = cmd.entindex() as number;
        if (cIdx > 0 && !SoA.hasUnitFlag(cIdx, SoA.UnitFlag.DEFEATED | SoA.UnitFlag.BANISHED)) {
            if ((SoA.UnitStateSoA.deployBaseFrozen[cIdx] ?? 0) === 0) {
                freezeDeploymentAttrBasis(cmd);
            }
            if (!SoA.hasUnitFlag2(cIdx, SoA.UnitFlag2.COMBAT_FREE_PATH_STAMPED) && cmd.HasMovementCapability()) {
                Dresser.applyUnitCombatFreePath(cmd, manualCmd);
            }
            if (manualCmd) {
                cmd.SetIdleAcquire(true);
            } else if (IausCore.isUnitControllableForAi(cmd, now)) {
                AutoAi.stepHeroAutoAi(cmd, now, cmd.IsRangedAttacker());
            }
        }
    }

    // 2. Allied Summons, Clones, Spirit Bear & Wards
    const extras = ctx.spawnedCombatExtras;
    const extrasLen = extras.length;
    const extrasStart = extrasLen > 1 ? (tickSeq * 13) % extrasLen : 0;
    for (let k = 0; k < extrasLen; k++) {
        const r = extras[(extrasStart + k) % extrasLen];
        if (r === undefined || r.IsNull() || !r.IsAlive() || r === cmd) continue;
        const rIdx = r.entindex() as number;
        if (rIdx <= 0 || rIdx > 16382 || SoA.hasUnitFlag(rIdx, SoA.UnitFlag.IS_COMMANDER)) continue;
        if (now < (SoA.UnitStateSoA.manualOrderHoldUntil[rIdx] ?? 0)) continue;
        if (
            manualCmd &&
            !SoA.hasUnitFlag2(rIdx, SoA.UnitFlag2.SPIRIT_BEAR) &&
            r.IsHero() &&
            ((typeof r.IsClone === "function" && r.IsClone()) ||
                (typeof r.IsTempestDouble === "function" && r.IsTempestDouble()) ||
                r.HasModifier("modifier_dazzle_nothl_projection_soul_clone"))
        ) {
            if (!SoA.hasUnitFlag2(rIdx, SoA.UnitFlag2.COMBAT_FREE_PATH_STAMPED)) {
                Dresser.applyUnitCombatFreePath(r, true);
            }
            r.SetIdleAcquire(true);
            continue;
        }
        const gcIdx = goodCache.idxByEnt[rIdx];
        if ((gcIdx >= 0 ? goodCache.isOther[gcIdx] : r.IsOther()) || !r.HasMovementCapability()) {
            driveImmobileConstruct(r, now);
            continue;
        }
        const isTactical =
            SoA.hasUnitFlag(rIdx, TACTICAL_UNIT_AI_MASK) ||
            SoA.hasUnitFlag2(rIdx, SoA.UnitFlag2.SPIRIT_BEAR) ||
            r.IsHero() ||
            r.HasInventory();
        if (!isTactical) {
            stepSmallGridSummonMicro(r, rIdx, goodCache, badCache, tickSeq, now);
            continue;
        }
        if (!SoA.hasUnitFlag2(rIdx, SoA.UnitFlag2.COMBAT_FREE_PATH_STAMPED)) {
            Dresser.applyUnitCombatFreePath(r, false);
        }
        if (IausCore.isUnitControllableForAi(r, now)) {
            UnitAi.stepUnitTacticalAi(r, now);
        }
    }

    // 3. Enemy Army / Heroes / Bosses / Summons / Wards
    const enemies = ctx.liveEnemies;
    const enemiesLen = enemies.length;
    const enemiesStart = enemiesLen > 1 ? (tickSeq * 13) % enemiesLen : 0;
    for (let k = 0; k < enemiesLen; k++) {
        const e = enemies[(enemiesStart + k) % enemiesLen];
        if (e === undefined || e.IsNull() || !e.IsAlive() || e === cmd) continue;
        const eIdx = e.entindex() as number;
        if (eIdx <= 0 || eIdx > 16382) continue;
        const bcIdx = badCache.idxByEnt[eIdx];
        if ((bcIdx >= 0 ? badCache.isOther[bcIdx] : e.IsOther()) || !e.HasMovementCapability()) {
            driveImmobileConstruct(e, now);
            continue;
        }
        const isTactical =
            SoA.hasUnitFlag(eIdx, TACTICAL_UNIT_AI_MASK) ||
            SoA.hasUnitFlag2(eIdx, SoA.UnitFlag2.SPIRIT_BEAR) ||
            e.IsHero() ||
            e.HasInventory();
        if (!isTactical) {
            stepSmallGridSummonMicro(e, eIdx, badCache, goodCache, tickSeq, now);
            continue;
        }
        if (!SoA.hasUnitFlag2(eIdx, SoA.UnitFlag2.COMBAT_FREE_PATH_STAMPED)) {
            Dresser.applyUnitCombatFreePath(e, false);
        }
        if (IausCore.isUnitControllableForAi(e, now)) {
            UnitAi.stepUnitTacticalAi(e, now);
        }
    }

    UnitAi.pruneHazardsAndZonesTick(now);
}
