/**
 * Thin Prep + Single Small-Grid Arena Shell (`src/vscripts/GameMode.ts`).
 *
 * Composes all portable gameplay subsystems (`CommanderInventory`, `BossRelicController`,
 * `CommanderBuildCommitter`, `BodyForgeEngine`, `OmgLoadoutEngine`, `SkillBazaar`,
 * `AbilityLoot`, `CombatDamageHub`, `EnemyKillBountyTracker`, `CommanderAegis`,
 * `ArenaPropsManager`, optional disabled-by-default `AmonDirectorEngine`) and registers
 * `CombatRuntimeHost`, engine listeners, all 5 Dota filters, and the exact 18 C->S UI events.
 */

import { AbilityLoot } from "./core/ability_loot";
import * as AmonMod from "./core/amon_director";
import * as ArenaMod from "./core/arena_props";
import { BodyForgeEngine } from "./core/body_forge_engine";
import * as RelicCtrl from "./core/boss_relic_controller";
import * as Rotation from "./core/boss_rotation";
import { CombatDamageHub, type CombatStatSeedRow } from "./core/combat_damage_hub";
import { registerRuntimeHost, type CombatRuntimeHost } from "./core/combat_runtime_host";
import { CommanderAegis } from "./core/commander_aegis";
import * as BuildCommit from "./core/commander_build_commit";
import * as InvMod from "./core/commander_inventory";
import * as RpgStats from "./core/commander_rpg_stats";
import * as Bounty from "./core/enemy_kill_bounty";
import * as Lifecycle from "./core/entity_lifecycle";
import * as FurArmyGuard from "./core/fur_army_guard";
import { HeroPrecacheQueue } from "./core/hero_precache_queue";
import * as InvLock from "./core/inventory_lock";
import * as Numeric from "./core/numeric_text";
import { OmgLoadoutEngine } from "./core/omg_engine";
import * as Overhead from "./core/overhead_amount";
import { OverhaulHooks } from "./core/overhaul_hooks_bridge";
import * as PerfTrace from "./core/perf_trace";
import { createRunStreams } from "./core/run_random_streams";
import { deriveSubSeed } from "./core/seeded_rng";
import { SkillBazaar } from "./core/skill_bazaar";
import * as SmallGrid from "./core/small_grid_spawner";
import * as SoA from "./core/unit_state_soa";
import { UnitFlag, UnitFlag2 } from "./core/unit_state_soa";
import { BALANCE } from "./data/balance_generated";
import * as ItemAmbientVfx from "./items/item_ambient_vfx";
import * as Relics from "./items/ot_boss_relics";
import { reloadable } from "./lib/tstl-utils";
import * as OtMod from "./modifiers/ot_modifiers";
import "./modifiers/ot_mutator_status_modifiers";
import "./modifiers/ot_omg_modifiers";
import * as OmgArbiter from "./omg/omg_arbiter";
import * as IceBlast from "./shared/ice_blast";
import * as IausCore from "./units/ai/iaus_core";
import * as EventHub from "./units/combat_event_hub";
import * as Dresser from "./units/unit_dresser";
import * as CombatFlow from "./game/combat_round_flow";
import * as CmdLife from "./game/commander_lifecycle";
import * as GC from "./game/game_constants";
import * as NetDoors from "./game/nettable_and_doors";
import * as ShopCourt from "./game/tavern_shop_and_court";

GC.GD.CmdLife = CmdLife;
GC.GD.CombatFlow = CombatFlow;
GC.GD.NetDoors = NetDoors;
GC.GD.ShopCourt = ShopCourt;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RawUiPayload = Record<string, any>;

// Native items whose scripted hooks supply both stats and effects; suppress C++ intrinsics.
const SCRIPTED_ITEM_INTRINSICS: Readonly<Record<string, true | undefined>> = {
    modifier_item_mind_breaker: true,
    modifier_item_princes_knife: true,
    modifier_item_stormcrafter: true,
    modifier_item_panic_button: true,
    modifier_item_mirror_shield: true,
    modifier_item_helm_of_the_undying: true,
    modifier_item_phoenix_ash: true,
    modifier_item_enchanted_quiver: true,
    modifier_item_orb_of_venom: true,
};

// Exact 18 C->S events matching `OtClientToServerEvents` in `src/shared/contracts.d.ts`:
const UI_EVENT_HANDLERS: Readonly<Record<string, (gm: GameMode, ev: RawUiPayload) => void>> = {
    ot_watch_effects: (_gm, ev) => {
        NetDoors.requestEffects(tonumber(ev.entindex) ?? -1);
    },
    ot_start_arena_fight: (gm, ev) => ShopCourt.OnStartArenaFight(gm, ev.kind as OtArenaFightKind),
    ot_toggle_manual_cm: (gm, ev) => ShopCourt.OnToggleManualCm(gm, ev.manual as number | undefined),
    ot_cmd_equip_boss_relic: (gm, ev) => ShopCourt.OnEquipBossRelic(gm, ev.relic_uid as string, ev.slot_index as number),
    ot_ability_loot: (gm, ev) => gm.abilityLoot.OnAction(ev as OtClientToServerEvents["ot_ability_loot"]),
    ot_omg_set_signature: (gm, ev) => CmdLife.OnOmgSetSignature(gm, ev.slot_id as string, false),
    ot_omg_reorder_slots: (gm, ev) => CmdLife.OnOmgReorderSlots(gm, ev.slot_a as string, ev.slot_b as string, false),
    ot_buy_tw_mut: (gm, ev) => ShopCourt.OnBuyTwMut(gm, ev.cell_index as number, ev.rev as number | undefined),
    ot_revert_tw_mut: (gm, ev) => ShopCourt.OnRevertTwMut(gm, ev.rev as number | undefined),
    ot_refresh_tw_muts: (gm, ev) => ShopCourt.OnRefreshTwMuts(gm, ev.rev as number | undefined),
    ot_body_forge_open: (gm, ev) => gm.bodyForge.DispatchUiEvent("ot_body_forge_open", ev),
    ot_body_forge_style: (gm, ev) => gm.bodyForge.OnForgeStyle(ev.action, ev.index, ev.rev),
    ot_body_forge_roll_free: (gm, ev) => gm.bodyForge.DispatchUiEvent("ot_body_forge_roll_free", ev),
    ot_body_forge_reroll_options: (gm, ev) =>
        gm.bodyForge.OnRerollOptionsWithGold(typeof ev.expected_rev === "number" ? ev.expected_rev : undefined),
    ot_body_forge_buy_token_score: (gm) => gm.bodyForge.OnBuyTokenWithScore(),
    ot_body_forge_choose: (gm, ev) => gm.bodyForge.DispatchUiEvent("ot_body_forge_choose", ev),
    ot_body_forge_bulk: (gm, ev) => gm.bodyForge.DispatchUiEvent("ot_body_forge_bulk", ev),
    ot_pick_commander: (gm, ev) =>
        CmdLife.OnPickCommanderEvent(
            gm,
            (ev.hero_npc as string) ?? "",
            (ev.action as string) ?? "",
            ev.commander_uid as string | undefined,
            ev.rpg_alloc as OtRpgAllocWire | undefined,
        ),
};

const SYNC_PRECACHED_SYSTEM_UNITS: readonly string[] = [
    "npc_dota_hero_slardar",
    "npc_dota_hero_elder_titan",
    "npc_dota_hero_sven",
    "npc_dota_hero_vengefulspirit",
    "npc_dota_hero_abaddon",
    "npc_dota_hero_magnataur",
    "npc_dota_hero_dazzle",
    "npc_dota_hero_crystal_maiden",
    "npc_ot_omg_vfx_carrier",
    "npc_ot_omg_phantom_actor",
    "npc_ot_u_cam_anchor",
    "ot_boss_astral_crystal",
    "npc_ot_abpfx_common",
];

@reloadable
export class GameMode {
    public readonly playerID: PlayerID = GC.PLAYER_ID;
    public manualCommanderControl = false;
    public round = 1;
    public phase: OtPhase = "PREP";
    public combatSubphase: OtCombatSubphase = "";
    public activeArenaFightKind: OtArenaFightKind = "CREEP";
    public mirageDuelActive = false;
    public arenaMountPending = false;

    public gold: number = BALANCE.economy.startingGold;
    public lastSyncedEngineGold: number = BALANCE.economy.startingGold;
    public goldInitializedOnPlayer = false;
    public abilityGoldEarnedRound = -1;
    public abilityGoldEarnedThisRound = 0;
    public inAbilityGoldCredit = false;
    public inForgeXpGrant = false;

    public commanderHero?: CDOTA_BaseNPC_Hero;
    public selectedCommanderHero = "";
    public selectedCommanderUid = "";
    public commanderLocked = false;
    public selectedRpgAlloc?: OtRpgAllocWire;
    public heroSelectionNativeLocked = false;
    public pendingStrategyCommanderOverride = "";
    public skipHeroSelection = false;

    public usedActBossUids: string[] = [];
    public foughtEnemyCmUids: string[] = [];
    public bossAttempt?: Rotation.BossAttemptState;
    public activeActBoss?: CDOTA_BaseNPC;
    public activeBossUid = "";
    public activeEnemyCmUid = "";
    public activeEdictsCsv = "";

    public runSeed = 1;
    public streams = createRunStreams(1);
    public listenersRegistered = false;
    public registeredUiEvents: Record<string, true | undefined> = {};

    // Portable gameplay subsystems:
    public arena = new ArenaMod.ArenaPropsManager();
    public inventory = new InvMod.CommanderInventory();
    public bossRelics = new RelicCtrl.BossRelicController();
    public buildCommit = new BuildCommit.CommanderBuildCommitter();
    public bodyForge = new BodyForgeEngine();
    public omg = new OmgLoadoutEngine();
    public skillBazaar = new SkillBazaar();
    public abilityLoot = new AbilityLoot();
    public damageHub = new CombatDamageHub();
    public readonly killBounty = new Bounty.EnemyKillBountyTracker();
    public aegis = new CommanderAegis();
    public amonDirector = new AmonMod.AmonDirectorEngine();
    public precacheQueue = new HeroPrecacheQueue();

    // Pre-bound zero-allocation ContextThink trampolines (safe across `script_reload`):
    public readonly mainThinkCb = (): number => this.OnThink();
    public readonly combatAiThinkCb = (): number | undefined => CombatFlow.OnCombatAiThink(this);
    public readonly cmdInvEventThinkCb = (): number | undefined => this.RunCommanderInventoryEventThink();
    public readonly vitalitySettleThinkCb = (): undefined => this.RunVitalitySettleThink();
    public readonly squadWipeCheckThinkCb = (): undefined => this.RunSquadWipeImmediateThink();

    // Sync / batch / coalesce state:
    public pendingInventoryReconcile = false;
    public cmdInvEventPending = false;
    public inBindCommanderHero = false;
    public inSelectCommanderHero = false;
    public selectCommanderSeq = 0;
    public econWatchdogSeq = 0;
    public netDirtyMask = 0;
    public revState = 0;
    public revTimewarp = 0;
    public revStats = 0;
    public revOmg = 0;
    public revOmgUpgrades = 0;
    public lastStatsPushTime = -999;
    public batchBuildSyncDepth = 0;
    public batchBuildSyncPending = false;
    private batchFlushPending = false;
    public vitalitySettlePending = false;

    // Combat entity buffers & corpse queue:
    public combatMountSeq = 0;
    public wipeCheckPendingMountSeq = -1;
    public spawningManagedExtraDepth = 0;
    public spawnedCombatExtras: CDOTA_BaseNPC[] = [];
    public spawnedEnemies: CDOTA_BaseNPC[] = [];
    public roundSpawnedEnemiesAll: CDOTA_BaseNPC[] = [];
    public liveEnemiesBuf: CDOTA_BaseNPC[] = [];
    public liveAlliesBuf: CDOTA_BaseNPC[] = [];
    public statSeedBuf: CombatStatSeedRow[] = [];
    public poisonSeedUnitsBuf: (CDOTA_BaseNPC | undefined)[] = [];
    public corpseEnts: (CDOTA_BaseNPC | undefined)[] = [];
    public corpseIdxs: number[] = [];
    public corpseDueAt: number[] = [];

    public combatStartTime = 0;
    public combatTimeLimit = 0;
    public manaTickAccum = 0;
    private mainThinkLastErrAt = -999;
    private mainThinkLastErrMsg = "";

    public static Activate(this: void): void {
        GameRules.OutworldTavern = new GameMode();
        GameRules.OutworldTavern.Init();
    }

    public GetCurrentAct(): 1 | 2 | 3 | 4 | 5 {
        return math.max(1, math.min(5, math.floor((this.round - 1) / 7) + 1)) as 1 | 2 | 3 | 4 | 5;
    }

    public IsCommanderReady(): boolean {
        return this.commanderHero !== undefined && !this.commanderHero.IsNull();
    }

    public BuildRuntimeHost(): CombatRuntimeHost {
        return {
            playerID: GC.PLAYER_ID,
            runSeed: this.runSeed,
            isCombatActive: () => this.phase === "COMBAT",
            getPhase: () => this.phase,
            getCommander: () => (this.IsCommanderReady() ? this.commanderHero : undefined),
            isCommanderReady: () => this.IsCommanderReady(),
            getSelectedCommanderUid: () => this.selectedCommanderUid,
            getRound: () => this.round,
            getAct: () => math.max(0, math.min(4, this.GetCurrentAct() - 1)),
            getGold: () => {
                this.PullEngineGoldDelta();
                return this.gold;
            },
            grantGold: (amount: number) => {
                if (amount !== 0) this.AddUnifiedGold(amount);
            },
            spendGold: (amount: number) => this.TrySpendUnifiedGold(amount),
            markNetDirty: (mask: number) => this.MarkNetDirty(mask),
            sendToast: (msg: string, isError?: boolean) => {
                if (isError !== false) this.SendHudErrorToast(msg);
                else GameRules.SendCustomMessage(msg, 0, 0);
            },
            getPrecacheQueue: () => this.precacheQueue,
            getArenaCenter: () => this.arena.GetArenaOrigin(),
            getHomeOrigin: () => this.arena.GetHomeOrigin(),
            getSpawnedEnemies: () => this.spawnedEnemies,
            getActiveBoss: () => this.activeActBoss,
            isMirageDuelActive: () => this.mirageDuelActive,
            isManualControl: () => this.manualCommanderControl,
            getSelectedRpgAlloc: () => this.selectedRpgAlloc,
            onPermanentBuildCommitted: () => {
                this.MarkNetDirty(GC.NET_STATE | GC.NET_BODY_FORGE | GC.NET_OMG_UPGRADES);
            },
            onOmgLoadoutMutated: () => {
                this.amonDirector.OnOmgLoadoutMutated(1);
            },
            invalidateSelectedUnit: (entIdx?: number) => NetDoors.invalidateSelectedUnit(entIdx),
            requestSelectedEffectsPush: () => {
                if (this.IsCommanderReady()) {
                    NetDoors.requestEffects(this.commanderHero!.entindex() as number);
                }
            },
        };
    }

    public RegisterCombatRuntimeHost(): void {
        registerRuntimeHost(this.BuildRuntimeHost());
    }

    public BindSubsystemHooks(): void {
        this.aegis.setStateDirtyMask(GC.NET_STATE);
        this.omg.SetUpgradesDirtyCallback(() => CmdLife.SyncOmgUpgradesSnapshotNow(this));

        this.inventory.SetHooks({
            getCommander: () => (this.IsCommanderReady() ? this.commanderHero : undefined),
            getPhase: () => this.phase,
            getGold: () => {
                this.PullEngineGoldDelta();
                return this.gold;
            },
            addGold: (delta: number) => {
                if (delta !== 0) this.AddUnifiedGold(delta);
            },
            onInventoryChanged: () => {
                if (this.IsCommanderReady()) {
                    this.omg.SyncCommanderProgression(this.commanderHero);
                }
                CombatFlow.RefreshCommanderModifiers(this);
                if (this.phase !== "COMBAT") {
                    this.ScheduleVitalitySettlePass();
                    this.MarkNetDirty(
                        GC.NET_STATE | GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_TIMEWARP | GC.NET_BODY_FORGE,
                    );
                } else {
                    this.MarkNetDirty(GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_BODY_FORGE);
                }
                if (this.batchBuildSyncDepth > 0) this.batchFlushPending = true;
                else NetDoors.FlushNetTables(this);
            },
        });

        this.bodyForge.SetHooks({
            grantForgeXp: (xp: number, deferSync: boolean) => this.GrantCommanderForgeXp(xp, deferSync),
            onPostForgeLevelUp: (deferSync: boolean) => this.SyncCommanderPostForgeLevelUp(deferSync),
            getArchetypeSlotBalance: () => this.omg.GetArchetypeSlotBalance(),
            getScoreBalance: () => this.skillBazaar.GetScoreBalance(),
            trySpendScore: (cost: number) => {
                const ok = this.skillBazaar.TrySpendScore(cost);
                if (ok) this.MarkNetDirty(GC.NET_STATE | GC.NET_TIMEWARP);
                return ok;
            },
            onRefreshModifiers: () => {
                CombatFlow.RefreshCommanderModifiers(this);
            },
            flushNetTables: () => NetDoors.FlushNetTables(this),
            getForgeStreams: () => this.streams,
            getRelics: () => this.bossRelics,
            getBuildCommitter: () => this.buildCommit,
            netMasks: {
                state: GC.NET_STATE,
                bodyForge: GC.NET_BODY_FORGE,
                omg: GC.NET_OMG,
                omgUpgrades: GC.NET_OMG_UPGRADES,
                timewarp: GC.NET_TIMEWARP,
            },
        });

        const host = this.BuildRuntimeHost();
        registerRuntimeHost(host);
        this.abilityLoot.SetHooks({
            host,
            omg: this.omg,
            getOmgRev: () => this.revOmg,
            getCommanderSeq: () => this.selectCommanderSeq,
            canOpenReward: () => !this.arenaMountPending && this.commanderLocked && this.IsCommanderReady(),
            canAct: () => this.phase === "ABILITY_REWARD" && !this.arenaMountPending,
            canEquip: () => this.IsCommanderReady() && !this.inBindCommanderHero && !this.inSelectCommanderHero,
            isSandbox: () => false,
            setPhase: (phase: OtPhase) => {
                this.phase = phase;
                this.MarkNetDirty(GC.NET_STATE);
            },
            onChanged: (flush?: boolean) => {
                this.MarkNetDirty(GC.NET_STATE | GC.NET_ABILITY_LOOT | GC.NET_OMG | GC.NET_OMG_UPGRADES);
                if (flush) NetDoors.FlushNetTables(this);
            },
            onInstalled: () => {
                this.MarkNetDirty(
                    GC.NET_STATE | GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_TIMEWARP | GC.NET_BODY_FORGE,
                );
            },
            onRefreshModifiers: () => {
                CombatFlow.RefreshCommanderModifiers(this);
            },
            onReassertVisuals: (h: CDOTA_BaseNPC_Hero) => {
                Dresser.reassertDressedHeroVisuals(h);
            },
            onFinished: () => {
                this.round += 1;
                this.phase = "PREP";
                this.combatSubphase = "";
                CombatFlow.RefreshCommanderModifiers(this);
                ShopCourt.SyncCommanderBazaar(this, true);
                this.MarkNetDirty(GC.NET_ALL);
                NetDoors.FlushNetTables(this);
            },
        });
    }

    public ApplyGameRulesAndModeConfig(mode: CDOTABaseGameMode): void {
        GameRules.SetFirstBloodActive(false);
        GameRules.SetHideKillMessageHeaders(true);
        GameRules.SetUseBaseGoldBountyOnHeroes(false);
        GameRules.SetUseUniversalShopMode(true);
        SetTeamCustomHealthbarColor(DotaTeam.GOODGUYS, 68, 178, 68);
        SetTeamCustomHealthbarColor(DotaTeam.BADGUYS, 214, 58, 48);

        mode.SetFreeCourierModeEnabled(false);
        mode.SetLoseGoldOnDeath(false);
        mode.SetKillingSpreeAnnouncerDisabled(true);
        mode.SetAnnouncerDisabled(true);
        mode.SetHudCombatEventsDisabled(true);
        mode.SetDeathOverlayDisabled(true);
        mode.SetStashPurchasingDisabled(false);
        mode.SetRecommendedItemsDisabled(true);
        mode.SetStickyItemDisabled(true);
        mode.SetNeutralStashEnabled(false);
        mode.SetAllowNeutralItemDrops(false);
        mode.SetCustomBackpackSwapCooldown(0.0);
        InvMod.syncCommanderSlot15TpOverride(mode);
        const tpMode = mode as CDOTABaseGameMode & { SetGiveFreeTPOnDeath?: (b: boolean) => void };
        if (typeof tpMode.SetGiveFreeTPOnDeath === "function") tpMode.SetGiveFreeTPOnDeath(false);

        const rules = BALANCE.combat.numericRules;
        const rates = BALANCE.combat.derivedStats;
        mode.SetMaximumAttackSpeed(rules.maximumAttackSpeed);
        mode.SetInnateMeleeDamageBlockPercent(rules.innateMeleeBlockPct);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.STRENGTH_DAMAGE, rates.primaryDamage);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.STRENGTH_HP, rates.hpPerStr);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.STRENGTH_HP_REGEN, rates.hpRegenPerStr);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.AGILITY_DAMAGE, rates.primaryDamage);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.AGILITY_ARMOR, rates.armorPerAgi);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.AGILITY_ATTACK_SPEED, rates.speedPerAgi);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.INTELLIGENCE_DAMAGE, rates.primaryDamage);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.INTELLIGENCE_MANA, rates.manaPerInt);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.INTELLIGENCE_MANA_REGEN, rates.manaRegenPerInt);
        mode.SetCustomAttributeDerivedStatValue(AttributeDerivedStats.ALL_DAMAGE, rates.universalDamage);

        mode.SetDaynightCycleDisabled(true);
        mode.SetWeatherEffectsDisabled(false);
        mode.SetCameraDistanceOverride(-1);
        mode.SetCameraZRange(0, 10000);
        mode.SetCameraSmoothCountOverride(12);
        const clumpMode = mode as CDOTABaseGameMode & { DisableClumpingBehaviorByDefault?: (b: boolean) => void };
        if (typeof clumpMode.DisableClumpingBehaviorByDefault === "function") {
            clumpMode.DisableClumpingBehaviorByDefault(true);
        }

        const xpArr = BALANCE.bodyForge.customHeroXpTable;
        const xpLuaTable: Record<number, number> = {};
        for (let lv = 1; lv <= 30; lv++) {
            xpLuaTable[lv] = xpArr[lv - 1];
        }
        mode.SetUseCustomHeroLevels(true);
        mode.SetCustomHeroMaxLevel(30);
        mode.SetCustomXPRequiredToReachNextLevel(xpLuaTable);
    }

    public ReseedRunStreams(explicitSeed?: number): void {
        const root =
            explicitSeed !== undefined && explicitSeed > 0
                ? deriveSubSeed(explicitSeed, 0x0f01)
                : deriveSubSeed(RandomInt(1, 999983) * 2147 + RandomInt(1, 999983), 0x0f01);
        this.runSeed = root;
        this.bossAttempt = undefined;
        this.streams = createRunStreams(root);
        this.RegisterCombatRuntimeHost();
        this.abilityLoot.ResetForNewRun();
        this.skillBazaar.ResetForNewRun(deriveSubSeed(root, 0x404));
        this.damageHub.ReseedPrd(deriveSubSeed(root, 0x505));
        this.killBounty.Reseed(deriveSubSeed(root, 0x808));
    }

    public Init(): void {
        if (!this.listenersRegistered) {
            Convars.RegisterConvar("ot_force_hero", "", "Optional forced Commander hero NPC name", 0);
            Convars.RegisterConvar("ot_perf_trace", "0", "1=Emit 5s VScript combat subsystem timing summary", 0);
        }
        GC.setCombatActiveFlag(false);

        const rawForceHero = Convars.GetStr("ot_force_hero") ?? "";
        const forceHero =
            rawForceHero !== ""
                ? rawForceHero.indexOf("npc_dota_hero_") === 0
                    ? rawForceHero
                    : `npc_dota_hero_${rawForceHero}`
                : "";
        this.skipHeroSelection = forceHero !== "";

        const initGold = BALANCE.economy.startingGold;
        this.gold = initGold;
        this.lastSyncedEngineGold = initGold;
        this.round = 1;
        this.phase = "PREP";
        this.combatSubphase = "";
        this.foughtEnemyCmUids = [];
        this.usedActBossUids = [];
        this.abilityGoldEarnedRound = -1;
        this.abilityGoldEarnedThisRound = 0;

        SmallGrid.ensureUnitServerInitialized();
        this.ReseedRunStreams();

        for (let i = 0; i < AmonMod.AMON_PRECACHE_HEROES.length; i++) {
            this.precacheQueue.MarkAlreadyPrecached(AmonMod.AMON_PRECACHE_HEROES[i]);
        }
        for (let i = 0; i < SYNC_PRECACHED_SYSTEM_UNITS.length; i++) {
            this.precacheQueue.MarkAlreadyPrecached(SYNC_PRECACHED_SYSTEM_UNITS[i]);
        }

        if (forceHero !== "") {
            this.selectedCommanderHero = forceHero;
            this.commanderLocked = true;
            SmallGrid.prewarmCommanderSelection(this.precacheQueue, forceHero, GC.PLAYER_ID);
        } else {
            this.selectedCommanderHero = SmallGrid.getDefaultCommanderHeroNpc();
        }
        this.selectedRpgAlloc = RpgStats.getDefaultRpgAlloc(this.selectedCommanderHero);

        this.aegis.reset();
        this.bossRelics.ResetForNewRun();
        this.inventory.ResetForNewRun();
        this.bodyForge.ResetForNewRun(this.runSeed);
        const clearOverhauls = OverhaulHooks.clearPersistentStacks;
        if (clearOverhauls !== undefined) clearOverhauls();
        this.BindSubsystemHooks();

        GameRules.SetCustomGameTeamMaxPlayers(DotaTeam.GOODGUYS, 1);
        GameRules.SetCustomGameTeamMaxPlayers(DotaTeam.BADGUYS, 0);
        GameRules.LockCustomGameSetupTeamAssignment(true);
        GameRules.SetCustomGameSetupAutoLaunchDelay(this.skipHeroSelection ? 0.2 : 1.0);
        GameRules.EnableCustomGameSetupAutoLaunch(true);
        GameRules.SetHeroSelectionTime(this.skipHeroSelection ? 0.5 : 999999.0);
        GameRules.SetHeroSelectPenaltyTime(0.0);
        GameRules.SetStrategyTime(0.0);
        GameRules.SetShowcaseTime(0.0);
        GameRules.SetPreGameTime(0.25);
        GameRules.SetStartingGold(math.min(16000, initGold));
        GameRules.SetGoldPerTick(0);
        GameRules.SetGoldTickTime(999.0);
        GameRules.SetUseUniversalShopMode(true);
        GameRules.SetSameHeroSelectionEnabled(true);

        const mode = GameRules.GetGameModeEntity();
        this.ApplyGameRulesAndModeConfig(mode);
        if (forceHero !== "") {
            mode.SetCustomGameForceHero(forceHero);
        }

        this.arena.PrewarmArena();
        this.InstallFilters();

        if (!this.listenersRegistered) {
            this.listenersRegistered = true;
            ListenToGameEvent("npc_spawned", (ev) => this.DispatchEngineEvent(0, ev), undefined);
            ListenToGameEvent("entity_killed", (ev) => this.DispatchEngineEvent(1, ev), undefined);
            ListenToGameEvent("game_rules_state_change", () => this.DispatchEngineEvent(2, undefined), undefined);
            ListenToGameEvent("player_reconnected", (ev) => this.DispatchEngineEvent(3, ev), undefined);
            ListenToGameEvent("dota_player_used_ability", (ev) => this.DispatchEngineEvent(4, ev), undefined);
            ListenToGameEvent("dota_player_learned_ability", (ev) => this.DispatchEngineEvent(5, ev), undefined);
            ListenToGameEvent("dota_player_pick_hero", (ev) => this.DispatchEngineEvent(6, ev), undefined);
            ListenToGameEvent("dota_player_gained_level", (ev) => this.DispatchEngineEvent(9, ev), undefined);
            this.RegisterUnseenUiEventListeners();
        }

        this.revStats += 1;
        CustomNetTables.SetTableValue("ot_combat_stats", "live", {
            rev: this.revStats,
            round: 1,
            active: 0,
            rows: {},
        });
        this.MarkNetDirty(GC.NET_ALL);
        NetDoors.FlushNetTables(this);
        mode.SetContextThink("OutworldTavernThink", this.mainThinkCb, 0.25);

        print(
            string.format(
                "[OUTWORLD_TAVERN] Initialized Lean Prep+Arena Shell | ROUND=%d | GOLD=%s",
                this.round,
                Numeric.goldText(this.gold),
            ),
        );
    }

    private RegisterUnseenUiEventListeners(): void {
        for (const [evName] of pairs(UI_EVENT_HANDLERS)) {
            if (this.registeredUiEvents[evName] !== true) {
                this.registeredUiEvents[evName] = true;
                CustomGameEventManager.RegisterListener(evName as never, (_, ev) =>
                    this.DispatchClientEvent(evName, ev as RawUiPayload),
                );
            }
        }
    }

    public Reload(): void {
        GC.GD.CmdLife = CmdLife;
        GC.GD.CombatFlow = CombatFlow;
        GC.GD.NetDoors = NetDoors;
        GC.GD.ShopCourt = ShopCourt;

        const mode = GameRules.GetGameModeEntity();
        this.streams ??= createRunStreams(this.runSeed);
        this.abilityLoot ??= new AbilityLoot();
        this.BindSubsystemHooks();
        this.abilityLoot.OnReload();
        this.ApplyGameRulesAndModeConfig(mode);

        const inCombat = this.phase === "COMBAT";
        (globalThis as { __otCombatActive?: boolean }).__otCombatActive = inCombat;
        InvLock.setServerAiOrdersAllowed(inCombat);
        EventHub.setHitDamageFunnelCombatActive(inCombat);

        this.InstallFilters();
        this.RegisterUnseenUiEventListeners();
        SmallGrid.onUnitScriptReload();
        OmgArbiter.bindServerHooksAndReload();

        mode.SetContextThink("OutworldTavernThink", this.mainThinkCb, 0.25);
        if (inCombat) {
            mode.SetContextThink("OtCombatAiThink", this.combatAiThinkCb, 0.10);
        }
        if (this.IsCommanderReady()) {
            CombatFlow.RefreshCommanderModifiers(this);
        }
        this.SyncCameraLockForPhase();
        this.MarkNetDirty(GC.NET_ALL);
        NetDoors.FlushNetTables(this);
        print("[OUTWORLD_TAVERN] Hot-reloaded via script_reload!");
    }

    public DispatchClientEvent(evName: string, ev: RawUiPayload): void {
        if (ev.PlayerID !== undefined && tonumber(ev.PlayerID) !== GC.PLAYER_ID) return;
        if (this.phase === "ABILITY_REWARD" && evName !== "ot_ability_loot" && evName !== "ot_watch_effects") {
            return;
        }
        const handler = UI_EVENT_HANDLERS[evName];
        if (handler !== undefined) {
            handler(this, ev);
        }
    }

    public DispatchEngineEvent(kind: number, ev: unknown): void {
        if (kind === 0) {
            Lifecycle.noteWorldSpawn();
            CmdLife.OnNPCSpawned(this, ev as NpcSpawnedEvent);
        } else if (kind === 1) {
            this.OnEntityKilled(ev as EntityKilledEvent);
        } else if (kind === 2) {
            CmdLife.OnStateChange(this);
        } else if (kind === 3) {
            CmdLife.OnPlayerReconnected(this, ev as PlayerReconnectedEvent);
        } else if (kind === 4) {
            CmdLife.OnDotaPlayerUsedAbility(this, ev as DotaPlayerUsedAbilityEvent);
        } else if (kind === 5) {
            CmdLife.OnDotaPlayerLearnedAbility(this, ev as DotaPlayerLearnedAbilityEvent);
        } else if (kind === 6) {
            CmdLife.OnDotaPlayerPickHero(this, ev as DotaPlayerPickHeroEvent);
        } else if (kind === 8) {
            OmgArbiter.onPlayerBeginCast(ev as DotaPlayerBeginCastEvent);
        } else if (kind === 9) {
            CmdLife.OnDotaPlayerGainedLevel(this, ev as DotaPlayerGainedLevelEvent);
        }
    }

    public InstallFilters(): void {
        InvLock.installPureAutoBattlerAndItemFilters(this, {
            getCommander: () => (this.IsCommanderReady() ? this.commanderHero : undefined),
            canTrainCommanderAbility: (name) => this.omg.CanTrainCommanderAbility(name),
            getPhase: () => this.phase,
            isManualCommanderCombat: () => this.manualCommanderControl,
            getArenaOrigin: () =>
                this.phase === "COMBAT" ? this.arena.GetArenaOrigin() : this.arena.GetHomeOrigin(),
            getBattlegroundOrderClamp: () => this.arena.GetArenaOrderClamp(),
            inventory: this.inventory,
            onCommanderInventoryEvent: () => this.ScheduleCommanderInventoryEvent(),
            withBatchBuildSync: (fn) => this.withBatchBuildSync(fn),
        });

        this.damageHub.InstallFilter({
            isCombatActive: () => this.phase === "COMBAT",
            getCommander: () => (this.IsCommanderReady() ? this.commanderHero : undefined),
            tryCommanderAegis: (victim) => this.aegis.tryRevive(victim),
            getCommanderTalentFlags: () => this.bossRelics.GetKeystoneFlagsMask(),
            onLethalClamp: (victim) => {
                if (GC.isUnitInWraithDelay(victim)) return true;
                if (victim === this.commanderHero) {
                    if (this.aegis.onUnsavedDeath(victim)) return true;
                    SoA.setEntFlag(victim, UnitFlag.DEFEATED, true);
                    OmgArbiter.onOwnerDied(victim);
                    this.UnlockCameraTarget();
                    if (!victim.HasModifier(OtMod.modifier_ot_banished.name)) {
                        OtMod.modifier_ot_banished.apply(victim, victim, undefined, {});
                    }
                    if (this.phase === "COMBAT") {
                        this.ScheduleSquadWipeCheckImmediate();
                    }
                }
                return false;
            },
        });

        const mode = GameRules.GetGameModeEntity();
        mode.SetModifyGoldFilter((ev) => {
            const r = ev.reason_const;
            ev.gold = math.floor(ev.gold);
            if (
                r === ModifyGoldReason.PURCHASE_ITEM ||
                r === ModifyGoldReason.PURCHASE_CONSUMABLE ||
                r === ModifyGoldReason.SELL_ITEM ||
                r === ModifyGoldReason.CHEAT_COMMAND
            ) {
                return true;
            }
            if (
                r === ModifyGoldReason.ABILITY_GOLD &&
                ev.player_id_const === GC.PLAYER_ID &&
                ev.gold > 0 &&
                !this.inAbilityGoldCredit
            ) {
                this.inAbilityGoldCredit = true;
                this.GrantAbilityGoldWithRoundCap(ev.gold);
                this.inAbilityGoldCredit = false;
                ev.gold = 0;
                return false;
            }
            ev.gold = 0;
            return false;
        }, this);

        mode.SetModifyExperienceFilter((ev) => {
            if (
                this.inForgeXpGrant === true &&
                this.IsCommanderReady() &&
                ev.hero_entindex_const === this.commanderHero!.entindex() &&
                ev.experience > 0
            ) {
                return true;
            }
            ev.experience = 0;
            return false;
        }, this);

        mode.SetModifierGainedFilter((ev) => {
            if (SCRIPTED_ITEM_INTRINSICS[ev.name_const] === true) return false;
            if (IceBlast.ICE_BLAST_MOD_NAMES[ev.name_const] === true) {
                const dur = ev.duration ?? 0;
                IceBlast.markIceBlastActive(GameRules.GetGameTime() + (dur > 0 ? dur + 0.5 : 30));
            }
            FurArmyGuard.onModifierGainedFilter(this, ev);
            if (!OmgArbiter.hasModifierFilterDrivers && !OmgArbiter.inSyntheticCast) {
                return true;
            }
            const casterIdx = (ev.entindex_caster_const ?? -1) as number;
            if (
                casterIdx <= 0 ||
                (casterIdx !== OmgArbiter.commanderEntIdx &&
                    !OmgArbiter.hasCloneDrivers &&
                    !OmgArbiter.isProxyEntityIndex(casterIdx) &&
                    ((SoA.UnitStateSoA.flags[casterIdx] ?? 0) & UnitFlag.IS_COMMANDER) === 0)
            ) {
                return true;
            }
            return OmgArbiter.onModifierGainedFilter(ev);
        }, this);

        mode.SetTrackingProjectileFilter((ev) => {
            if (this.phase === "COMBAT") {
                IausCore.onTrackingProjectileObserved(ev);
            }
            if (!OmgArbiter.inSyntheticCast) return true;
            const srcIdx = (ev.entindex_source_const ?? -1) as number;
            if (srcIdx > 0 && srcIdx !== OmgArbiter.commanderEntIdx && !OmgArbiter.isProxyEntityIndex(srcIdx)) {
                const srcEnt = EntIndexToHScript(srcIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
                if (srcEnt !== undefined && !srcEnt.IsNull() && srcEnt.IsIllusion()) {
                    return false;
                }
            }
            return true;
        }, this);

        const gCast = globalThis as { __otOmgCastListenersInstalled?: boolean };
        if (gCast.__otOmgCastListenersInstalled !== true) {
            gCast.__otOmgCastListenersInstalled = true;
            ListenToGameEvent(
                "dota_player_begin_cast",
                (ev) => {
                    const inst = GameRules.OutworldTavern;
                    if (inst !== undefined) inst.DispatchEngineEvent(8, ev);
                },
                undefined,
            );
        }
    }

    public MarkNetDirty(mask: number): void {
        this.netDirtyMask = this.netDirtyMask | mask;
    }

    public SendHudErrorToast(message: string): void {
        CustomGameEventManager.Send_ServerToAllClients(
            "dota_hud_error_message" as never,
            { reason: 80, message } as never,
        );
        EmitGlobalSound("General.CastFail_InvalidTarget_Hero");
    }

    public SyncEngineGoldDisplay(): void {
        if (!PlayerResource.IsValidPlayerID(GC.PLAYER_ID)) return;
        const engGold = Numeric.projectGold(this.gold);
        const cmdReady = this.IsCommanderReady();
        if (cmdReady) {
            const plr = PlayerResource.GetPlayer(GC.PLAYER_ID);
            if (plr !== undefined && !plr.IsNull() && plr.GetAssignedHero() !== this.commanderHero) {
                plr.SetAssignedHeroEntity(this.commanderHero!);
            }
            this.commanderHero!.SetGold(0, false);
            this.commanderHero!.SetGold(engGold, true);
        }
        PlayerResource.SetGold(GC.PLAYER_ID, engGold, true);
        PlayerResource.SetGold(GC.PLAYER_ID, 0, false);
        const readBack = PlayerResource.GetGold(GC.PLAYER_ID);
        this.lastSyncedEngineGold = readBack;
        if (cmdReady && (readBack === engGold || engGold === 0)) {
            this.goldInitializedOnPlayer = true;
        }
    }

    public SetUnifiedGold(amount: number): void {
        if (amount !== amount || math.abs(amount) === math.huge) error("Invalid Tavern gold amount");
        this.gold = math.max(0, math.floor(amount));
        this.SyncEngineGoldDisplay();
    }

    public AddUnifiedGold(delta: number): void {
        this.PullEngineGoldDelta();
        this.SetUnifiedGold(this.gold + math.floor(delta));
    }

    public TrySpendUnifiedGold(cost: number): boolean {
        this.PullEngineGoldDelta();
        if (cost !== cost || cost < 0 || cost === math.huge) return false;
        const c = math.floor(cost);
        if (this.gold < c) return false;
        this.SetUnifiedGold(this.gold - c);
        return true;
    }

    public PullEngineGoldDelta(): void {
        if (!this.goldInitializedOnPlayer || !PlayerResource.IsValidPlayerID(GC.PLAYER_ID)) return;
        const curEng = PlayerResource.GetGold(GC.PLAYER_ID);
        const delta = curEng - this.lastSyncedEngineGold;
        if (delta !== 0) {
            if (delta < 0 && this.phase === "COMBAT") {
                this.SyncEngineGoldDisplay();
                return;
            }
            if (curEng === 0 && delta < -BALANCE.economy.heroSwapLossThreshold && !this.IsCommanderReady()) {
                this.SyncEngineGoldDisplay();
                return;
            }
            if (delta < 0 && this.inventory.HasPendingShopPurchase()) {
                this.inventory.RecordPendingPurchaseDebit(-delta);
            }
            this.SetUnifiedGold(this.gold + delta);
        } else if (curEng !== Numeric.projectGold(this.gold)) {
            this.SyncEngineGoldDisplay();
        }
    }

    public GrantAbilityGoldWithRoundCap(rawAmount: number, overheadTarget?: CDOTA_BaseNPC): number {
        if (this.phase !== "COMBAT") return 0;
        const amount = math.floor(rawAmount);
        if (amount <= 0) return 0;
        if (this.abilityGoldEarnedRound !== this.round) {
            this.abilityGoldEarnedRound = this.round;
            this.abilityGoldEarnedThisRound = 0;
        }
        const remaining = BALANCE.economy.abilityGoldCap - this.abilityGoldEarnedThisRound;
        if (remaining <= 0) return 0;
        const grant = math.min(remaining, amount);
        if (grant <= 0) return 0;
        this.abilityGoldEarnedThisRound += grant;
        this.AddUnifiedGold(grant);
        this.MarkNetDirty(GC.NET_STATE);
        const targetEnt =
            overheadTarget !== undefined && !overheadTarget.IsNull()
                ? overheadTarget
                : this.IsCommanderReady()
                  ? this.commanderHero
                  : undefined;
        if (targetEnt !== undefined && !targetEnt.IsNull()) {
            Overhead.showAmount(targetEnt, "gold", grant);
        }
        return grant;
    }

    public ReconcileGold(): boolean {
        const prev = this.gold;
        if (!this.goldInitializedOnPlayer) {
            if (this.IsCommanderReady() && PlayerResource.IsValidPlayerID(GC.PLAYER_ID)) {
                this.SyncEngineGoldDisplay();
            }
        } else {
            this.PullEngineGoldDelta();
        }
        return this.gold !== prev;
    }

    public EnsureCommanderBaselineXp(): void {
        if (!this.IsCommanderReady()) return;
        const cmd = this.commanderHero!;
        const lv = math.max(1, math.min(30, cmd.GetLevel()));
        const reqXp = BALANCE.bodyForge.customHeroXpTable[lv - 1];
        const curXp = cmd.GetCurrentXP();
        if (curXp < reqXp) {
            this.inForgeXpGrant = true;
            cmd.AddExperience(reqXp - curXp, ModifyXpReason.UNSPECIFIED, false, true, 0);
            this.inForgeXpGrant = false;
        }
    }

    public SyncCommanderPostForgeLevelUp(skipModifierRefresh = false): void {
        if (!this.IsCommanderReady()) return;
        this.omg.SyncCommanderProgression(this.commanderHero);
        Dresser.reassertDressedHeroVisuals(this.commanderHero);
        if (!skipModifierRefresh) {
            CombatFlow.RefreshCommanderModifiers(this);
            this.RefillAllAlliesVitality();
            this.ScheduleVitalitySettlePass();
        }
        this.MarkNetDirty(GC.NET_STATE | GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_BODY_FORGE);
    }

    public GrantCommanderForgeXp(xpAmount: number, deferProgressionSync = false): boolean {
        if (!this.IsCommanderReady()) return false;
        this.EnsureCommanderBaselineXp();
        const cmd = this.commanderHero!;
        const prevLv = cmd.GetLevel();
        if (prevLv >= 30) return false;
        const maxXp = BALANCE.bodyForge.customHeroXpTable[29];
        const grant = math.min(math.max(0, math.floor(xpAmount)), math.max(0, maxXp - cmd.GetCurrentXP()));
        if (grant <= 0) return false;
        this.inForgeXpGrant = true;
        cmd.AddExperience(grant, ModifyXpReason.UNSPECIFIED, false, true, 0);
        this.inForgeXpGrant = false;
        const leveled = cmd.GetLevel() > prevLv;
        if (leveled) {
            RpgStats.syncCommanderRpgLevelAttributes(cmd, this.selectedRpgAlloc, cmd.GetLevel());
            if (!deferProgressionSync) {
                this.SyncCommanderPostForgeLevelUp();
            }
        }
        this.MarkNetDirty(GC.NET_STATE | GC.NET_BODY_FORGE);
        return leveled;
    }

    public RunCommanderInventoryEventThink(): number | undefined {
        if (this.inBindCommanderHero) return 0.03;
        this.cmdInvEventPending = false;
        if (!this.pendingInventoryReconcile) return undefined;
        this.pendingInventoryReconcile = false;
        if (this.IsCommanderReady()) {
            const pakSync = (globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void }).__otSyncPakItemHooks;
            if (pakSync !== undefined) pakSync(this.commanderHero!);
        }
        if (this.phase !== "COMBAT") {
            this.PullEngineGoldDelta();
            if (this.IsCommanderReady()) {
                this.omg.SyncCommanderProgression(this.commanderHero);
            }
            CombatFlow.RefreshCommanderModifiers(this);
            this.ScheduleVitalitySettlePass();
            this.MarkNetDirty(GC.NET_STATE | GC.NET_OMG | GC.NET_OMG_UPGRADES | GC.NET_TIMEWARP | GC.NET_BODY_FORGE);
            NetDoors.FlushNetTables(this);
        } else {
            CombatFlow.RefreshCommanderModifiers(this);
            this.MarkNetDirty(GC.NET_BODY_FORGE);
        }
        return undefined;
    }

    public ScheduleCommanderInventoryEvent(): void {
        this.pendingInventoryReconcile = true;
        if (this.inBindCommanderHero || this.cmdInvEventPending) return;
        const mode = GameRules.GetGameModeEntity();
        if (mode === undefined || mode.IsNull()) return;
        this.cmdInvEventPending = true;
        mode.SetContextThink("OtCmdInvEventCoalesce", this.cmdInvEventThinkCb, 0.03);
    }

    public LockCameraToCommander(): void {
        if (this.manualCommanderControl) {
            this.UnlockCameraTarget();
            return;
        }
        if (
            PlayerResource.IsValidPlayerID(GC.PLAYER_ID) &&
            this.IsCommanderReady() &&
            CombatFlow.IsCommanderFightingAlive(this)
        ) {
            PlayerResource.SetCameraTarget(GC.PLAYER_ID, this.commanderHero);
        }
    }

    public UnlockCameraTarget(): void {
        if (PlayerResource.IsValidPlayerID(GC.PLAYER_ID)) {
            PlayerResource.SetCameraTarget(GC.PLAYER_ID, undefined);
        }
    }

    public SyncCameraLockForPhase(): void {
        if (this.phase === "COMBAT") {
            this.LockCameraToCommander();
        } else {
            this.UnlockCameraTarget();
        }
    }

    public SyncUnitFullVitalityOnce(unit: CDOTA_BaseNPC | undefined): void {
        if (unit === undefined || unit.IsNull() || !unit.IsAlive()) return;
        if (unit.IsHero()) {
            (unit as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
        }
        unit.SetHealth(math.max(1, unit.GetMaxHealth()));
        SoA.clearUnitDamageCarry(SoA.uEntIdx(unit));
        const maxMp = unit.GetMaxMana();
        if (maxMp > 0) unit.SetMana(maxMp);
    }

    public RefillAllAlliesVitality(): void {
        if (this.IsCommanderReady()) {
            this.SyncUnitFullVitalityOnce(this.commanderHero);
        }
    }

    public RunVitalitySettleThink(): undefined {
        this.vitalitySettlePending = false;
        if (this.phase !== "COMBAT") {
            this.RefillAllAlliesVitality();
            this.MarkNetDirty(GC.NET_STATE);
            NetDoors.FlushNetTables(this);
        }
        return undefined;
    }

    public ScheduleVitalitySettlePass(): void {
        if (this.vitalitySettlePending) return;
        this.vitalitySettlePending = true;
        GameRules.GetGameModeEntity().SetContextThink("OtVitalitySettle", this.vitalitySettleThinkCb, 0.03);
    }

    public ClearOverlayBossBar(): void {
        this.activeActBoss = undefined;
        GameRules.SetOverlayHealthBarUnit(undefined as unknown as CDOTA_BaseNPC, 0);
    }

    public pushCombatExtraUnique(u: CDOTA_BaseNPC): void {
        for (let i = 0; i < this.spawnedCombatExtras.length; i++) {
            if (this.spawnedCombatExtras[i] === u) return;
        }
        this.spawnedCombatExtras.push(u);
    }

    public pushSpawnedEnemyUnique(u: CDOTA_BaseNPC): void {
        let inLive = false;
        for (let i = 0; i < this.spawnedEnemies.length; i++) {
            if (this.spawnedEnemies[i] === u) {
                inLive = true;
                break;
            }
        }
        if (!inLive) this.spawnedEnemies.push(u);
        for (let i = 0; i < this.roundSpawnedEnemiesAll.length; i++) {
            if (this.roundSpawnedEnemiesAll[i] === u) return;
        }
        this.roundSpawnedEnemiesAll.push(u);
    }

    private scheduleBadguyReincarnationVerify(
        killed: CDOTA_BaseNPC,
        ev: EntityKilledEvent,
        killedIdx: number,
        delaySec = 0.20,
    ): void {
        const expectedMountSeq = this.combatMountSeq;
        const expectedDeathAt = killedIdx >= 0 ? (SoA.UnitStateSoA.lastDeathFrameTime[killedIdx] ?? 0) : 0;
        const hardDeadline = GameRules.GetGameTime() + 10.0;
        const playerCredit = Bounty.isPlayerAttributedKill(ev, killedIdx, killed);
        const capturedEv: EntityKilledEvent = {
            entindex_killed: ev.entindex_killed,
            entindex_attacker: ev.entindex_attacker,
            entindex_inflictor: ev.entindex_inflictor,
            damagebits: ev.damagebits,
        };
        const thinkName = `OtReincVerify_${killedIdx}_${math.floor(GameRules.GetGameTime() * 100)}`;
        GameRules.GetGameModeEntity().SetContextThink(
            thinkName,
            () => {
                if (
                    expectedMountSeq !== this.combatMountSeq ||
                    killed.IsNull() ||
                    killed.IsAlive() ||
                    (killedIdx >= 0 &&
                        expectedDeathAt > 0 &&
                        (SoA.UnitStateSoA.lastDeathFrameTime[killedIdx] ?? 0) !== expectedDeathAt)
                ) {
                    return undefined;
                }
                if (GC.isHeroReincarnating(killed) && GameRules.GetGameTime() < hardDeadline) {
                    return 0.50;
                }
                Relics.releaseBossRelics(killed);
                this.killBounty.OnEntityKilled(capturedEv, killed, playerCredit);
                (killed as CDOTA_BaseNPC_Hero).SetRespawnsDisabled(true);
                (killed as CDOTA_BaseNPC_Hero).SetTimeUntilRespawn(9999.0);
                OmgArbiter.onOwnerDied(killed);
                Lifecycle.purgeOwnedTransientSummons(killed);
                this.enqueueCorpseCleanup(killed, 1.0);
                if (this.phase === "COMBAT") {
                    this.ScheduleSquadWipeCheckImmediate();
                }
                return undefined;
            },
            delaySec,
        );
    }

    private scheduleCommanderReincarnationVerify(killed: CDOTA_BaseNPC, ev: EntityKilledEvent): void {
        const expectedMountSeq = this.combatMountSeq;
        const attackerIdx = ev.entindex_attacker;
        const originalAttacker =
            attackerIdx !== undefined && (attackerIdx as number) > 0
                ? (EntIndexToHScript(attackerIdx) as CDOTA_BaseNPC | undefined)
                : undefined;
        GameRules.GetGameModeEntity().SetContextThink(
            "OtCmdReincVerify",
            () => {
                if (
                    expectedMountSeq !== this.combatMountSeq ||
                    killed !== this.commanderHero ||
                    killed.IsNull() ||
                    killed.IsAlive() ||
                    killed.IsReincarnating() ||
                    !GC.isCombatActive() ||
                    this.phase !== "COMBAT"
                ) {
                    return undefined;
                }
                if (this.aegis.onUnsavedDeath(killed)) return undefined;
                Relics.releaseBossRelics(killed);
                const attacker =
                    originalAttacker !== undefined && !originalAttacker.IsNull() ? originalAttacker : undefined;
                if (!SoA.hasEntFlag(killed, UnitFlag.DEFEATED)) {
                    SoA.setEntFlag(killed, UnitFlag.DEFEATED, true);
                    OmgArbiter.onOwnerDied(killed);
                    this.UnlockCameraTarget();
                    if (!killed.HasModifier(OtMod.modifier_ot_banished.name)) {
                        OtMod.modifier_ot_banished.apply(killed, killed, undefined, {});
                    }
                    Lifecycle.notifyPersistentUnitBanished(killed, attacker);
                }
                (killed as CDOTA_BaseNPC_Hero).SetTimeUntilRespawn(9999.0);
                this.ScheduleSquadWipeCheckImmediate();
                return undefined;
            },
            0.20,
        );
    }

    public OnEntityKilled(ev: EntityKilledEvent): void {
        const deadIdx = ev.entindex_killed as number;
        NetDoors.forgetEffects(deadIdx);
        SoA.UnitStateSoA.healCredits[deadIdx] = undefined;
        SoA.clearUnitDamageCarry(deadIdx);

        if (SoA.hasUnitFlag2(deadIdx, UnitFlag2.SPIRIT_BEAR)) {
            const pair = SoA.UnitStateSoA.spiritBears[SoA.UnitStateSoA.summonOwnerEntIdx[deadIdx]];
            if (pair !== undefined && pair.body === EntIndexToHScript(ev.entindex_killed)) pair.release();
            return;
        }
        const bear = SoA.UnitStateSoA.spiritBears[deadIdx];
        if (bear !== undefined && bear.owner === EntIndexToHScript(ev.entindex_killed)) bear.release();

        if (!GC.isCombatActive() || this.phase !== "COMBAT") return;

        const killed = EntIndexToHScript(ev.entindex_killed) as CDOTA_BaseNPC | undefined;
        if (killed === undefined || killed.IsNull()) return;
        if (GC.isUnitInWraithDelay(killed)) return;

        const killedSoaIdx = SoA.uEntIdx(killed);
        if (killedSoaIdx >= 0) {
            SoA.UnitStateSoA.lastDeathFrameTime[killedSoaIdx] = GameRules.GetGameTime();
        }
        if (OmgArbiter.hasActiveDrivers()) {
            OmgArbiter.onEntityKilled(ev, killed);
        }

        if (GC.isHeroReincarnating(killed)) {
            if (killed.IsRealHero() && killed.GetTeamNumber() === DotaTeam.BADGUYS) {
                this.scheduleBadguyReincarnationVerify(killed, ev, killedSoaIdx, killed.IsReincarnating() ? 0.50 : 0.20);
            } else if (killed === this.commanderHero && !killed.IsReincarnating()) {
                this.scheduleCommanderReincarnationVerify(killed, ev);
            }
            return;
        }

        if (killed === this.commanderHero && (killed.IsAlive() || this.aegis.onUnsavedDeath(killed))) {
            return;
        }

        ItemAmbientVfx.suspendUnitItemAmbientVfxOnDeath(killedSoaIdx, killed, true, true);
        if (SoA.UnitStateSoA.relicBindings[killedSoaIdx] !== undefined) {
            Relics.releaseBossRelics(killed);
        }
        this.killBounty.OnEntityKilled(ev, killed);

        const bossBody = Rotation.findBossBody(this.bossAttempt, this.combatMountSeq, killed);
        if (bossBody !== undefined) {
            bossBody.defeated = true;
        }

        if (killed === this.commanderHero || killed.IsRealHero()) {
            if (killed.GetTeamNumber() === DotaTeam.BADGUYS) {
                (killed as CDOTA_BaseNPC_Hero).SetRespawnsDisabled(true);
                (killed as CDOTA_BaseNPC_Hero).SetTimeUntilRespawn(9999.0);
                OmgArbiter.onOwnerDied(killed);
                Lifecycle.purgeOwnedTransientSummons(killed);
                this.enqueueCorpseCleanup(killed, 1.0);
                this.ScheduleSquadWipeCheckImmediate();
                return;
            }
            if (
                !killed.IsIllusion() &&
                !killed.IsClone() &&
                !killed.IsTempestDouble() &&
                killed === this.commanderHero
            ) {
                const attacker =
                    ev.entindex_attacker !== undefined && (ev.entindex_attacker as number) > 0
                        ? (EntIndexToHScript(ev.entindex_attacker) as CDOTA_BaseNPC | undefined)
                        : undefined;
                if (!SoA.hasEntFlag(killed, UnitFlag.DEFEATED)) {
                    SoA.setEntFlag(killed, UnitFlag.DEFEATED, true);
                    OmgArbiter.onOwnerDied(killed);
                    this.UnlockCameraTarget();
                    if (!killed.HasModifier(OtMod.modifier_ot_banished.name)) {
                        OtMod.modifier_ot_banished.apply(killed, killed, undefined, {});
                    }
                    Lifecycle.notifyPersistentUnitBanished(killed, attacker);
                }
                (killed as CDOTA_BaseNPC_Hero).SetTimeUntilRespawn(9999.0);
                this.ScheduleSquadWipeCheckImmediate();
            }
            return;
        }

        if (
            SoA.hasEntFlag(killed, UnitFlag.PERSISTENT | UnitFlag.IS_COMMANDER | UnitFlag.OMG_PROXY) ||
            SoA.isEngineManagedHelperUnit(killed, true)
        ) {
            return;
        }

        if (killed === this.activeActBoss || bossBody !== undefined) {
            Lifecycle.purgeOwnedTransientSummons(killed);
            this.enqueueCorpseCleanup(killed, 1.2);
            this.ScheduleSquadWipeCheckImmediate();
            return;
        }
        if (killed.IsHero()) {
            Lifecycle.purgeOwnedTransientSummons(killed);
            if (killed.GetTeamNumber() === DotaTeam.BADGUYS) {
                this.enqueueCorpseCleanup(killed, 1.0);
                this.ScheduleSquadWipeCheckImmediate();
            }
            return;
        }

        killed.SetUnitCanRespawn(true);
        Lifecycle.purgeOwnedTransientSummons(killed);
        this.enqueueCorpseCleanup(killed, 1.0);
        if (killed.GetTeamNumber() === DotaTeam.BADGUYS) {
            this.ScheduleSquadWipeCheckImmediate();
        }
    }

    private enqueueCorpseCleanup(killed: CDOTA_BaseNPC, delaySec = 1.0): void {
        if (killed.IsNull()) return;
        for (let i = 0; i < this.corpseEnts.length; i++) {
            if (this.corpseEnts[i] === killed) return;
        }
        this.corpseEnts.push(killed);
        this.corpseIdxs.push(SoA.uEntIdx(killed));
        this.corpseDueAt.push(GameRules.GetGameTime() + delaySec);
    }

    private drainPendingCorpseCleanup(now: number): void {
        const ents = this.corpseEnts;
        const len = ents.length;
        if (len === 0) return;
        const idxs = this.corpseIdxs;
        const dues = this.corpseDueAt;
        let w = 0;
        let dueBatch: CDOTA_BaseNPC[] | undefined;
        for (let i = 0; i < len; i++) {
            const due = dues[i];
            if (now < due) {
                ents[w] = ents[i];
                idxs[w] = idxs[i];
                dues[w] = due;
                w += 1;
                continue;
            }
            const killed = ents[i];
            const killedIdx = idxs[i];
            if (killed !== undefined && !killed.IsNull()) {
                if (!killed.IsAlive() && !GC.isHeroReincarnating(killed)) {
                    Lifecycle.cleanupDeadCorpseVisuals(killed);
                    const keepHandle = killed.IsHero() || killed === this.activeActBoss;
                    if (!keepHandle) {
                        if (dueBatch === undefined) dueBatch = [killed];
                        else dueBatch.push(killed);
                    }
                }
            } else if (killedIdx >= 0) {
                const cur = killedIdx > 0 ? EntIndexToHScript(killedIdx as EntityIndex) : undefined;
                if (cur === undefined || cur.IsNull()) {
                    SoA.resetUnitSlot(killedIdx);
                }
            }
        }
        for (let i = len - 1; i >= w; i--) {
            ents.pop();
            idxs.pop();
            dues.pop();
        }
        if (dueBatch !== undefined) {
            Lifecycle.safeRemoveEntitiesBatch(dueBatch);
        }
    }

    public RunSquadWipeImmediateThink(): undefined {
        const seq = this.wipeCheckPendingMountSeq;
        this.wipeCheckPendingMountSeq = -1;
        if (seq >= 0) {
            CombatFlow.CheckSquadWipeImmediate(this, seq);
        }
        return undefined;
    }

    public ScheduleSquadWipeCheckImmediate(): void {
        const expectedMountSeq = this.combatMountSeq;
        if (this.wipeCheckPendingMountSeq === expectedMountSeq) return;
        this.wipeCheckPendingMountSeq = expectedMountSeq;
        GameRules.GetGameModeEntity().SetContextThink("OtSquadWipeImmediateCheck", this.squadWipeCheckThinkCb, 0.03);
    }

    public withBatchBuildSync<T>(fn: () => T, committed?: (result: T) => boolean): T {
        const depth = this.batchBuildSyncDepth;
        const refresh = this.batchBuildSyncPending;
        const flush = this.batchFlushPending;
        this.batchBuildSyncDepth = depth + 1;
        let res: T;
        try {
            res = fn();
            if (committed !== undefined && !committed(res)) {
                this.batchBuildSyncDepth = depth;
                this.batchBuildSyncPending = refresh;
                this.batchFlushPending = flush;
                return res;
            }
        } catch (reason) {
            this.batchBuildSyncDepth = depth;
            this.batchBuildSyncPending = refresh;
            this.batchFlushPending = flush;
            throw reason;
        }
        this.batchBuildSyncDepth = depth;
        if (this.batchBuildSyncDepth === 0 && this.batchBuildSyncPending) {
            this.batchBuildSyncPending = false;
            CombatFlow.RefreshCommanderModifiers(this);
        }
        if (this.batchBuildSyncDepth === 0 && this.batchFlushPending) {
            this.batchFlushPending = false;
            NetDoors.FlushNetTables(this);
        }
        return res;
    }

    public stepMainThinkBody(): void {
        const traceOn = PerfTrace.perfTraceEnabled;
        const t0 = traceOn ? PerfTrace.perfNowMs() : 0;

        if (
            !this.IsCommanderReady() &&
            !this.inSelectCommanderHero &&
            !this.inBindCommanderHero &&
            GameRules.State_Get() >= GameState.PRE_GAME
        ) {
            const h = PlayerResource.GetSelectedHeroEntity(GC.PLAYER_ID);
            if (h !== undefined && !h.IsNull()) {
                CmdLife.BindCommanderHero(this, h);
            }
        }

        const now = GameRules.GetGameTime();
        this.drainPendingCorpseCleanup(now);
        Lifecycle.drainDeferredRemovals();
        this.omg.StepDeferredAbilityGC();

        if (this.phase === "COMBAT") {
            CombatFlow.StepCombatTick(this);
        } else {
            const goldChanged = this.ReconcileGold();
            if (this.pendingInventoryReconcile && !this.cmdInvEventPending && !this.inBindCommanderHero) {
                this.RunCommanderInventoryEventThink();
            } else if (goldChanged) {
                this.MarkNetDirty(GC.NET_STATE | GC.NET_BODY_FORGE);
            }
        }

        if (this.damageHub.HasPendingStats() && now - this.lastStatsPushTime >= GC.STATS_PUSH_INTERVAL) {
            this.MarkNetDirty(GC.NET_STATS);
        }
        NetDoors.FlushNetTables(this);

        if (traceOn) {
            PerfTrace.recordMainThink(PerfTrace.perfNowMs() - t0);
        }
        PerfTrace.stepPerfTraceEmit(now, this.phase === "COMBAT", SmallGrid.getActiveTransientFXCount());
    }

    public OnThink(): number {
        const [ok, err] = pcall(runMainThinkStep, this);
        if (!ok) {
            const now = GameRules.GetGameTime();
            const msg = tostring(err);
            if (msg !== this.mainThinkLastErrMsg || now - this.mainThinkLastErrAt >= 2.0) {
                this.mainThinkLastErrAt = now;
                this.mainThinkLastErrMsg = msg;
                Warning("[OT][MainThink] " + msg + "\n");
            }
        }
        return 0.25;
    }
}

function runMainThinkStep(this: void, gm: GameMode): void {
    gm.stepMainThinkBody();
}

declare global {
    interface CDOTAGameRules {
        OutworldTavern: GameMode;
    }
}
