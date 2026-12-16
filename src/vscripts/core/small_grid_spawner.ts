/**
 * Small-Grid CHC Arena Encounter Spawner & Unified 10 Hz AI Driver (`src/vscripts/core/small_grid_spawner.ts`).
 *
 * Replaces the retired 4,214-LOC `unit_roster_bridge.ts` with a lean, portable arena core:
 *  - Side-effect registration of `ot_u_*` abilities & `mod_ot_u_*` modifiers (`unit_abilities_entry`).
 *  - Server init, reload hooks, crash-ability stripping, KV aura slot caching, and Commander selection/prewarm helpers.
 *  - Clean small-grid arena spawners for Creep Packs (`ED*` + `EC*`), Hero Encounters (`CM*`), and Act Bosses
 *    (with optional Twin Bosses gated behind `BALANCE.combat.optionalMechanics.twinBossesEnabled`).
 *  - Unified 10 Hz small-grid Combat AI tick (`stepSmallGridCombatAiTick`) delegating to `unit_tactical_ai`
 *    and `small_grid_nav` with ZERO `PairDirector` / `RtsFlow` / `Steer` coupling.
 */

import { reloadUnitAbilitySpecs } from "../units/abilities/unit_abilities_entry";

import * as AutoAi from "../ai/auto_ai";
import * as AiSpecs from "../data/ai_cast_specs_generated";
import * as CmdGen from "../data/commanders_generated";
import * as Catalog from "../data/catalog";
import { EC_PASSIVE_GROUPS, ED_BASE_CREEP_POOL_GEN } from "../data/ec_passive_pool_generated";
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
import * as EnemyCmSpawner from "./enemy_cm_encounter_spawner";
import * as KillBounty from "./enemy_kill_bounty";
import * as StatBaker from "./enemy_stat_baker";
import { safeRemoveEntity, safeRemoveItem, syncLifecycleQueues } from "./entity_lifecycle";
import { resolveAbilityExtraPrecacheUnit, type HeroPrecacheQueue } from "./hero_precache_queue";
import { deriveSubSeed, SeededRng } from "./seeded_rng";
import * as SoA from "./unit_state_soa";

export { mountBoggRoll } from "./bogg_roll";

type DataDrivenAbility = CDOTABaseAbility & {
    ApplyDataDrivenModifier?: (
        caster: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC,
        modifierName: string,
        modifierTable: Record<string, unknown>,
    ) => CDOTA_Buff | undefined;
};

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

const PURE_STAT_COMBAT_AURA_SET: Readonly<Record<string, true | undefined>> = {
    ot_u_bastion_ward_aura: true,
    ot_u_conduit_haste_aura: true,
    ot_u_dread_erosion_aura: true,
    ot_u_immolation_chill_aura: true,
    ot_u_pact_sustain_aura: true,
    ot_u_war_banner_aura: true,
};

let ecPassiveDedupByAbility: Record<string, string | undefined> | undefined;
let kitDriversWardBridge: LazyKitDriversWardBridge | undefined;
let edBaseEntryList: readonly { uid: string; npcName: string; isRanged: boolean }[] | undefined;

function getEcPassiveDedupByAbility(): Record<string, string | undefined> {
    if (ecPassiveDedupByAbility === undefined) {
        const map: Record<string, string | undefined> = {};
        for (let i = 0; i < EC_PASSIVE_GROUPS.length; i++) {
            const g = EC_PASSIVE_GROUPS[i];
            for (let k = 0; k < g.abilityIds.length; k++) {
                map[g.abilityIds[k]] = g.dedupGroup;
            }
            if (g.meleeOnlyIds !== undefined) {
                for (let k = 0; k < g.meleeOnlyIds.length; k++) {
                    map[g.meleeOnlyIds[k]] = g.dedupGroup;
                }
            }
        }
        ecPassiveDedupByAbility = map;
    }
    return ecPassiveDedupByAbility;
}

function getKitDriversWardBridge(): LazyKitDriversWardBridge | undefined {
    if (kitDriversWardBridge === undefined) {
        const dynReq = require as unknown as (this: void, modName: string) => LazyKitDriversWardBridge;
        kitDriversWardBridge = dynReq("units.ai.unit_kit_drivers");
    }
    return kitDriversWardBridge;
}

function getEdBaseEntryList(): readonly { uid: string; npcName: string; isRanged: boolean }[] {
    if (edBaseEntryList === undefined) {
        const seen: Record<string, true | undefined> = {};
        const list: { uid: string; npcName: string; isRanged: boolean }[] = [];
        for (const skinKey in ED_BASE_CREEP_POOL_GEN) {
            const normal = ED_BASE_CREEP_POOL_GEN[skinKey]?.NORMAL;
            if (normal === undefined) continue;
            const picks: readonly [string, boolean][] = [
                [normal.melee.uid, false],
                [normal.ranged.uid, true],
                [normal.flagbearer.uid, false],
                [normal.siege.uid, true],
            ];
            for (let i = 0; i < picks.length; i++) {
                const [uid, isRanged] = picks[i];
                if (uid === "" || seen[uid] === true) continue;
                const npcName = UnitCat.UNIT_BY_UID[uid]?.npc ?? "";
                if (npcName === "") continue;
                seen[uid] = true;
                list.push({ uid, npcName, isRanged });
            }
        }
        edBaseEntryList = list;
    }
    return edBaseEntryList;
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

export function resolveUnitKvAuraSlotMask(unit: CDOTA_BaseNPC): number {
    const uIdx = SoA.uEntIdx(unit);
    if (uIdx >= 0) {
        const cached = SoA.UnitStateSoA.kvAuraState[uIdx] ?? 0;
        if ((cached & 1) !== 0) {
            return cached >>> 1;
        }
    }
    let slotMask = 0;
    let hasBossBlocked = false;
    const cnt = math.min(24, unit.GetAbilityCount());
    for (let i = 0; i < cnt; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        const nm = ab.GetAbilityName();
        if (nm === "") continue;
        if (AiSpecs.BLOCKED_BOSS_TARGET_SPELLS_GEN[nm] === true) {
            hasBossBlocked = true;
        }
        if (ab.GetLevel() > 0 && PURE_STAT_COMBAT_AURA_SET[nm] === true) {
            slotMask |= 1 << i;
        }
    }
    SoA.setEntFlag2(unit, SoA.UnitFlag2.HAS_BOSS_BLOCKED_SPELL, hasBossBlocked);
    if (uIdx >= 0) {
        SoA.UnitStateSoA.kvAuraState[uIdx] = 1 | (slotMask << 1);
    }
    return slotMask;
}

export function applyCombatOnlyUnitAuras(unit: CDOTA_BaseNPC | undefined): void {
    if (unit === undefined || unit.IsNull() || !unit.IsAlive()) return;
    let mask = resolveUnitKvAuraSlotMask(unit);
    if (mask === 0) return;
    for (let i = 0; mask !== 0 && i < 24; i++) {
        const bit = 1 << i;
        if ((mask & bit) === 0) continue;
        mask &= ~bit;
        const ab = unit.GetAbilityByIndex(i) as DataDrivenAbility | undefined;
        if (ab === undefined || ab.IsNull() || ab.GetLevel() <= 0) continue;
        const abName = ab.GetAbilityName();
        const auraMod = `mod_${abName}_aura`;
        if (!unit.HasModifier(auraMod) && typeof ab.ApplyDataDrivenModifier === "function") {
            ab.ApplyDataDrivenModifier(unit, unit, auraMod, {});
        }
    }
}

export function removeCombatOnlyUnitAuras(unit: CDOTA_BaseNPC | undefined): void {
    if (unit === undefined || unit.IsNull()) return;
    let mask = resolveUnitKvAuraSlotMask(unit);
    if (mask === 0) return;
    for (let i = 0; mask !== 0 && i < 24; i++) {
        const bit = 1 << i;
        if ((mask & bit) === 0) continue;
        mask &= ~bit;
        const ab = unit.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        unit.RemoveModifierByName(`mod_${ab.GetAbilityName()}_aura`);
    }
}

export function onCombatArenaActivated(origin: Vector, halfExtentX: number, halfExtentY: number): void {
    ensureUnitServerInitialized();
    UnitEventHub.setActiveArenaBounds(origin, halfExtentX, halfExtentY);
    AutoAi.initSmallGridCombatArena(origin, halfExtentX, halfExtentY);
    KillBounty.clearEnemyKillBountyRegistry();
}

export function onCombatRoundEnded(commander: CDOTA_BaseNPC_Hero | undefined): void {
    KillBounty.clearEnemyKillBountyRegistry();
    UnitEventHub.endCombatRoundCleanup();
    UnitAi.resetUnitTacticalAiState();
    if (commander !== undefined && !commander.IsNull()) {
        Dresser.removeUnitCombatFreePath(commander);
        commander.SetIdleAcquire(false);
        UnitEventHub.purgeTransientUnitModifiers(commander);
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
// 2. Elite Passives, Visuals & Curated Edict Roll
// =============================================================================

export function mountDraftedEcPassives(
    unit: CDOTA_BaseNPC,
    rng: SeededRng,
    count: number,
    targetLevel = 1,
): string[] {
    const mounted: string[] = [];
    if (!IsServer() || unit === undefined || unit.IsNull() || !unit.IsAlive() || count <= 0) {
        return mounted;
    }
    const lvClamp = math.max(1, math.floor(targetLevel));
    const existingIds: Record<string, true | undefined> = {};
    const existingGroups: Record<string, true | undefined> = {};
    const dedupByAb = getEcPassiveDedupByAbility();
    const existCnt = math.min(24, unit.GetAbilityCount());
    for (let i = 0; i < existCnt; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (ab === undefined || ab.IsNull()) continue;
        const nm = ab.GetAbilityName();
        if (nm === "" || nm === "generic_hidden" || nm === "attribute_bonus") continue;
        existingIds[nm] = true;
        const dg = dedupByAb[nm];
        if (dg !== undefined && dg !== "") existingGroups[dg] = true;
    }

    const effCount = math.max(0, math.floor(count));
    const groups = EC_PASSIVE_GROUPS;
    if (effCount > 0 && groups.length > 0) {
        const atkCap = unit.GetAttackCapability();
        const isRanged = atkCap === UnitAttackCapability.RANGED_ATTACK || unit.IsRangedAttacker();
        const isMelee = atkCap === UnitAttackCapability.MELEE_ATTACK && !isRanged;

        const compatIds: string[] = [];
        const seenCompatIds: Record<string, true | undefined> = {};
        const seenCompatGroups: Record<string, true | undefined> = {};
        for (let i = 0; i < groups.length; i++) {
            const g = groups[i];
            if (g.attackCapFilter === "MELEE_ONLY" && !isMelee) continue;
            if (g.attackCapFilter === "RANGED_ONLY" && !isRanged) continue;
            if (existingGroups[g.dedupGroup] === true || seenCompatGroups[g.dedupGroup] === true) continue;
            const ids = g.abilityIds;
            const meleeIds = isMelee ? g.meleeOnlyIds : undefined;
            if ((ids === undefined || ids.length === 0) && (meleeIds === undefined || meleeIds.length === 0)) continue;
            let resolved = "";
            let eligCount = 0;
            for (let pass = 0; pass < 2; pass++) {
                const list = pass === 0 ? ids : meleeIds;
                if (list === undefined) continue;
                for (let k = 0; k < list.length; k++) {
                    const cand = list[k];
                    if (
                        cand === "" ||
                        CREATURE_CRASH_BLACKLIST_MODS[cand] !== undefined ||
                        existingIds[cand] === true ||
                        seenCompatIds[cand] === true
                    ) {
                        continue;
                    }
                    eligCount += 1;
                    if (eligCount === 1 || rng.nextInt(1, eligCount) === 1) {
                        resolved = cand;
                    }
                }
            }
            if (resolved === "") continue;
            seenCompatGroups[g.dedupGroup] = true;
            seenCompatIds[resolved] = true;
            compatIds.push(resolved);
        }
        const want = math.min(effCount, compatIds.length);
        for (let i = 0; i < want; i++) {
            const swapIdx = rng.nextInt(i, compatIds.length - 1);
            const resolved = compatIds[swapIdx];
            compatIds[swapIdx] = compatIds[i];
            compatIds[i] = resolved;
            let ab = unit.FindAbilityByName(resolved);
            if (ab === undefined || ab.IsNull()) ab = unit.AddAbility(resolved);
            if (ab === undefined || ab.IsNull()) continue;
            const abLv = math.min(math.max(1, ab.GetMaxLevel()), lvClamp);
            ab.SetHidden(false);
            ab.SetActivated(true);
            if (ab.GetLevel() !== abLv) ab.SetLevel(abLv);
            if (ab.IsPassive()) ab.RefreshIntrinsicModifier();
            mounted.push(resolved);
        }
    }

    if (mounted.length > 0) {
        const uIdx = SoA.uEntIdx(unit);
        if (uIdx >= 0) {
            SoA.UnitStateSoA.kvAuraState[uIdx] = 0;
            UnitAi.notifyUnitAbilitiesChanged(uIdx);
        }
        applyCombatOnlyUnitAuras(unit);
        UnitEventHub.rebindUnitPassives(unit);
    }
    return mounted;
}

function resolveEliteRingRadius(unit: CDOTA_BaseNPC, rules: Enc.EliteCreepPromotionRulesSpecGen): number {
    const npcName = unit.GetUnitName();
    const kv = GetUnitKeyValuesByName(npcName) as Record<string, unknown> | undefined;
    const kvRing = kv !== undefined ? (tonumber(tostring(kv.RingRadius ?? "0")) ?? 0) : 0;
    let baseR = kvRing > 0 ? kvRing : 0;
    if (baseR <= 0 && string.sub(npcName, 1, 9) === "npc_ot_u_") {
        const spec = UnitCat.UNIT_BY_UID[string.upper(string.sub(npcName, 10))];
        if (spec !== undefined && spec.bodyVisR > 0) baseR = spec.bodyVisR;
    }
    if (baseR <= 0) baseR = math.max(45, unit.GetPaddedCollisionRadius() * 2.2);
    return math.max(42, math.min(165, math.floor(baseR * rules.eliteRingRadiusMult + 0.5)));
}

export function applyEliteUnitVisuals(
    unit: CDOTA_BaseNPC,
    scaleMult?: number,
    extraHbOffset?: number,
    playSpawnRoar = false,
): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || !unit.IsAlive()) return;
    const rules = Enc.ELITE_PROMOTION_RULES_GEN;
    const uIdx = SoA.uEntIdx(unit);
    if (uIdx >= 0) {
        SoA.setUnitFlag(uIdx, SoA.UnitFlag.IS_HERO_CREEP);
    }
    const effScale = scaleMult !== undefined && scaleMult > 0 ? scaleMult : rules.eliteScaleMult > 0 ? rules.eliteScaleMult : 1.12;
    if (math.abs(effScale - 1.0) > 0.001) {
        Dresser.setDressedUnitTargetScale(unit, unit.GetModelScale() * effScale);
    }
    const baseHb = StatBaker.resolveBaseHealthBarOffset(unit);
    unit.SetHealthBarOffsetOverride(math.floor(baseHb * effScale + (extraHbOffset ?? rules.eliteHbExtraOffset)));

    const ringRadius = resolveEliteRingRadius(unit, rules);
    if (rules.enableEliteVfx && !unit.HasModifier("modifier_ot_ec_elite_visual")) {
        const vfxRgb = rules.eliteVfxRgb;
        unit.AddNewModifier(unit, undefined, "modifier_ot_ec_elite_visual", {
            ring_radius: ringRadius,
            r: vfxRgb[0],
            g: vfxRgb[1],
            b: vfxRgb[2],
        });
    }
    if (playSpawnRoar && UnitEventHub.canSpawnFX()) {
        const rgb = rules.eliteSpawnRoarRgb;
        const roarDur = 0.55;
        const roarDist = math.max(180, math.floor(ringRadius * 2.4 + 0.5));
        const fx = ParticleManager.CreateParticle(
            "particles/enemies/elite_roar.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            unit,
        );
        ParticleManager.SetParticleControl(fx, 1, Vector(roarDist / roarDur, roarDur, ringRadius));
        ParticleManager.SetParticleControl(fx, 15, Vector(rgb[0], rgb[1], rgb[2]));
        ParticleManager.ReleaseParticleIndex(fx);
    }
}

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
    isEcEliteCreep: boolean,
): void {
    const packCtx: EncounterEdicts.EdictPackContext = { isEcEliteCreep };
    for (let i = 0; i < edicts.length; i++) {
        const id = edicts[i];
        if (id !== undefined && id !== "" && id !== "NONE") {
            EncounterEdicts.applyEncounterEdictModifier(unit, id, isCaptain, packCtx);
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

export interface SmallGridCreepPackParams {
    readonly arenaOrigin: Vector;
    readonly round: number;
    readonly act: number;
    readonly seed: number;
    readonly edicts?: readonly Catalog.EdictId[];
    readonly amonPlan?: AmonScalingPlan;
    readonly registerDamageUnit?: (u: CDOTA_BaseNPC) => void;
    readonly onUnitSpawned?: (u: CDOTA_BaseNPC) => void;
}

export function spawnSmallGridCreepPack(params: SmallGridCreepPackParams): SmallGridSpawnResult {
    const rng = new SeededRng(deriveSubSeed(params.seed, params.round * 131 + 0x31));
    const act = math.max(1, math.min(5, math.floor(params.act)));
    const edicts: Catalog.EdictId[] =
        params.edicts !== undefined ? params.edicts.slice() : rollCuratedEdicts(act >= 3 ? 1 : 0, deriveSubSeed(params.seed, params.round * 71 + 7));
    const plan = isAmonDirectorEnabled() && params.amonPlan !== undefined
        ? params.amonPlan
        : makeNeutralAmonScalingPlan(params.round);

    const hpScale = 1.0 + (act - 1) * 0.45 + math.max(0, params.round - 1) * 0.08;
    const atkScale = 1.0 + (act - 1) * 0.30 + math.max(0, params.round - 1) * 0.05;
    const armorDelta = (act - 1) * 2;

    const edPool = getEdBaseEntryList();
    const ecPool: UnitCat.EnemyCreepSpec[] = [];
    const targetTierMax = math.min(6, act + 1);
    for (let i = 0; i < UnitCat.ENEMY_CREEPS.length; i++) {
        const c = UnitCat.ENEMY_CREEPS[i];
        if (c.npc !== "" && c.tier <= targetTierMax) {
            ecPool.push(c);
        }
    }
    const ecFallback = ecPool.length > 0 ? ecPool : UnitCat.ENEMY_CREEPS;

    const faceDir = Vector(0, -1, 0);
    const baseX = params.arenaOrigin.x;
    const baseY = params.arenaOrigin.y + 420;
    const baseZ = params.arenaOrigin.z;

    const eliteCount = act >= 3 ? 2 : 1;
    const baseCreepCount = math.min(5, 3 + math.floor(act / 2));
    const spawned: CDOTA_BaseNPC[] = [];
    let totalHp = 0;

    // Front row: `ED*` base creeps
    for (let i = 0; i < baseCreepCount; i++) {
        const entry = edPool.length > 0 ? edPool[rng.nextInt(0, edPool.length - 1)] : undefined;
        const uid = entry?.uid ?? "ED001";
        const npcName = entry?.npcName ?? UnitCat.UNIT_BY_UID[uid]?.npc ?? "npc_ot_u_ed001";
        const offsetX = (i - (baseCreepCount - 1) * 0.5) * 150;
        const pos = Vector(baseX + offsetX, baseY - 60, baseZ);
        const u = CreateUnitByName(npcName, pos, false, undefined, undefined, DotaTeam.BADGUYS);
        if (u === undefined || u.IsNull()) continue;
        FindClearSpaceForUnit(u, pos, true);
        u.SetForwardVector(faceDir);
        u.SetIdleAcquire(true);
        u.SetAcquisitionRange(9999);
        Dresser.dressSpawnedCreature(u, uid);
        stripCreatureCrashAbilities(u);
        Dresser.initUnitAbilitiesAndAnim(u);
        StatBaker.bakeEnemyStats(u, {
            profileId: "REGULAR",
            round: params.round,
            hpScale,
            atkScale,
            armorDelta,
        });
        StatBaker.bakeRegularEnemyCreepAmonStats(u, plan, []);
        applyCombatOnlyUnitAuras(u);
        UnitEventHub.rebindUnitPassives(u);
        KillBounty.registerEnemyKillBountyTarget(u, KillBounty.KillBountyTier.CREEP);
        if (params.registerDamageUnit !== undefined) params.registerDamageUnit(u);
        if (params.onUnitSpawned !== undefined) params.onUnitSpawned(u);
        spawned.push(u);
        totalHp += math.max(1, u.GetMaxHealth());
    }

    // Back/anchor row: `EC*` elite creeps with drafted passives + curated Edicts
    for (let i = 0; i < eliteCount; i++) {
        const ec = ecFallback[rng.nextInt(0, ecFallback.length - 1)];
        if (ec === undefined || ec.npc === "") continue;
        const offsetX = eliteCount === 1 ? 0 : (i === 0 ? -170 : 170);
        const pos = Vector(baseX + offsetX, baseY + 120, baseZ);
        const u = CreateUnitByName(ec.npc, pos, false, undefined, undefined, DotaTeam.BADGUYS);
        if (u === undefined || u.IsNull()) continue;
        FindClearSpaceForUnit(u, pos, true);
        u.SetForwardVector(faceDir);
        u.SetIdleAcquire(true);
        u.SetAcquisitionRange(9999);
        const eIdx = SoA.uEntIdx(u);
        if (eIdx >= 0) {
            SoA.setUnitFlag(eIdx, SoA.UnitFlag.IS_CAPTAIN | SoA.UnitFlag.HAS_ACTIVE_SPELLS);
        }
        Dresser.dressSpawnedCreature(u, ec.uid);
        stripCreatureCrashAbilities(u);
        Dresser.initUnitAbilitiesAndAnim(u);
        StatBaker.bakeEnemyStats(u, {
            profileId: "REGULAR",
            round: params.round,
            hpScale: hpScale * 1.45,
            atkScale: atkScale * 1.15,
            armorDelta: armorDelta + 3,
        });
        mountDraftedEcPassives(u, rng, Enc.ELITE_PROMOTION_RULES_GEN.passiveDraftCount, math.min(4, act));
        applyEliteUnitVisuals(u, undefined, undefined, i === 0);
        StatBaker.bakeRegularEnemyCreepAmonStats(u, plan, edicts);
        if (edicts.length > 0) {
            applyEdictsToSpawnedUnit(u, edicts, true, true);
        }
        applyCombatOnlyUnitAuras(u);
        UnitEventHub.rebindUnitPassives(u);
        KillBounty.registerEnemyKillBountyTarget(u, KillBounty.KillBountyTier.CREEP);
        if (params.registerDamageUnit !== undefined) params.registerDamageUnit(u);
        if (params.onUnitSpawned !== undefined) params.onUnitSpawned(u);
        spawned.push(u);
        totalHp += math.max(1, u.GetMaxHealth());
    }

    return { spawned, edicts, initialEnemyHp: math.max(1, totalHp) };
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
        applyEdictsToEnemy: (e, list, isCap) => applyEdictsToSpawnedUnit(e, list, isCap, false),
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
                applyEdictsToEnemy: (e, list, isCap) => applyEdictsToSpawnedUnit(e, list, isCap, false),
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
        applyEdictsToSpawnedUnit(boss, edicts, true, false);
    }
    applyCombatOnlyUnitAuras(boss);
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
