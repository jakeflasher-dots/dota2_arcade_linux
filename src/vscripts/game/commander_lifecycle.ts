/**
 * Lean Commander Lifecycle, Hero Selection, Wearable Sanitizer & Spawn Routing (`game/commander_lifecycle.ts`).
 *
 * Keeps hero pick/bind/replace, wearable sanitization, `OnNPCSpawned` (SoA reset, summon models,
 * illusion/clone/Tempest Double/Nothl Soul dressing, ward no-collision, mid-combat summon/ward
 * `damageHub` registration), persistent Meepo clone sync, and OMG slot/signature actions.
 * Purged: Sanctuary training dummy, anvil, door re-roll, zero-vision prep tricks, bookmarks.
 */

import * as RpgStats from "../core/commander_rpg_stats";
import {
    isProtectedUnitWearableChild,
    resolveIllusionOrCloneSourceUnit,
    safeRemoveEntity,
} from "../core/entity_lifecycle";
import * as FurArmyGuard from "../core/fur_army_guard";
import { applyMainCommanderCosmeticSet, cleanupCommanderCosmetics } from "../core/inventory_lock";
import { acquireNoDraw, clearAllNoDraw, hasNoDrawLease, releaseNoDraw } from "../core/nodraw_lease";
import { projectGold, publishTable } from "../core/numeric_text";
import { OverhaulHooks } from "../core/overhaul_hooks_bridge";
import * as PerfTrace from "../core/perf_trace";
import * as SmallGrid from "../core/small_grid_spawner";
import {
    UnitFlag,
    UnitFlag2,
    UnitStateSoA,
    clearUnitFlag,
    ensureFreshUnitSlot,
    hasEntFlag,
    hasEntFlag2,
    hasUnitFlag,
    isEngineManagedHelperUnit,
    setEntFlag,
    setUnitFlag,
    uEntIdx,
} from "../core/unit_state_soa";
import * as Catalog from "../data/catalog";
import { SUMMON_MODELS } from "../data/cosmetic_vfx_generated";
import * as OtMod from "../modifiers/ot_modifiers";
import * as OmgArbiter from "../omg/omg_arbiter";
import * as Dresser from "../units/unit_dresser";
import * as GC from "./game_constants";
import type { GameModeHost } from "./game_host_types";

const serverSnapRef = globalThis as {
    __otServerOmgUpgradesSnap?: OtOmgUpgradesNetTable;
    __otInOmgProxySpawn?: boolean;
};

const MOD_DAZZLE_NOTHL_SOUL_CLONE = "modifier_dazzle_nothl_projection_soul_clone";

function isDazzleNothlSoulClone(npc: CDOTA_BaseNPC | undefined): boolean {
    if (npc === undefined || npc.IsNull()) return false;
    return npc.HasModifier(MOD_DAZZLE_NOTHL_SOUL_CLONE);
}

function clearOverhaulPersistentStacksSafe(): void {
    const fn = OverhaulHooks.clearPersistentStacks;
    if (fn !== undefined) fn();
}

function syncHeroOverhaulsSafe(unit: CDOTA_BaseNPC): void {
    const fn = OverhaulHooks.syncUnitOverhauls;
    if (fn !== undefined) fn(unit);
}

function resolveOverrideHeroNpc(raw: string): string {
    if (raw === "") return "";
    const uidMeta = Catalog.COMMANDER_BY_UID[string.upper(raw)];
    return uidMeta !== undefined ? uidMeta.heroNpc : raw;
}

export function OnDotaPlayerPickHero(gm: GameModeHost, ev: DotaPlayerPickHeroEvent): void {
    if (gm.inSelectCommanderHero) return;
    const hName = ev.hero ?? "";
    if (hName !== "") {
        EnsurePlayerHeroEconReady(gm, hName, GC.PLAYER_ID, () => {
            if (gm.IsCommanderReady() && gm.commanderHero!.GetUnitName() === hName) {
                Dresser.reassertDressedHeroVisuals(gm.commanderHero);
                ScheduleHeroWearableSanitizer(gm, gm.commanderHero!);
            }
        });
    }
}

export function spawnFallbackCommanderAfterEconReady(gm: GameModeHost, rawHeroArg: string): void {
    const uidMeta = rawHeroArg !== "" ? Catalog.COMMANDER_BY_UID[string.upper(rawHeroArg)] : undefined;
    if (uidMeta !== undefined) {
        gm.selectedCommanderUid = uidMeta.uid;
    }
    const heroNpc = uidMeta !== undefined ? uidMeta.heroNpc : rawHeroArg;
    EnsurePlayerHeroEconReady(gm, heroNpc, GC.PLAYER_ID, () => {
        if (gm.IsCommanderReady() || gm.inSelectCommanderHero || gm.inBindCommanderHero) return;
        const lateEnt = PlayerResource.GetSelectedHeroEntity(GC.PLAYER_ID);
        if (lateEnt !== undefined && !lateEnt.IsNull()) {
            BindCommanderHero(gm, lateEnt);
            return;
        }
        const plr = PlayerResource.GetPlayer(GC.PLAYER_ID);
        if (plr !== undefined && !plr.IsNull()) {
            gm.inSelectCommanderHero = true;
            const created = CreateHeroForPlayer(heroNpc, plr);
            if (created !== undefined && !created.IsNull()) {
                plr.SetAssignedHeroEntity(created);
            }
            gm.inSelectCommanderHero = false;
            if (created !== undefined && !created.IsNull()) {
                BindCommanderHero(gm, created);
            }
        }
    });
}

export function OnStateChange(gm: GameModeHost): void {
    const st = GameRules.State_Get();
    if (st === GameState.CUSTOM_GAME_SETUP) {
        GameRules.SetHeroSelectionTime(gm.skipHeroSelection ? 0.5 : 999999.0);
    }
    if (st === GameState.CUSTOM_GAME_SETUP || st === GameState.HERO_SELECTION) {
        if (PlayerResource.IsValidPlayerID(GC.PLAYER_ID)) {
            PlayerResource.SetCustomTeamAssignment(GC.PLAYER_ID, DotaTeam.GOODGUYS);
            const p = PlayerResource.GetPlayer(GC.PLAYER_ID);
            if (p !== undefined && !p.IsNull() && p.GetTeamNumber() !== DotaTeam.GOODGUYS) {
                p.SetTeam(DotaTeam.GOODGUYS);
            }
        }
    }
    if (st >= GameState.STRATEGY_TIME && st <= GameState.PRE_GAME) {
        if (!gm.commanderLocked) {
            const selNative = PlayerResource.GetSelectedHeroName(GC.PLAYER_ID) ?? "";
            const autoHero =
                gm.selectedCommanderHero !== "" && SmallGrid.isRegisteredCommander(gm.selectedCommanderHero)
                    ? gm.selectedCommanderHero
                    : selNative !== ""
                      ? selNative
                      : SmallGrid.getDefaultCommanderHeroNpc();
            const prevAutoHero = gm.selectedCommanderHero;
            gm.selectedCommanderHero = autoHero;
            if (gm.selectedCommanderUid === "") {
                gm.selectedCommanderUid = Catalog.COMMANDER_BY_HERO[autoHero]?.uid ?? "";
            }
            gm.selectedRpgAlloc = RpgStats.adaptRpgAllocForHeroSwitch(gm.selectedRpgAlloc, prevAutoHero, autoHero);
            gm.commanderLocked = true;
            const plr0 = PlayerResource.GetPlayer(GC.PLAYER_ID);
            if (!gm.heroSelectionNativeLocked && plr0 !== undefined && !plr0.IsNull() && selNative === "") {
                gm.heroSelectionNativeLocked = true;
                plr0.SetSelectedHero(autoHero);
            }
            if ((PlayerResource.GetSelectedHeroName(GC.PLAYER_ID) ?? "") !== autoHero) {
                gm.pendingStrategyCommanderOverride = gm.selectedCommanderUid !== "" ? gm.selectedCommanderUid : autoHero;
            }
            gm.MarkNetDirty(GC.NET_STATE | GC.NET_OMG);
            GC.GD.NetDoors.FlushNetTables(gm);
        }
        const targetHero =
            gm.pendingStrategyCommanderOverride !== ""
                ? resolveOverrideHeroNpc(gm.pendingStrategyCommanderOverride)
                : (PlayerResource.GetSelectedHeroName(GC.PLAYER_ID) ?? "");
        if (targetHero !== "") {
            EnsurePlayerHeroEconReady(gm, targetHero, GC.PLAYER_ID, () => {
                if (gm.IsCommanderReady() && gm.commanderHero!.GetUnitName() === targetHero) {
                    Dresser.reassertDressedHeroVisuals(gm.commanderHero);
                    ScheduleHeroWearableSanitizer(gm, gm.commanderHero!);
                }
            });
        }
    }
    if (st >= GameState.PRE_GAME && gm.pendingStrategyCommanderOverride !== "") {
        const existing = PlayerResource.GetSelectedHeroEntity(GC.PLAYER_ID);
        if (existing !== undefined && !existing.IsNull()) {
            const overrideNpc = gm.pendingStrategyCommanderOverride;
            gm.pendingStrategyCommanderOverride = "";
            SelectCommanderHero(gm, overrideNpc);
        }
    } else if (
        !gm.IsCommanderReady() &&
        !gm.inSelectCommanderHero &&
        !gm.inBindCommanderHero &&
        st >= GameState.PRE_GAME
    ) {
        const existing = PlayerResource.GetSelectedHeroEntity(GC.PLAYER_ID);
        if (existing !== undefined && !existing.IsNull()) {
            BindCommanderHero(gm, existing);
        }
    }

    if (st === GameState.GAME_IN_PROGRESS) {
        if (gm.IsCommanderReady()) {
            gm.SyncEngineGoldDisplay();
            gm.MarkNetDirty(GC.NET_STATE);
        } else {
            let waitedSec = 2.5;
            GameRules.GetGameModeEntity().SetContextThink(
                "OtCommanderFallbackSpawn",
                () => {
                    if (gm.IsCommanderReady() || gm.inSelectCommanderHero || gm.inBindCommanderHero) {
                        return undefined;
                    }
                    const ent = PlayerResource.GetSelectedHeroEntity(GC.PLAYER_ID);
                    if (ent !== undefined && !ent.IsNull()) {
                        const ov = gm.pendingStrategyCommanderOverride;
                        const ovUid = ov !== "" ? Catalog.COMMANDER_BY_UID[string.upper(ov)]?.uid : undefined;
                        if (
                            ov !== "" &&
                            (ent.GetUnitName() !== resolveOverrideHeroNpc(ov) ||
                                (ovUid !== undefined && gm.selectedCommanderUid !== ovUid))
                        ) {
                            gm.pendingStrategyCommanderOverride = "";
                            SelectCommanderHero(gm, ov);
                            return undefined;
                        }
                        gm.pendingStrategyCommanderOverride = "";
                        BindCommanderHero(gm, ent);
                        return undefined;
                    }
                    const plrNow = PlayerResource.GetPlayer(GC.PLAYER_ID);
                    if (plrNow === undefined || plrNow.IsNull()) {
                        waitedSec += 0.25;
                        return waitedSec < 30.0 ? 0.25 : undefined;
                    }
                    const selName = PlayerResource.GetSelectedHeroName(GC.PLAYER_ID) ?? "";
                    const hasSelected =
                        PlayerResource.HasSelectedHero(GC.PLAYER_ID) ||
                        PlayerResource.GetSelectedHeroID(GC.PLAYER_ID) > 0 ||
                        selName !== "";
                    if (hasSelected && (waitedSec < 12.0 || (selName === "" && waitedSec < 20.0))) {
                        waitedSec += 0.25;
                        return 0.25;
                    }
                    const chosenFallback =
                        gm.pendingStrategyCommanderOverride !== ""
                            ? gm.pendingStrategyCommanderOverride
                            : selName !== ""
                              ? selName
                              : gm.selectedCommanderHero !== ""
                                ? gm.selectedCommanderHero
                                : SmallGrid.getDefaultCommanderHeroNpc();
                    gm.pendingStrategyCommanderOverride = "";
                    spawnFallbackCommanderAfterEconReady(gm, chosenFallback);
                    return undefined;
                },
                2.5,
            );
        }

        AddFOWViewer(DotaTeam.GOODGUYS, gm.arena.GetHomeOrigin(), 2800, 99999.0, false);
    }
}

export function EnsurePlayerHeroEconReady(
    gm: GameModeHost,
    heroNpc: string,
    _pid: PlayerID,
    onReady: () => void,
    targetCommanderUid?: string,
): void {
    if (heroNpc === "") {
        onReady();
        return;
    }
    let fired = false;
    const doneOnce = (): void => {
        if (fired) return;
        fired = true;
        onReady();
    };
    const onQueueCompleted = (): void => {
        if (!fired) {
            doneOnce();
            return;
        }
        if (gm.IsCommanderReady() && gm.commanderHero!.GetUnitName() === heroNpc) {
            Dresser.reassertDressedHeroVisuals(gm.commanderHero);
        }
    };
    SmallGrid.prewarmCommanderSelection(
        gm.precacheQueue,
        heroNpc,
        GC.PLAYER_ID,
        onQueueCompleted,
        targetCommanderUid ?? gm.selectedCommanderUid,
    );
    if (!fired) {
        const mode = GameRules.GetGameModeEntity();
        if (mode !== undefined && !mode.IsNull()) {
            gm.econWatchdogSeq += 1;
            mode.SetContextThink(
                `OtPlayerEconWatchdog_${gm.econWatchdogSeq}`,
                () => {
                    doneOnce();
                    return undefined;
                },
                4.0,
            );
        }
    }
}

function isPlaceholderHeroModel(mdl: string): boolean {
    if (mdl === "") return false;
    const lower = string.lower(mdl);
    return (
        string.find(lower, "error.vmdl", 1, true)[0] !== undefined ||
        string.find(lower, "invisiblebox.vmdl", 1, true)[0] !== undefined ||
        string.find(lower, "dummy_large.vmdl", 1, true)[0] !== undefined
    );
}

function applyHeroFallbackRigModel(unit: CDOTA_BaseNPC, rig: string): void {
    if (rig === "") return;
    const prev = unit.GetModelName() ?? "";
    const eng = unit as CDOTA_BaseNPC & {
        ManageModelChanges?: () => void;
        ForcePlayActivityOnce?: (activity: GameActivity_t) => void;
    };
    unit.SetOriginalModel(rig);
    if (prev !== rig) {
        eng.ManageModelChanges?.();
    }
    if ((unit.GetModelName() ?? "") !== rig) {
        unit.SetModel(rig);
    }
    if (unit.IsAlive() && !unit.IsChanneling() && !unit.IsAttacking() && !unit.IsMoving()) {
        eng.ForcePlayActivityOnce?.(GameActivity.DOTA_IDLE);
    }
}

export function SanitizeHeroWearablesOnce(
    hero: CDOTA_BaseNPC_Hero | undefined,
    allowEmptyRootFallback = false,
): void {
    if (hero === undefined || hero.IsNull()) return;
    if (hasNoDrawLease(hero, "skin_wait") || hasNoDrawLease(hero, "post_spawn_hero")) {
        Dresser.purgeForeignWearables(hero);
        return;
    }
    const suppressNative = hasEntFlag(hero, UnitFlag.SUPPRESS_NATIVE_WEARABLES);
    const rootMdl = hero.GetModelName() ?? "";
    if (isPlaceholderHeroModel(rootMdl) || (allowEmptyRootFallback && rootMdl === "")) {
        if (suppressNative || hasEntFlag(hero, UnitFlag.CUSTOM_RIG)) {
            Dresser.reassertDressedHeroVisuals(hero);
            const reassertedMdl = hero.GetModelName() ?? "";
            if (reassertedMdl !== "" && !isPlaceholderHeroModel(reassertedMdl)) {
                return;
            }
        }
        const fallbackRig = Dresser.resolveHeroFallbackRig(hero.GetUnitName());
        if (fallbackRig !== "") {
            applyHeroFallbackRigModel(hero, fallbackRig);
        }
        if (suppressNative) {
            Dresser.reassertDressedHeroVisuals(hero);
            return;
        }
    }
    if (suppressNative) {
        Dresser.purgeForeignWearables(hero);
        return;
    }
    let child = hero.FirstMoveChild() as CBaseEntity | undefined;
    let guard = 0;
    while (child !== undefined && !child.IsNull() && guard < 64) {
        guard += 1;
        const next = child.NextMovePeer() as CBaseEntity | undefined;
        if (isProtectedUnitWearableChild(child)) {
            child = next;
            continue;
        }
        const cls = string.lower(child.GetClassname() ?? "");
        if (cls.indexOf("wearable") >= 0 || cls === "prop_dynamic") {
            const cMdl = string.lower(child.GetModelName() ?? "");
            if (cMdl.indexOf("error.vmdl") >= 0) {
                child.AddEffects(32);
                setEntFlag(child, UnitFlag.HIDDEN_ERROR_WEARABLE, true);
            } else if (hasEntFlag(child, UnitFlag.HIDDEN_ERROR_WEARABLE) && cMdl !== "") {
                child.RemoveEffects(32);
                setEntFlag(child, UnitFlag.HIDDEN_ERROR_WEARABLE, false);
            }
        }
        child = next;
    }
}

export function ScheduleHeroWearableSanitizer(_gm: GameModeHost, hero: CDOTA_BaseNPC_Hero | undefined): void {
    if (hero === undefined || hero.IsNull()) return;
    SanitizeHeroWearablesOnce(hero, false);
    hero.SetContextThink(
        "OtWearableSanitize_250ms",
        () => {
            if (!hero.IsNull()) SanitizeHeroWearablesOnce(hero, true);
            return undefined;
        },
        0.25,
    );
    hero.SetContextThink(
        "OtWearableSanitize_1000ms",
        () => {
            if (!hero.IsNull()) SanitizeHeroWearablesOnce(hero, true);
            return undefined;
        },
        1.0,
    );
}

export function BindCommanderHero(gm: GameModeHost, hero: CDOTA_BaseNPC_Hero): void {
    if (gm.inBindCommanderHero || gm.IsCommanderReady()) return;
    gm.inBindCommanderHero = true;
    gm.commanderHero = hero;
    hero.SetCanSellItems(true);
    hero.SetControllableByPlayer(GC.PLAYER_ID, true);

    const heroKv = GetUnitKeyValuesByName(hero.GetUnitName()) as Record<string, unknown> | undefined;
    const kvHb = heroKv !== undefined ? (tonumber(tostring(heroKv.HealthBarOffset ?? "0")) ?? 0) : 0;
    if (kvHb >= 120) {
        hero.SetHealthBarOffsetOverride(kvHb + 26);
    }

    gm.SetUnifiedGold(gm.gold);

    const hNpc = hero.GetUnitName();
    const prevHero = gm.selectedCommanderHero;
    gm.selectedCommanderHero = hNpc;
    if (gm.selectedCommanderUid === "" || Catalog.COMMANDER_BY_UID[gm.selectedCommanderUid]?.heroNpc !== hNpc) {
        gm.selectedCommanderUid = Catalog.COMMANDER_BY_HERO[hNpc]?.uid ?? "";
    }
    gm.commanderLocked = true;
    gm.selectedRpgAlloc = RpgStats.adaptRpgAllocForHeroSwitch(gm.selectedRpgAlloc, prevHero, hNpc);

    gm.omg.BindCommanderHero(hero, gm.precacheQueue, gm.selectedCommanderUid);
    if (gm.omg.GetLastBazaarUndoMeta() === undefined) {
        gm.skillBazaar.ClearBazaarUndoMeta();
    }
    const initLv = hero.GetLevel() < 2 ? 2 : hero.GetLevel();
    gm.omg.SyncCommanderProgression(hero, initLv);
    gm.EnsureCommanderBaselineXp();
    RpgStats.applyCommanderRpgBaseStats(hero, gm.selectedRpgAlloc);

    GC.GD.ShopCourt.SyncCommanderBazaar(gm, true);
    gm.abilityLoot.OnCommanderBound();

    const cIdx = uEntIdx(hero);
    if (cIdx >= 0) {
        setUnitFlag(cIdx, UnitFlag.IS_COMMANDER | UnitFlag.PERSISTENT | UnitFlag.SUPPRESS_NATIVE_WEARABLES);
        clearUnitFlag(cIdx, UnitFlag.DEFEATED);
    }
    OmgArbiter.syncCommanderHero(hero);
    gm.aegis.bind(hero);
    gm.inventory.SyncConsumedModifiers(hero);

    const skinCarrier = SmallGrid.resolveCommanderSkinCarrierNpc(hNpc, gm.selectedCommanderUid);
    let dressedOnce = false;
    let skinReady = skinCarrier === "" || gm.precacheQueue.IsHeroReady(skinCarrier);
    let skinWaitHeld = false;
    const applyOrReassertCommanderVisuals = (): void => {
        if (hero.IsNull() || gm.commanderHero !== hero) return;
        if (!skinReady) {
            Dresser.purgeForeignWearables(hero);
            return;
        }
        if (!dressedOnce) {
            const wasSkinWaitHeld = hasNoDrawLease(hero, "skin_wait") || skinWaitHeld;
            dressedOnce = true;
            applyMainCommanderCosmeticSet(hero);
            OmgArbiter.destroyPhantomPool();
            if (wasSkinWaitHeld) {
                skinWaitHeld = false;
                releaseNoDraw(hero, "skin_wait");
            }
            Dresser.reassertDressedHeroVisuals(hero);
            if (hNpc === "npc_dota_hero_monkey_king") {
                FurArmyGuard.sweepAndHideAllFurArmySoldiers(gm);
            }
            ScheduleHeroWearableSanitizer(gm, hero);
        } else {
            Dresser.reassertDressedHeroVisuals(hero);
        }
    };
    if (!skinReady) {
        skinWaitHeld = true;
        acquireNoDraw(hero, "skin_wait");
        hero.SetOriginalModel("models/development/invisiblebox.vmdl");
        hero.SetModel("models/development/invisiblebox.vmdl");
        Dresser.purgeForeignWearables(hero);
        gm.precacheQueue.EnqueuePriority(skinCarrier);
        gm.precacheQueue.EnsureUnitsReady([skinCarrier], () => {
            skinReady = true;
            applyOrReassertCommanderVisuals();
        });
    }
    EnsurePlayerHeroEconReady(gm, hNpc, GC.PLAYER_ID, () => {
        applyOrReassertCommanderVisuals();
    });
    if (skinReady && !dressedOnce) {
        applyOrReassertCommanderVisuals();
    }

    const startPos = gm.arena.GetCommanderFrontlinePos();
    hero.InterruptMotionControllers(true);
    hero.SetAbsOrigin(startPos);
    hero.SetForwardVector(Vector(0, 1, 0));

    GC.GD.CombatFlow.RefreshCommanderModifiers(gm);
    if (gm.phase !== "COMBAT") {
        if (skinWaitHeld) acquireNoDraw(hero, "skin_wait");
        gm.SyncUnitFullVitalityOnce(hero);
        gm.ScheduleVitalitySettlePass();
    }
    if (PlayerResource.IsValidPlayerID(GC.PLAYER_ID)) {
        PlayerResource.SetCameraTarget(GC.PLAYER_ID, undefined);
    }
    gm.MarkNetDirty(GC.NET_ALL);
    GC.GD.NetDoors.FlushNetTables(gm);
    gm.inBindCommanderHero = false;
}

export function OnPlayerReconnected(gm: GameModeHost, _ev: PlayerReconnectedEvent): void {
    GameRules.GetGameModeEntity().SetContextThink(
        "OtPlayerReconnectSync",
        () => {
            gm.SyncCameraLockForPhase();
            gm.SyncEngineGoldDisplay();
            gm.MarkNetDirty(GC.NET_ALL | GC.NET_STATS);
            GC.GD.NetDoors.FlushNetTables(gm);
            return undefined;
        },
        0.2,
    );
}

export function RecordCommanderCombatCast(
    gm: GameModeHost,
    abName: string,
    casterEnt?: CDOTA_BaseNPC,
): void {
    if (abName === "" || abName.indexOf("item_") === 0 || !gm.IsCommanderReady()) return;
    if (gm.bossRelics.OnCommanderAbilityCast(abName, casterEnt ?? gm.commanderHero)) {
        gm.MarkNetDirty(GC.NET_OMG_UPGRADES | GC.NET_BODY_FORGE);
    }
}

export function OnDotaPlayerUsedAbility(gm: GameModeHost, ev: DotaPlayerUsedAbilityEvent): void {
    if (!gm.IsCommanderReady()) return;
    const casterIdx = ev.caster_entindex;
    const cmdIdx = gm.commanderHero!.entindex() as number;
    if (casterIdx !== undefined && casterIdx !== cmdIdx) return;
    RecordCommanderCombatCast(gm, ev.abilityname ?? "", gm.commanderHero);
}

export function OnDotaPlayerLearnedAbility(gm: GameModeHost, ev: DotaPlayerLearnedAbilityEvent): void {
    if (ev.PlayerID !== undefined && ev.PlayerID !== GC.PLAYER_ID) return;
    if (!gm.IsCommanderReady()) return;
    if (gm.batchBuildSyncDepth > 0) {
        gm.batchBuildSyncPending = true;
        return;
    }
    const cmd = gm.commanderHero!;
    const abName = ev.abilityname ?? "";
    const clampedAuto = abName !== "" && gm.omg.GuardLearnedAutoOrInnateAbility(cmd, abName);
    if (!clampedAuto && abName === "tiny_grow") {
        Dresser.reassertDressedHeroVisuals(cmd);
        OmgArbiter.destroyPhantomPool();
    }
    gm.omg.SyncCommanderProgression(cmd);
    if (!gm.inForgeXpGrant && !gm.inBindCommanderHero) {
        GC.GD.CombatFlow.RefreshCommanderModifiers(gm);
    }
    gm.MarkNetDirty((clampedAuto ? GC.NET_STATE : 0) | GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_BODY_FORGE);
}

export function OnDotaPlayerGainedLevel(gm: GameModeHost, ev: DotaPlayerGainedLevelEvent): void {
    if (!gm.IsCommanderReady()) return;
    const cmd = gm.commanderHero!;
    const evEnt = (ev.hero_entindex ?? -1) as number;
    if (evEnt > 0 && evEnt !== (cmd.entindex() as number)) return;
    if (gm.batchBuildSyncDepth > 0) {
        gm.batchBuildSyncPending = true;
        return;
    }
    RpgStats.syncCommanderRpgLevelAttributes(cmd, gm.selectedRpgAlloc, cmd.GetLevel());
    if (!gm.inForgeXpGrant && !gm.inBindCommanderHero) {
        gm.omg.SyncCommanderProgression(cmd);
        GC.GD.CombatFlow.RefreshCommanderModifiers(gm);
    }
    gm.MarkNetDirty(GC.NET_STATE | GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_BODY_FORGE);
}

export function OnPickCommanderEvent(
    gm: GameModeHost,
    rawHeroNpc: string,
    action: string,
    rawCommanderUid?: string,
    rawRpgAlloc?: OtRpgAllocWire,
): void {
    const st = GameRules.State_Get();
    if (st >= GameState.PRE_GAME) return;
    if (typeof rawHeroNpc !== "string" || (rawCommanderUid !== undefined && typeof rawCommanderUid !== "string")) return;
    if (action !== "preview" && action !== "set_rpg_alloc" && action !== "lock" && action !== "repick" && action !== "") {
        return;
    }
    const upperArg = string.upper((rawCommanderUid ?? rawHeroNpc ?? "").trim());
    const explicitMeta = Catalog.COMMANDER_BY_UID[upperArg];
    const heroNpc = explicitMeta !== undefined ? explicitMeta.heroNpc : SmallGrid.normalizeCommanderHeroNpc(rawHeroNpc ?? "");
    const resolvedUid = explicitMeta?.uid ?? (heroNpc !== "" ? (Catalog.COMMANDER_BY_HERO[heroNpc]?.uid ?? "") : "");

    if (action === "set_rpg_alloc") {
        if (gm.IsCommanderReady()) return;
        const hasSelected =
            gm.selectedCommanderHero !== "" &&
            SmallGrid.isRegisteredCommander(gm.selectedCommanderHero, gm.selectedCommanderUid);
        const effHero = gm.commanderLocked
            ? hasSelected
                ? gm.selectedCommanderHero
                : SmallGrid.getDefaultCommanderHeroNpc()
            : heroNpc !== "" && SmallGrid.isRegisteredCommander(heroNpc, resolvedUid)
              ? heroNpc
              : hasSelected
                ? gm.selectedCommanderHero
                : SmallGrid.getDefaultCommanderHeroNpc();
        gm.selectedRpgAlloc = RpgStats.sanitizeRpgAlloc(rawRpgAlloc, effHero);
        gm.MarkNetDirty(GC.NET_STATE);
        GC.GD.NetDoors.FlushNetTables(gm);
        return;
    }

    if (action === "preview") {
        if (heroNpc !== "" && SmallGrid.isRegisteredCommander(heroNpc, resolvedUid)) {
            if (!gm.commanderLocked) {
                const prevHero = gm.selectedCommanderHero;
                gm.selectedCommanderHero = heroNpc;
                gm.selectedCommanderUid = resolvedUid;
                gm.selectedRpgAlloc =
                    rawRpgAlloc !== undefined
                        ? RpgStats.sanitizeRpgAlloc(rawRpgAlloc, heroNpc)
                        : RpgStats.adaptRpgAllocForHeroSwitch(gm.selectedRpgAlloc, prevHero, heroNpc);
            }
            SmallGrid.prewarmCommanderSelection(gm.precacheQueue, heroNpc, GC.PLAYER_ID, undefined, resolvedUid);
            gm.MarkNetDirty(GC.NET_STATE);
            GC.GD.NetDoors.FlushNetTables(gm);
        }
        return;
    }

    if (action === "repick" && heroNpc === "") {
        gm.commanderLocked = false;
        gm.MarkNetDirty(GC.NET_STATE);
        GC.GD.NetDoors.FlushNetTables(gm);
        return;
    }

    if (heroNpc === "" || !SmallGrid.isRegisteredCommander(heroNpc, resolvedUid)) return;
    const prevHero = gm.selectedCommanderHero;
    gm.selectedCommanderHero = heroNpc;
    gm.selectedCommanderUid = resolvedUid;
    gm.selectedRpgAlloc =
        rawRpgAlloc !== undefined
            ? RpgStats.sanitizeRpgAlloc(rawRpgAlloc, heroNpc)
            : RpgStats.adaptRpgAllocForHeroSwitch(gm.selectedRpgAlloc, prevHero, heroNpc);
    gm.commanderLocked = true;
    SmallGrid.prewarmCommanderSelection(gm.precacheQueue, heroNpc, GC.PLAYER_ID, undefined, resolvedUid);

    if (st <= GameState.HERO_SELECTION && !gm.heroSelectionNativeLocked) {
        const plr = PlayerResource.GetPlayer(GC.PLAYER_ID);
        if (plr !== undefined && !plr.IsNull()) {
            gm.heroSelectionNativeLocked = true;
            plr.SetSelectedHero(heroNpc);
        }
    }
    gm.pendingStrategyCommanderOverride =
        (PlayerResource.GetSelectedHeroName(GC.PLAYER_ID) ?? "") !== heroNpc
            ? resolvedUid !== ""
                ? resolvedUid
                : heroNpc
            : "";

    gm.MarkNetDirty(GC.NET_STATE | GC.NET_OMG);
    GC.GD.NetDoors.FlushNetTables(gm);
}

export function clearOldCommanderHeroSnap(_oldHero: CDOTA_BaseNPC_Hero | undefined): void {
    serverSnapRef.__otServerOmgUpgradesSnap = undefined;
}

export function SelectCommanderHero(gm: GameModeHost, rawHeroArg: string, onReady?: () => void): void {
    if (rawHeroArg === "" || gm.inBindCommanderHero) return;
    const upperRaw = string.upper(rawHeroArg.trim());
    const uidMeta = Catalog.COMMANDER_BY_UID[upperRaw];
    const heroNpc =
        uidMeta !== undefined
            ? uidMeta.heroNpc
            : rawHeroArg.indexOf("npc_dota_hero_") === 0
              ? rawHeroArg
              : `npc_dota_hero_${rawHeroArg}`;
    const resolvedTargetUid =
        uidMeta !== undefined
            ? uidMeta.uid
            : gm.selectedCommanderHero !== heroNpc
              ? (Catalog.COMMANDER_BY_HERO[heroNpc]?.uid ?? "")
              : gm.selectedCommanderUid;
    gm.selectedCommanderUid = resolvedTargetUid;
    if (GameRules.State_Get() < GameState.PRE_GAME) {
        if (gm.IsCommanderReady() && gm.commanderHero!.GetUnitName() === heroNpc && onReady !== undefined) {
            onReady();
        }
        return;
    }
    gm.selectCommanderSeq += 1;
    const reqSeq = gm.selectCommanderSeq;
    gm.inSelectCommanderHero = true;

    EnsurePlayerHeroEconReady(
        gm,
        heroNpc,
        GC.PLAYER_ID,
        () => {
            if (reqSeq !== gm.selectCommanderSeq) return;
            if (gm.inBindCommanderHero || GameRules.State_Get() < GameState.PRE_GAME) {
                gm.inSelectCommanderHero = false;
                return;
            }
            if (gm.phase === "COMBAT") {
                GC.GD.CombatFlow.AbortActiveCombatSession(gm);
                GC.GD.CombatFlow.RestoreCommanderToPrep(gm);
            }
            let nextHero: CDOTA_BaseNPC_Hero | undefined;
            if (gm.IsCommanderReady()) {
                const oldHero = gm.commanderHero!;
                const prevCmdLevel = math.max(2, oldHero.GetLevel());
                FurArmyGuard.onOwnerEntityWillBeRemoved(oldHero);
                const savedItems = gm.inventory.DetachCommanderItemsForSwap(oldHero);
                gm.bossRelics.ReleaseCommanderRelics(oldHero);
                gm.omg.ResetForNewRun(oldHero, true);
                clearOverhaulPersistentStacksSafe();
                PurgeCommanderPersistentCompanions(gm, oldHero);
                cleanupCommanderCosmetics(oldHero);
                OmgArbiter.destroyPhantomPool();
                oldHero.SetAbsOrigin(gm.arena.GetCommanderFrontlinePos());
                gm.commanderHero = undefined;

                const fresh = PlayerResource.ReplaceHeroWith(GC.PLAYER_ID, heroNpc, projectGold(gm.gold), 0);
                if (fresh !== undefined && !fresh.IsNull()) {
                    if (!oldHero.IsNull() && oldHero !== fresh) {
                        clearOldCommanderHeroSnap(oldHero);
                        safeRemoveEntity(oldHero);
                    }
                    for (let g = 0; fresh.GetLevel() < prevCmdLevel && g < 30; g++) {
                        fresh.HeroLevelUp(false);
                    }
                    FurArmyGuard.sweepAndHideAllFurArmySoldiers(gm);
                    nextHero = fresh;
                } else if (!oldHero.IsNull()) {
                    nextHero = oldHero;
                }
                if (reqSeq === gm.selectCommanderSeq) gm.inSelectCommanderHero = false;
                if (nextHero !== undefined && !nextHero.IsNull()) {
                    BindCommanderHero(gm, nextHero);
                    gm.inventory.ReattachCommanderItemsAfterSwap(nextHero, savedItems);
                    GC.GD.CombatFlow.RefreshCommanderModifiers(gm);
                    gm.MarkNetDirty(GC.NET_ALL);
                    GC.GD.NetDoors.FlushNetTables(gm);
                }
            } else {
                const selEnt = PlayerResource.GetSelectedHeroEntity(GC.PLAYER_ID);
                if (selEnt !== undefined && !selEnt.IsNull()) {
                    if (selEnt.GetUnitName() === heroNpc) {
                        nextHero = selEnt;
                    } else {
                        FurArmyGuard.onOwnerEntityWillBeRemoved(selEnt);
                        clearOverhaulPersistentStacksSafe();
                        const fresh = PlayerResource.ReplaceHeroWith(GC.PLAYER_ID, heroNpc, projectGold(gm.gold), 0);
                        if (fresh !== undefined && !fresh.IsNull()) {
                            if (!selEnt.IsNull() && selEnt !== fresh) {
                                clearOldCommanderHeroSnap(selEnt);
                                safeRemoveEntity(selEnt);
                            }
                            FurArmyGuard.sweepAndHideAllFurArmySoldiers(gm);
                            nextHero = fresh;
                        } else if (!selEnt.IsNull()) {
                            nextHero = selEnt;
                        }
                    }
                } else {
                    const plr = PlayerResource.GetPlayer(GC.PLAYER_ID);
                    if (plr !== undefined && !plr.IsNull()) {
                        const created = CreateHeroForPlayer(heroNpc, plr);
                        if (created !== undefined && !created.IsNull()) {
                            plr.SetAssignedHeroEntity(created);
                            nextHero = created;
                        }
                    }
                }
                if (reqSeq === gm.selectCommanderSeq) gm.inSelectCommanderHero = false;
                if (nextHero !== undefined && !nextHero.IsNull()) {
                    BindCommanderHero(gm, nextHero);
                    gm.MarkNetDirty(GC.NET_STATE);
                    GC.GD.NetDoors.FlushNetTables(gm);
                }
            }
            if (gm.IsCommanderReady() && onReady !== undefined) onReady();
        },
        resolvedTargetUid,
    );
}

export function IsPrimaryPlayerHeroCandidate(u: CDOTA_BaseNPC): boolean {
    if (!u.IsRealHero() || hasEntFlag2(u, UnitFlag2.SPIRIT_BEAR)) return false;
    if (hasEntFlag(u, UnitFlag.COSMETIC_PROP)) return false;
    if (u.IsIllusion() || u.IsClone() || (u as CDOTA_BaseNPC_Hero).IsTempestDouble() || isDazzleNothlSoulClone(u)) return false;
    if (FurArmyGuard.isFurArmySoldierUnit(u)) return false;
    return true;
}

function isHelperSpiritOrNonTargetConstructName(uName: string): boolean {
    return (
        uName.indexOf("ancestral_spirit") >= 0 ||
        uName.indexOf("wisp_spirit") >= 0 ||
        uName.indexOf("beastmaster_axe") >= 0 ||
        uName.indexOf("zuus_cloud") >= 0 ||
        uName.indexOf("zeus_cloud") >= 0 ||
        uName.indexOf("lich_ice_spire") >= 0 ||
        uName.indexOf("ignis_fatuus") >= 0
    );
}

function isCombatRelevantWardUnit(npc: CDOTA_BaseNPC, uName: string): boolean {
    if (isHelperSpiritOrNonTargetConstructName(uName) || npc.IsUnselectable()) return false;
    if (npc.GetAttackCapability() !== UnitAttackCapability.NO_ATTACK) return true;
    return (
        uName === "npc_dota_phoenix_sun" ||
        uName.indexOf("phoenix_sun") >= 0 ||
        uName.indexOf("brood_egg_clutch") >= 0 ||
        uName.indexOf("healing_totem") >= 0 ||
        uName.indexOf("tombstone") >= 0 ||
        uName.indexOf("healing_ward") >= 0 ||
        uName.indexOf("nether_ward") >= 0 ||
        uName.indexOf("wraith_pact") >= 0 ||
        uName.indexOf("rattletrap_cog") >= 0 ||
        uName.indexOf("plague_ward") >= 0 ||
        uName.indexOf("weaver_swarm") >= 0 ||
        uName.indexOf("homing_missile") >= 0
    );
}

function syncAndRegisterHeroCompanion(gm: GameModeHost, npc: CDOTA_BaseNPC): boolean {
    if (npc.IsNull()) return true;
    if (npc !== gm.commanderHero && isEngineManagedHelperUnit(npc, true)) return true;

    if (
        npc !== gm.commanderHero &&
        npc.GetTeamNumber() === DotaTeam.GOODGUYS &&
        npc.GetPlayerOwnerID() === GC.PLAYER_ID &&
        (npc.IsTempestDouble?.() === true || npc.IsClone?.() === true || isDazzleNothlSoulClone(npc))
    ) {
        const cloneIdx = uEntIdx(npc);
        if (cloneIdx >= 0) setUnitFlag(cloneIdx, UnitFlag.COMMANDER_OWNED);
        gm.omg.SyncCloneOrTempestDouble(npc as CDOTA_BaseNPC_Hero);
        Dresser.reassertDressedHeroVisuals(npc);
        (globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void }).__otSyncPakItemHooks?.(npc);
    }

    if (gm.phase !== "COMBAT" || gm.spawningManagedExtraDepth > 0) return true;
    const team = npc.GetTeamNumber();
    if (team !== DotaTeam.GOODGUYS && team !== DotaTeam.BADGUYS) return true;
    if (npc === gm.commanderHero || hasEntFlag(npc, UnitFlag.PERSISTENT | UnitFlag.OMG_PROXY | UnitFlag.COSMETIC_PROP)) {
        return true;
    }

    if (team === DotaTeam.GOODGUYS) {
        const eIdx = uEntIdx(npc);
        const isNothlSoul = isDazzleNothlSoulClone(npc);
        const isClone = npc.IsClone();
        const isTempest = npc.IsTempestDouble();
        const isHeroCompanion =
            isClone || isTempest || isNothlSoul || npc.GetUnitName().indexOf("npc_dota_lone_druid_bear") === 0;
        if (isHeroCompanion) {
            if (eIdx >= 0) setUnitFlag(eIdx, UnitFlag.COMMANDER_OWNED);
            if (isClone || isTempest || isNothlSoul) {
                const now = GameRules.GetGameTime();
                const alreadyRegisteredThisSpawn =
                    eIdx >= 0 &&
                    UnitStateSoA.companionMountSeq[eIdx] === gm.combatMountSeq &&
                    math.abs(now - UnitStateSoA.companionSpawnTime[eIdx]) < 0.05 &&
                    gm.spawnedCombatExtras.indexOf(npc) >= 0;
                if (!alreadyRegisteredThisSpawn) {
                    if (eIdx >= 0) {
                        UnitStateSoA.companionMountSeq[eIdx] = gm.combatMountSeq;
                        UnitStateSoA.companionSpawnTime[eIdx] = now;
                        clearUnitFlag(eIdx, UnitFlag.PERSISTENT);
                    }
                    gm.pushCombatExtraUnique(npc);
                    if (!isNothlSoul) gm.SyncUnitFullVitalityOnce(npc);
                    gm.damageHub.RegisterUnit({
                        unit: npc,
                        team: DotaTeam.GOODGUYS,
                        statKey: "commander",
                        isHero: npc.IsHero(),
                        clampOneHp: false,
                        grantAttackMana: true,
                    });
                    if (isNothlSoul) syncHeroOverhaulsSafe(npc);
                }
            }
            return true;
        }
    }
    if (npc.IsRealHero()) {
        if (
            !npc.IsIllusion() &&
            !npc.IsClone() &&
            (npc as CDOTA_BaseNPC_Hero).IsTempestDouble() !== true &&
            !isDazzleNothlSoulClone(npc)
        ) {
            return true;
        }
    }
    return false;
}

function stampMidCombatSummonOwnerAndSpells(
    gm: GameModeHost,
    npc: CDOTA_BaseNPC,
    eIdx: number,
    team: DotaTeam,
    isWard: boolean,
): void {
    if (eIdx <= 0) return;
    let ownerIdx = 0;
    const rawOwner = (npc.GetOwnerEntity() ?? npc.GetOwner()) as CBaseEntity | undefined;
    if (
        rawOwner !== undefined &&
        !rawOwner.IsNull() &&
        rawOwner !== npc &&
        typeof (rawOwner as CDOTA_BaseNPC).IsBaseNPC === "function" &&
        (rawOwner as CDOTA_BaseNPC).IsBaseNPC()
    ) {
        const oIdx = uEntIdx(rawOwner);
        if (oIdx > 0 && oIdx !== eIdx) ownerIdx = oIdx;
    }
    if (ownerIdx <= 0 && team === DotaTeam.GOODGUYS && gm.IsCommanderReady()) {
        const cmdIdx = uEntIdx(gm.commanderHero);
        if (cmdIdx > 0 && cmdIdx !== eIdx) ownerIdx = cmdIdx;
    }
    UnitStateSoA.summonOwnerEntIdx[eIdx] = ownerIdx;

    if (!isWard && !hasUnitFlag(eIdx, UnitFlag.HAS_ACTIVE_SPELLS)) {
        const abLimit = math.min(16, npc.GetAbilityCount());
        for (let a = 0; a < abLimit; a++) {
            const ab = npc.GetAbilityByIndex(a);
            if (ab === undefined || ab.IsNull() || ab.IsPassive() || ab.IsHidden() || ab.GetLevel() <= 0) continue;
            const abName = ab.GetAbilityName();
            if (abName !== "" && string.sub(abName, 1, 15) !== "ot_u_intrinsic_") {
                setUnitFlag(eIdx, UnitFlag.HAS_ACTIVE_SPELLS);
                break;
            }
        }
    }
}

function registerMidCombatSpawnedUnit(gm: GameModeHost, npc: CDOTA_BaseNPC): void {
    const team = npc.GetTeamNumber();
    if (team !== DotaTeam.GOODGUYS && team !== DotaTeam.BADGUYS) return;
    const clsName = npc.GetClassname();
    const uName = npc.GetUnitName();
    const maybePhantom = npc as CDOTA_BaseNPC & { IsPhantom?: () => boolean };
    if (
        npc.IsBuilding() ||
        npc.IsTower() ||
        npc.IsCourier() ||
        clsName === "npc_dota_thinker" ||
        clsName === "npc_dota_BaseNPC" ||
        clsName === "npc_dota_base" ||
        clsName.indexOf("wearable") >= 0 ||
        clsName.indexOf("prop_") === 0 ||
        uName === "npc_ot_omg_vfx_carrier" ||
        uName.indexOf("dummy") >= 0 ||
        isHelperSpiritOrNonTargetConstructName(uName) ||
        isEngineManagedHelperUnit(npc, true) ||
        hasEntFlag(npc, UnitFlag.OMG_PROXY | UnitFlag.COSMETIC_PROP | UnitFlag.PERSISTENT) ||
        (typeof maybePhantom.IsPhantom === "function" && maybePhantom.IsPhantom())
    ) {
        return;
    }
    const isCriticalObjective =
        uName === "ot_prop_blood_chalice" ||
        uName.indexOf("brood_egg_clutch") >= 0 ||
        uName.indexOf("healing_totem") >= 0;
    const isWard = npc.IsOther();
    if (isWard) {
        if (!isCriticalObjective && !isCombatRelevantWardUnit(npc, uName)) return;
    } else if (
        !isCriticalObjective &&
        ((npc.GetAttackCapability() === UnitAttackCapability.NO_ATTACK && !npc.HasMovementCapability()) ||
            (!npc.IsHero() &&
                (npc.IsUnselectable() ||
                    (npc.IsInvulnerable() && npc.GetAttackCapability() === UnitAttackCapability.NO_ATTACK))))
    ) {
        return;
    }

    const eIdx = uEntIdx(npc);
    const now = GameRules.GetGameTime();

    if (team === DotaTeam.BADGUYS) {
        if (gm.spawnedEnemies.indexOf(npc) >= 0 || npc.IsNull() || !npc.IsAlive()) return;
        if (eIdx >= 0) {
            UnitStateSoA.companionMountSeq[eIdx] = gm.combatMountSeq;
            UnitStateSoA.companionSpawnTime[eIdx] = now;
            clearUnitFlag(eIdx, UnitFlag.PERSISTENT);
            stampMidCombatSummonOwnerAndSpells(gm, npc, eIdx, team, isWard);
        }
        if (!isWard) {
            npc.SetIdleAcquire(true);
            npc.SetAcquisitionRange(9999);
        }
        gm.pushSpawnedEnemyUnique(npc);
        gm.damageHub.RegisterUnit({
            unit: npc,
            team: DotaTeam.BADGUYS,
            statKey: "",
            grantAttackMana: !isWard,
        });
        return;
    }

    if (
        eIdx >= 0 &&
        UnitStateSoA.companionMountSeq[eIdx] === gm.combatMountSeq &&
        math.abs(now - UnitStateSoA.companionSpawnTime[eIdx]) < 0.05 &&
        gm.spawnedCombatExtras.indexOf(npc) >= 0
    ) {
        return;
    }
    if (eIdx >= 0) {
        UnitStateSoA.companionMountSeq[eIdx] = gm.combatMountSeq;
        UnitStateSoA.companionSpawnTime[eIdx] = now;
        setUnitFlag(eIdx, UnitFlag.COMMANDER_OWNED);
        clearUnitFlag(eIdx, UnitFlag.PERSISTENT);
        stampMidCombatSummonOwnerAndSpells(gm, npc, eIdx, team, isWard);
    }
    gm.pushCombatExtraUnique(npc);
    if (!isWard) gm.SyncUnitFullVitalityOnce(npc);
    gm.damageHub.RegisterUnit({
        unit: npc,
        team: DotaTeam.GOODGUYS,
        statKey: "commander",
        grantAttackMana: !isWard,
    });
}

function ensureSpawnedWardNoUnitCollision(npc: CDOTA_BaseNPC, uName: string): void {
    const isWardLike =
        npc.IsOther() ||
        uName.indexOf("healing_ward") >= 0 ||
        uName.indexOf("plague_ward") >= 0 ||
        uName.indexOf("nether_ward") >= 0 ||
        uName.indexOf("tombstone") >= 0 ||
        uName.indexOf("ice_spire") >= 0;
    if (!isWardLike) return;
    const clsName = npc.GetClassname();
    if (
        npc.IsBuilding() ||
        npc.IsTower() ||
        npc.IsCourier() ||
        clsName === "npc_dota_thinker" ||
        clsName === "npc_dota_BaseNPC" ||
        clsName === "npc_dota_base" ||
        clsName.indexOf("wearable") >= 0 ||
        clsName.indexOf("prop_") === 0 ||
        uName.indexOf("rattletrap_cog") >= 0 ||
        uName === "npc_ot_omg_vfx_carrier" ||
        isEngineManagedHelperUnit(npc, true) ||
        hasEntFlag(npc, UnitFlag.OMG_PROXY | UnitFlag.COSMETIC_PROP | UnitFlag.PERSISTENT)
    ) {
        return;
    }
    if (!npc.HasModifier(OtMod.modifier_ot_phase_pulse.name)) {
        npc.AddNewModifier(npc, undefined, OtMod.modifier_ot_phase_pulse.name, {});
    }
}

export function OnNPCSpawned(gm: GameModeHost, ev: NpcSpawnedEvent): void {
    const npc = EntIndexToHScript(ev.entindex) as CDOTA_BaseNPC | undefined;
    if (npc === undefined || npc.IsNull()) return;
    ensureFreshUnitSlot(npc);
    gm.damageHub.InvalidateEntitySlot(ev.entindex as number, npc);

    const earlyName = npc.GetUnitName();
    const summonModel = SUMMON_MODELS[earlyName];
    if (summonModel !== undefined) {
        npc.SetOriginalModel(summonModel);
        npc.SetModel(summonModel);
    }
    if (
        hasEntFlag(npc, UnitFlag.COSMETIC_PROP) ||
        gm.spawningManagedExtraDepth > 0 ||
        hasEntFlag2(npc, UnitFlag2.SPIRIT_BEAR)
    ) {
        return;
    }

    if (
        IsPrimaryPlayerHeroCandidate(npc) &&
        !gm.inSelectCommanderHero &&
        !gm.inBindCommanderHero &&
        !gm.IsCommanderReady()
    ) {
        const hero = npc as CDOTA_BaseNPC_Hero;
        if (hero.GetPlayerOwnerID() >= 0 && hero.GetTeamNumber() === DotaTeam.GOODGUYS) {
            const ov = gm.pendingStrategyCommanderOverride;
            const ovUid = ov !== "" ? Catalog.COMMANDER_BY_UID[string.upper(ov)]?.uid : undefined;
            if (
                ov !== "" &&
                (hero.GetUnitName() !== resolveOverrideHeroNpc(ov) ||
                    (ovUid !== undefined && gm.selectedCommanderUid !== ovUid))
            ) {
                gm.pendingStrategyCommanderOverride = "";
                SelectCommanderHero(gm, ov);
                return;
            }
            BindCommanderHero(gm, hero);
            return;
        }
    }

    if (gm.IsCommanderReady() && npc === gm.commanderHero) {
        Dresser.reassertDressedHeroVisuals(npc);
        gm.omg.EnsureCommanderBlessings();
        gm.aegis.bind(npc as CDOTA_BaseNPC_Hero);
        gm.SyncCameraLockForPhase();
        npc.SetContextThink(
            "OtReassertRespawnedCmd",
            () => {
                if (!npc.IsNull()) Dresser.reassertDressedHeroVisuals(npc);
                return undefined;
            },
            0.03,
        );
        return;
    }

    if (
        npc !== gm.commanderHero &&
        npc.IsHero() &&
        hasEntFlag2(npc, UnitFlag2.ENEMY_CM_HERO) &&
        hasEntFlag(npc, UnitFlag.SUPPRESS_NATIVE_WEARABLES) &&
        !hasEntFlag(npc, UnitFlag.BANISHED)
    ) {
        Dresser.reassertDressedHeroVisuals(npc);
        npc.SetContextThink(
            "OtReassertRespawnedEnemyCm",
            () => {
                if (!npc.IsNull() && !hasEntFlag(npc, UnitFlag.BANISHED)) {
                    Dresser.reassertDressedHeroVisuals(npc);
                }
                return undefined;
            },
            0.03,
        );
    }

    if (hasEntFlag(npc, UnitFlag.OMG_PROXY) || serverSnapRef.__otInOmgProxySpawn === true) return;
    if (FurArmyGuard.inspectSpawnedMonkeyKing(gm, npc)) return;

    ensureSpawnedWardNoUnitCollision(npc, earlyName);

    const syncIllusionOwnerAndPakHooks = (clone: CDOTA_BaseNPC, srcUnit: CDOTA_BaseNPC | undefined): void => {
        const npcIdx = uEntIdx(clone);
        if (npcIdx >= 0 && srcUnit !== undefined && !srcUnit.IsNull()) {
            const srcIdx = uEntIdx(srcUnit);
            if (srcIdx >= 0 && (srcUnit === gm.commanderHero || hasUnitFlag(srcIdx, UnitFlag.IS_COMMANDER | UnitFlag.COMMANDER_OWNED))) {
                setUnitFlag(npcIdx, UnitFlag.COMMANDER_OWNED);
            }
        }
        const isRealItemClone =
            (typeof clone.IsTempestDouble === "function" && clone.IsTempestDouble()) ||
            (typeof clone.IsClone === "function" && clone.IsClone()) ||
            isDazzleNothlSoulClone(clone);
        const isStrongIllu = hasEntFlag2(clone, UnitFlag2.STRONG_ILLUSION);
        if (clone.IsHero() && (isStrongIllu || isRealItemClone || clone.IsIllusion())) {
            const syncPakIfEligible = (): void => {
                if (clone.IsNull()) return;
                const strongNow = hasEntFlag2(clone, UnitFlag2.STRONG_ILLUSION);
                const realCloneNow =
                    (typeof clone.IsTempestDouble === "function" && clone.IsTempestDouble()) ||
                    (typeof clone.IsClone === "function" && clone.IsClone()) ||
                    isDazzleNothlSoulClone(clone);
                const cIdxNow = uEntIdx(clone);
                const isEligibleClone =
                    realCloneNow &&
                    (clone.GetTeamNumber() === DotaTeam.BADGUYS ||
                        (cIdxNow >= 0 && hasUnitFlag(cIdxNow, UnitFlag.COMMANDER_OWNED)) ||
                        srcUnit === gm.commanderHero ||
                        (srcUnit !== undefined && !srcUnit.IsNull() && hasEntFlag(srcUnit, UnitFlag.IS_COMMANDER)));
                if (strongNow || isEligibleClone) {
                    (globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void }).__otSyncPakItemHooks?.(clone);
                }
            };
            syncPakIfEligible();
            clone.SetContextThink(
                "OtSyncIllusionPakHooks",
                () => {
                    syncPakIfEligible();
                    return undefined;
                },
                0.03,
            );
        }
    };

    const isNothlSoul = isDazzleNothlSoulClone(npc);
    const isIllusionOrClone =
        npc !== gm.commanderHero &&
        (npc.IsIllusion() ||
            npc.HasModifier("modifier_illusion") ||
            npc.IsTempestDouble?.() === true ||
            npc.IsClone?.() === true ||
            isNothlSoul);
    if (isIllusionOrClone) {
        const srcUnit = resolveIllusionOrCloneSourceUnit(gm, npc);
        if (!npc.IsIllusion() && hasEntFlag(npc, UnitFlag.SUPPRESS_NATIVE_WEARABLES)) {
            Dresser.reassertDressedHeroVisuals(npc);
        } else {
            const fallbackDonor =
                npc.GetTeamNumber() === DotaTeam.GOODGUYS
                    ? gm.commanderHero
                    : srcUnit !== undefined && srcUnit.IsHero()
                      ? (srcUnit as CDOTA_BaseNPC_Hero)
                      : undefined;
            Dresser.dressSpawnedIllusionOrClone(npc, srcUnit, fallbackDonor);
        }
        syncIllusionOwnerAndPakHooks(npc, srcUnit);
        if (isNothlSoul) {
            releaseNoDraw(npc, "post_spawn_hero");
            syncHeroOverhaulsSafe(npc);
        }
    } else if (npc !== gm.commanderHero && npc.IsHero() && !hasEntFlag2(npc, UnitFlag2.ENEMY_CM_HERO)) {
        if (gm.spawningManagedExtraDepth === 0 && !gm.inSelectCommanderHero && !gm.inBindCommanderHero) {
            const isDazzleHero = earlyName === "npc_dota_hero_dazzle";
            if (!isDazzleHero) {
                acquireNoDraw(npc, "post_spawn_hero");
                npc.SetModel("models/development/invisiblebox.vmdl");
            }
            const finalizePostSpawnHero = (): void => {
                if (npc.IsNull()) return;
                if (
                    npc === gm.commanderHero ||
                    hasEntFlag(npc, UnitFlag.OMG_PROXY) ||
                    hasEntFlag2(npc, UnitFlag2.ENEMY_CM_HERO)
                ) {
                    releaseNoDraw(npc, "post_spawn_hero");
                    return;
                }
                if (FurArmyGuard.isFurArmySoldierUnit(npc)) {
                    FurArmyGuard.syncFurArmySoldierState(gm, npc);
                    releaseNoDraw(npc, "post_spawn_hero");
                    return;
                }
                if (
                    npc.GetTeamNumber() === DotaTeam.BADGUYS &&
                    !npc.IsIllusion() &&
                    !npc.HasModifier("modifier_illusion") &&
                    !isPlaceholderHeroModel(npc.GetModelName() ?? "")
                ) {
                    releaseNoDraw(npc, "post_spawn_hero");
                    return;
                }
                const srcUnit = resolveIllusionOrCloneSourceUnit(gm, npc);
                const fallbackDonor: CDOTA_BaseNPC_Hero | undefined =
                    npc.GetTeamNumber() === DotaTeam.GOODGUYS
                        ? gm.commanderHero
                        : srcUnit !== undefined && srcUnit.IsHero()
                          ? (srcUnit as CDOTA_BaseNPC_Hero)
                          : undefined;
                Dresser.dressSpawnedIllusionOrClone(npc, srcUnit, fallbackDonor);
                syncIllusionOwnerAndPakHooks(npc, srcUnit);
                if (isPlaceholderHeroModel(npc.GetModelName() ?? "")) {
                    const fbRig = Dresser.resolveHeroFallbackRig(npc.GetUnitName());
                    if (fbRig !== "") {
                        applyHeroFallbackRigModel(npc, fbRig);
                        Dresser.purgeForeignWearables(npc);
                    }
                }
                releaseNoDraw(npc, "post_spawn_hero");
                if (isDazzleNothlSoulClone(npc)) syncHeroOverhaulsSafe(npc);
                if (!syncAndRegisterHeroCompanion(gm, npc)) registerMidCombatSpawnedUnit(gm, npc);
            };
            npc.SetContextThink(
                "OtCheckPostSpawnIllusion",
                () => {
                    finalizePostSpawnHero();
                    return undefined;
                },
                0,
            );
            if (isDazzleHero) {
                npc.SetContextThink(
                    "OtCheckDazzleNothlSoul",
                    () => {
                        if (npc.IsNull() || !isDazzleNothlSoulClone(npc)) return undefined;
                        finalizePostSpawnHero();
                        return undefined;
                    },
                    0.03,
                );
            }
        }
    }

    if (hasNoDrawLease(npc, "post_spawn_hero")) return;
    if (syncAndRegisterHeroCompanion(gm, npc)) return;
    registerMidCombatSpawnedUnit(gm, npc);
}

export function TeleportCommanderPersistentCompanions(
    gm: GameModeHost,
    destPos: Vector,
    forwardVec: Vector,
    mode: "PREP" | "FRONTLINE",
): void {
    if (!gm.IsCommanderReady()) return;
    const cmd = gm.commanderHero!;
    const units = FindUnitsInRadius(
        DotaTeam.GOODGUYS,
        Vector(0, 0, 0),
        undefined,
        FIND_UNITS_EVERYWHERE,
        UnitTargetTeam.FRIENDLY,
        UnitTargetType.HERO + UnitTargetType.BASIC,
        UnitTargetFlags.INVULNERABLE + UnitTargetFlags.OUT_OF_WORLD,
        FindOrder.ANY,
        false,
    );
    for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (u === undefined || u.IsNull() || !u.IsAlive() || u === cmd) continue;
        if (isEngineManagedHelperUnit(u, true)) continue;
        if (!u.IsClone() || hasEntFlag2(u, UnitFlag2.SPIRIT_BEAR)) continue;
        const uIdx = uEntIdx(u);
        if (hasEntFlag(u, UnitFlag.PERSISTENT)) continue;
        if (u.GetPlayerOwnerID() !== GC.PLAYER_ID && u.GetOwnerEntity() !== cmd) continue;
        if (uIdx >= 0) setUnitFlag(uIdx, UnitFlag.COMMANDER_OWNED);
        if (mode === "FRONTLINE") {
            (globalThis as { __otSyncPakItemHooks?: (unit: CDOTA_BaseNPC) => void }).__otSyncPakItemHooks?.(u);
            const now = GameRules.GetGameTime();
            const alreadyReg =
                uIdx >= 0 &&
                UnitStateSoA.companionMountSeq[uIdx] === gm.combatMountSeq &&
                gm.spawnedCombatExtras.indexOf(u) >= 0;
            if (!alreadyReg) {
                if (uIdx >= 0) {
                    UnitStateSoA.companionMountSeq[uIdx] = gm.combatMountSeq;
                    UnitStateSoA.companionSpawnTime[uIdx] = now;
                }
                gm.pushCombatExtraUnique(u);
                gm.damageHub.RegisterUnit({
                    unit: u,
                    team: DotaTeam.GOODGUYS,
                    statKey: "commander",
                    isHero: u.IsHero(),
                    clampOneHp: false,
                    grantAttackMana: true,
                });
            }
        }
        clearAllNoDraw(u);
        u.RemoveModifierByName(OtMod.modifier_ot_banished.name);
        FindClearSpaceForUnit(u, destPos, true);
        OtMod.stopUnitKeepingFacing(u, forwardVec);
        if (mode === "PREP") {
            u.Purge(true, true, false, true, true);
            GC.GD.CombatFlow.ResetAbilitiesCooldowns(u);
        }
        Dresser.reassertDressedHeroVisuals(u);
        gm.SyncUnitFullVitalityOnce(u);
    }
}

export function PurgeCommanderPersistentCompanions(
    _gm: GameModeHost,
    oldHero: CDOTA_BaseNPC_Hero | undefined,
): void {
    if (oldHero === undefined || oldHero.IsNull()) return;
    const bear = UnitStateSoA.spiritBears[uEntIdx(oldHero)];
    if (bear?.owner === oldHero) bear.release();
    const all = FindUnitsInRadius(
        DotaTeam.GOODGUYS,
        Vector(0, 0, 0),
        undefined,
        FIND_UNITS_EVERYWHERE,
        UnitTargetTeam.FRIENDLY,
        UnitTargetType.ALL,
        UnitTargetFlags.INVULNERABLE | UnitTargetFlags.OUT_OF_WORLD | UnitTargetFlags.PLAYER_CONTROLLED,
        FindOrder.ANY,
        false,
    );
    for (let i = 0; i < all.length; i++) {
        const u = all[i];
        if (u === undefined || u.IsNull() || u === oldHero) continue;
        if (u.GetTeamNumber() !== DotaTeam.GOODGUYS) continue;
        if (hasEntFlag(u, UnitFlag.PERSISTENT)) continue;
        if (isEngineManagedHelperUnit(u, true)) continue;
        const uname = u.GetUnitName();
        const isBear = uname.indexOf("npc_dota_lone_druid_bear") === 0;
        if ((isBear || u.IsClone()) && (u.GetOwnerEntity() === oldHero || u.GetPlayerOwnerID() === GC.PLAYER_ID)) {
            safeRemoveEntity(u);
        }
    }
}

export function IsOmgForgeClientPhase(gm: GameModeHost): boolean {
    return (
        gm.commanderLocked &&
        gm.IsCommanderReady() &&
        gm.phase !== "DEFEAT" &&
        gm.phase !== "VICTORY" &&
        gm.phase !== "ABILITY_REWARD"
    );
}

export function SyncOmgUpgradesSnapshotNow(gm: GameModeHost): void {
    gm.revOmgUpgrades += 1;
    const upgPayload = gm.omg.BuildUpgradesNetTable(gm.revOmgUpgrades);
    gm.bossRelics.PopulateUpgradesNetTableFields(upgPayload);
    serverSnapRef.__otServerOmgUpgradesSnap = upgPayload;
    if (PerfTrace.perfTraceEnabled) PerfTrace.recordNetTableWrite();
    publishTable("ot_omg_upgrades", "commander", upgPayload);
    gm.netDirtyMask = gm.netDirtyMask & ~GC.NET_OMG_UPGRADES;
}

export function OnOmgSetSignature(gm: GameModeHost, slotId: string, fromConsole = false): void {
    if (!fromConsole && !IsOmgForgeClientPhase(gm)) return;
    if (typeof slotId !== "string") return;
    if (gm.omg.SetSignatureSlot(slotId)) {
        EmitGlobalSound("Relic.Received");
        SyncOmgUpgradesSnapshotNow(gm);
        if (gm.IsCommanderReady()) {
            gm.bodyForge.ApplyCommanderStats(gm.commanderHero!);
        }
        gm.MarkNetDirty(GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_BODY_FORGE);
        GC.GD.NetDoors.FlushNetTables(gm);
    }
}

export function OnOmgReorderSlots(gm: GameModeHost, slotA: string, slotB: string, fromConsole = false): void {
    if (!fromConsole && !IsOmgForgeClientPhase(gm)) return;
    if (typeof slotA !== "string" || typeof slotB !== "string") return;
    const res = gm.omg.ReorderBasicSlots(slotA, slotB);
    if (res.ok) {
        const undoMeta = gm.omg.GetLastBazaarUndoMeta();
        if (undoMeta !== undefined) {
            gm.skillBazaar.SetBazaarUndoMeta(true, undoMeta.label);
        }
        gm.skillBazaar.UpdateCommanderSlots(gm.omg.GetCommanderBazaarSlotStates());
        EmitGlobalSound("General.ButtonClick");
        gm.MarkNetDirty(GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_TIMEWARP);
        GC.GD.NetDoors.FlushNetTables(gm);
    }
}
