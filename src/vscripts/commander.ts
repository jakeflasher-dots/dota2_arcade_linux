/**
 * Loaded by Activate in the server VM. Only a confirmed pick loads its model
 * carrier and birth kit. The same hero and build stay bound across mountains.
 */
import "./units/abilities/ot_olden_innates";
import "./units/abilities/ot_curated_innates";
import "./units/abilities/ot_overhaul_common";
import "./units/abilities/ot_overhaul_batch_a";
import "./units/abilities/ot_overhaul_batch_b";
import "./units/abilities/ot_overhaul_batch_c";
import "./units/abilities/ot_overhaul_batch_d";
import "./units/abilities/ot_overhaul_batch_e1";
import "./units/abilities/ot_overhaul_batch_e2";
import "./units/abilities/ot_overhaul_batch_f1";
import "./units/abilities/ot_overhaul_batch_f2";
import "./units/abilities/ot_overhaul_innates";
import "./units/abilities/ot_overhaul_phase4";
import "./units/abilities/ot_overhaul_bex";
import "./units/abilities/ot_overhaul_druid";
import "./units/abilities/ot_overhaul_slot_bake";
import "./units/abilities/ot_overhaul_redistributed";
import "./modifiers/ot_client_modifiers";
import "./modifiers/ot_mutator_status_modifiers";
import { registerRuntimeHost, setCombatActiveRaw, type CombatRuntimeHost } from "./core/combat_runtime_host";
import { CommanderBuildCommitter } from "./core/commander_build_commit";
import { CommanderInventory, syncCommanderSlot15TpOverride } from "./core/commander_inventory";
import { applyCommanderRpgBaseStats, resolveRpgComputedStats, sanitizeRpgAlloc } from "./core/commander_rpg_stats";
import { safeRemoveEntity, safeRemoveItem, syncLifecycleQueues } from "./core/entity_lifecycle";
import { HeroPrecacheQueue, resolveAbilityExtraPrecacheUnit } from "./core/hero_precache_queue";
import { publishTable } from "./core/numeric_text";
import { OmgLoadoutEngine } from "./core/omg_engine";
import { ensureFreshUnitSlot, hasEntFlag, setEntFlag, UnitFlag } from "./core/unit_state_soa";
import { BALANCE } from "./data/balance_generated";
import { COMMANDER_BY_UID } from "./data/commanders_generated";
import { SCRIPTED_ITEM_INTRINSICS } from "./data/items_server_generated";
import { resolveStrongIllusionPotencyFracs } from "./items/ot_timewarped_common";
import { syncCommanderHero } from "./omg/omg_arbiter";
import { isBossRelic } from "./shared/boss_relics";
import { ACTIVE_ITEM_SLOTS, TP_NEUTRAL_SLOT, isExcludedArmoryItem } from "./shared/equipment_slots";
import { ICE_BLAST_MOD_NAMES, markIceBlastActive } from "./shared/ice_blast";
import { NEUTRAL_SLOT_BY_ITEM } from "./shared/neutral_slots_generated";
import { numberText } from "./shared/number_wire";
import { RPG_ATTRIBUTES_GEN } from "./shared/rpg_attributes_generated";
import * as Dresser from "./units/unit_dresser";

const PLAYER: PlayerID = 0;
const queue = new HeroPrecacheQueue();
const loadout = new OmgLoadoutEngine();
const build = new CommanderBuildCommitter();
const inventory = new CommanderInventory();
const gearBySlot: Record<number, CDOTA_Item | undefined> = {};
let gearList = "";
let gearPending = false;
let tpOverridePending = false;
const enemies: readonly CDOTA_BaseNPC[] = [];
let selectedUid = "";
let allocation: OtRpgAllocWire | undefined;
let commander: CDOTA_BaseNPC_Hero | undefined;
let selection = 0;
let committing = false;
let usingComposite = false;
let upgradesRevision = 0;
let stats: ClimberStats | undefined;

function publishUpgrades(): void {
    const data = loadout.BuildUpgradesNetTable(++upgradesRevision);
    (globalThis as { __otServerOmgUpgradesSnap?: OtOmgUpgradesNetTable }).__otServerOmgUpgradesSnap = data;
    publishTable("ot_omg_upgrades", "commander", data);
}

// Keep the item handles server-side. The HUD needs only immutable names and
// physical slots, and a swap between identical items needs no new icon list.
function publishGear(hero: CDOTA_BaseNPC_Hero): void {
    let list = "";
    for (const slot of ACTIVE_ITEM_SLOTS) {
        const item = hero.GetItemInSlot(slot);
        gearBySlot[slot] = item;
        if (!item || item.IsNull()) continue;
        list += (list !== "" ? "," : "") + slot + ":" + item.GetAbilityName();
    }
    if (list === gearList) return;
    gearList = list;
    CustomNetTables.SetTableValue("lotus_route", "gear", { list });
}

function commitGear(hero: CDOTA_BaseNPC_Hero): void {
    loadout.SyncCommanderProgression(hero);
    commit(hero, false);
    publishGear(hero);
    if (stats) CustomNetTables.SetTableValue("lotus_route", "stats", stats);
}

// Native adds can announce several changes before the item has settled.
// Coalesce them once, then ignore any echoes of our own slot corrections.
function deferInventoryChange(hero: CDOTA_BaseNPC_Hero): void {
    if (gearPending || committing || hasEntFlag(hero, UnitFlag.ALLOW_ITEM_SYNC)) return;
    gearPending = true;
    hero.SetContextThink("LotusInventory", () => {
        gearPending = false;
        if (hero.IsNull() || hero !== commander || committing) return undefined;
        // Include stash and overflow here so an engine fallback placement is repaired.
        for (let slot = 0; slot <= 17; ++slot) {
            if (hero.GetItemInSlot(slot) === gearBySlot[slot]) continue;
            committing = true;
            inventory.ReconcileCommanderHero(hero);
            tpOverridePending = false;
            commitGear(hero);
            committing = false;
            break;
        }
        // A failed native insertion leaves the old inventory intact.
        if (tpOverridePending) {
            tpOverridePending = false;
            syncCommanderSlot15TpOverride();
        }
        return undefined;
    }, 0);
}

function configureInventory(mode: CDOTABaseGameMode, host: CombatRuntimeHost): void {
    // Scripted grants and consumed blessings can bypass native slot events.
    // Reconciliation and moves already commit once at their outer boundary.
    inventory.SetHooks({
        getCommander: () => host.getCommander(),
        getPhase: () => host.getPhase(),
        getGold: () => host.getGold(),
        addGold: (delta, reason) => {
            if (delta > 0) host.grantGold(delta, reason);
            else if (delta < 0) host.spendGold(-delta);
        },
        onInventoryChanged: () => {
            if (committing) return;
            const hero = host.getCommander();
            if (!hero) return;
            committing = true;
            commitGear(hero);
            committing = false;
        },
    });
    mode.SetModifierGainedFilter(
        ev => {
            const name = ev.name_const;
            if (
                name === "modifier_slark_essence_shift_permanent_buff" ||
                name === "modifier_item_swift_blink_buff" ||
                SCRIPTED_ITEM_INTRINSICS[name] === true
            ) {
                return false;
            }
            if (ICE_BLAST_MOD_NAMES[name] === true) {
                const dur = typeof ev.duration === "number" && ev.duration > 0 ? ev.duration : 17;
                markIceBlastActive(GameRules.GetGameTime() + dur + 1);
            }
            return true;
        },
        mode,
    );
    // The permanent spell-upgrade modifier supplies CAN_USE_BACKPACK_ITEMS
    // to both VMs for every Commander, including melee and ranged kits.
    mode.SetCustomBackpackSwapCooldown(0);
    mode.SetNeutralStashEnabled(false);
    mode.SetAllowNeutralItemDrops(false);
    if (typeof mode.SetGiveFreeTPOnDeath === "function") mode.SetGiveFreeTPOnDeath(false);
    syncCommanderSlot15TpOverride(mode);
    mode.SetItemAddedToInventoryFilter(event => {
        const item = EntIndexToHScript(event.item_entindex_const) as CDOTA_Item | undefined;
        if (!item || item.IsNull()) return false;
        const name = item.GetAbilityName();
        if (name === "item_tpscroll") {
            safeRemoveItem(item);
            return false;
        }
        const hero = commander;
        if (!hero || hero.IsNull() || event.inventory_parent_entindex_const !== hero.entindex()) return true;
        if (hasEntFlag(hero, UnitFlag.ALLOW_ITEM_SYNC)) return true;
        if (isExcludedArmoryItem(name) || isBossRelic(name)) return false;
        const assigned = NEUTRAL_SLOT_BY_ITEM[name];
        if (assigned !== undefined) {
            const held = hero.GetItemInSlot(assigned);
            if (held && !held.IsNull() && held !== item) return false;
            event.suggested_slot = assigned;
            if (assigned === TP_NEUTRAL_SLOT) {
                tpOverridePending = true;
                mode.SetTPScrollSlotItemOverride(name);
            }
        }
        deferInventoryChange(hero);
        return true;
    }, mode);
    ListenToGameEvent("dota_inventory_item_added", ev => {
        const hero = commander;
        if (hero && !hero.IsNull() && ev.inventory_parent_entindex === hero.entindex()) deferInventoryChange(hero);
    }, undefined);
    ListenToGameEvent("dota_inventory_changed", () => {
        const hero = commander;
        if (gearList !== "" && hero && !hero.IsNull()) deferInventoryChange(hero);
    }, undefined);
}

/** Route orders may only rearrange items already on this Commander. */
export function moveItem(this: void, hero: CDOTA_BaseNPC_Hero, itemEntityIndex: number, slot: number): void {
    if (!IsServer() || committing || hero !== commander || hero.IsNull() || typeof slot !== "number" || slot !== math.floor(slot)) return;
    for (const src of ACTIVE_ITEM_SLOTS) {
        const item = hero.GetItemInSlot(src);
        if (!item || item.IsNull() || item.entindex() !== itemEntityIndex) continue;
        committing = true;
        if (inventory.MoveSlot(src, slot)) commitGear(hero);
        committing = false;
        return;
    }
}

export function initialize(
    this: void,
    home: (this: void) => Vector,
    act: (this: void) => number,
    round: (this: void) => number,
): void {
    if (!IsServer()) return;
    syncLifecycleQueues();
    setCombatActiveRaw(false);
    // The trail owns movement. It has no arena, enemies or spendable economy.
    // Passive hooks can read the build without starting the Tavern match shell.
    const host: CombatRuntimeHost = {
        playerID: PLAYER,
        runSeed: 0,
        isCombatActive: () => false,
        getPhase: () => "PREP",
        getCommander: () => commander && !commander.IsNull() ? commander : undefined,
        isCommanderReady: () => commander !== undefined && !commander.IsNull(),
        getSelectedCommanderUid: () => selectedUid,
        getSelectedRpgAlloc: () => allocation,
        getRound: () => round(),
        getAct: () => act(),
        getGold: () => 0,
        grantGold: () => {},
        spendGold: () => false,
        markNetDirty: () => {},
        sendToast: message => CustomGameEventManager.Send_ServerToAllClients(
            "dota_hud_error_message" as never, { reason: 80, message } as never,
        ),
        getPrecacheQueue: () => queue,
        getArenaCenter: () => home(),
        getHomeOrigin: () => home(),
        getSpawnedEnemies: () => enemies,
        getActiveBoss: () => undefined,
        isMirageDuelActive: () => false,
        isManualControl: () => true,
    };
    registerRuntimeHost(host);

    const mode = GameRules.GetGameModeEntity();
    configureInventory(mode, host);
    // The generated array is one-based in Lua. This registers cumulative
    // thresholds only. Neither travel nor reforging grants experience.
    const xp = BALANCE.bodyForge.customHeroXpTable;
    mode.SetUseCustomHeroLevels(true);
    mode.SetCustomHeroMaxLevel(xp.length);
    mode.SetCustomXPRequiredToReachNextLevel(xp);
    const rates = BALANCE.combat.derivedStats;
    mode.SetMaximumAttackSpeed(BALANCE.combat.numericRules.maximumAttackSpeed);
    mode.SetInnateMeleeDamageBlockPercent(BALANCE.combat.numericRules.innateMeleeBlockPct);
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
}

export function prepare(
    this: void,
    uid: string,
    alloc: OtRpgAllocWire | undefined,
    done: (this: void, ok: boolean) => void,
): void {
    const meta = COMMANDER_BY_UID[uid];
    if (!IsServer() || commander || !meta) {
        done(false);
        return;
    }
    const ticket = ++selection;
    const clean = sanitizeRpgAlloc(alloc, meta.heroNpc);
    // Load only the chosen hero, fitted outfit and Mirror scene.
    const units = [meta.skinCarrierNpc, meta.heroNpc, "npc_lotus_" + uid.toLowerCase()];
    const extra = resolveAbilityExtraPrecacheUnit(meta.heroNpc);
    if (extra !== undefined && extra !== "") units.push(extra);
    queue.EnsureUnitsReady(units, () => {
        if (ticket !== selection || commander) return;
        // The queue also releases callbacks on timeout. A retry must be able
        // to request that carrier again before a dummy hero can be bound.
        for (const npc of units) {
            if (!queue.IsHeroReady(npc)) {
                done(false);
                return;
            }
        }
        selectedUid = uid;
        allocation = clean;
        done(true);
    });
}

function commit(hero: CDOTA_BaseNPC_Hero, spawning: boolean): void {
    // The committer replaces invested sources and refreshes the two distinct
    // amplification records. Base stats and natural growth stay outside them.
    build.ApplyCommanderStats(hero);
    const hp = hero.GetMaxHealth();
    const mana = hero.GetMaxMana();
    if (spawning) {
        hero.SetHealth(math.max(1, hp));
        if (mana > 0) hero.SetMana(mana);
    }
    const growth = RPG_ATTRIBUTES_GEN.enabled ? resolveRpgComputedStats(hero.GetUnitName(), allocation) : undefined;
    // Tavern reads true attack damage. GetDamageMin/Max can both report zero
    // on selection. Show an explicitly labeled base if the average isn't ready.
    const average = hero.GetAverageTrueAttackDamage(undefined);
    const [direct, fromAttributes] = resolveStrongIllusionPotencyFracs(hero, hero, true, true);
    stats = {
        level: hero.GetLevel(),
        hp,
        mana,
        attackAvg: average,
        baseAttackMin: growth ? growth.baseAtkMin : hero.GetBaseDamageMin(),
        baseAttackMax: growth ? growth.baseAtkMax : hero.GetBaseDamageMax(),
        // The extra HUD fields belong to the same build snapshot. Scouting,
        // opening a book and advancing along the route never resample them.
        attackSpeed: hero.GetDisplayAttackSpeed(),
        attackInterval: hero.GetSecondsPerAttack(false),
        attackRange: hero.Script_GetAttackRange(),
        armor: hero.GetPhysicalArmorValue(false),
        magicResist: hero.Script_GetMagicalArmorValue(undefined as unknown as object) * 100,
        statusResist: hero.GetStatusResistance() * 100,
        evasion: hero.GetEvasion() * 100,
        cooldownReduction: build.GetCommanderHudCdrPct(hero),
        castRangeBonus: hero.GetCastRangeBonus(),
        hpRegen: hero.GetHealthRegen(),
        manaRegen: hero.GetManaRegen(),
        primary: hero.GetPrimaryAttribute(),
        speed: hero.GetMoveSpeedModifier(hero.GetBaseMoveSpeed(), false),
        str: hero.GetStrength(),
        agi: hero.GetAgility(),
        int: hero.GetIntellect(false),
        strGrowth: growth ? growth.strGrowth : hero.GetStrengthGain(),
        agiGrowth: growth ? growth.agiGrowth : hero.GetAgilityGain(),
        intGrowth: growth ? growth.intGrowth : hero.GetIntellectGain(),
        // The live caster modifier already contains the ledger's contribution.
        spellAmp: hero.GetSpellAmplification(false) * 100,
        // The two weights differ per item field. Preserve their precision in KV.
        directPotency: numberText(direct),
        attributePotency: numberText(fromAttributes),
    };
}

/** Recover a missed direct-launch assignment once, after normal spawning has finished. */
export function recover(this: void): void {
    if (!IsServer() || commander || GameRules.State_Get() !== GameState.GAME_IN_PROGRESS) return;
    const meta = COMMANDER_BY_UID[selectedUid];
    const player = PlayerResource.GetPlayer(PLAYER);
    if (!meta || !player || player.IsNull()) return;
    const current = PlayerResource.GetSelectedHeroEntity(PLAYER) ?? player.GetAssignedHero();
    if (current && !current.IsNull()) {
        if (current.GetUnitName() === meta.heroNpc) return;
        const fresh = PlayerResource.ReplaceHeroWith(PLAYER, meta.heroNpc, 0, 0);
        if (fresh && !fresh.IsNull() && current !== fresh && !current.IsNull()) safeRemoveEntity(current);
    } else {
        const fresh = CreateHeroForPlayer(meta.heroNpc, player);
        if (fresh && !fresh.IsNull()) player.SetAssignedHeroEntity(fresh);
    }
}

export function bind(this: void, hero: CDOTA_BaseNPC_Hero, outfit?: { model: string; scale: number }): void {
    if (!IsServer() || committing || commander || hero.IsNull()) return;
    const meta = COMMANDER_BY_UID[selectedUid];
    if (!meta || meta.heroNpc !== hero.GetUnitName()) return;
    committing = true;
    commander = hero;
    ensureFreshUnitSlot(hero);
    setEntFlag(hero, UnitFlag.IS_COMMANDER | UnitFlag.PERSISTENT | UnitFlag.SUPPRESS_NATIVE_WEARABLES, true);
    hero.SetControllableByPlayer(PLAYER, true);
    syncCommanderHero(hero);
    loadout.BindCommanderHero(hero, queue, selectedUid);
    const startLevel = BALANCE.bodyForge.startingCommanderLevel;
    if (hero.GetLevel() < startLevel) loadout.SyncCommanderProgression(hero, startLevel);
    loadout.SetUpgradesDirtyCallback(publishUpgrades);
    publishUpgrades();
    applyCommanderRpgBaseStats(hero, allocation);
    usingComposite = outfit !== undefined;
    if (outfit) {
        // A skinchanger import already combines the hero and all wearables.
        hero.SetOriginalModel(outfit.model);
        hero.SetModel(outfit.model);
        hero.SetModelScale(outfit.scale);
        Dresser.reassertUnitCollisionHull(hero);
        Dresser.scheduleForeignWearableSweeps(hero);
        setEntFlag(hero, UnitFlag.CMD_COSMETICS_APPLIED, true);
    } else {
        Dresser.dressCommanderHero(hero, true);
        Dresser.reassertDressedHeroVisuals(hero);
    }
    inventory.ReconcileCommanderHero(hero);
    commit(hero, true);
    publishGear(hero);
    committing = false;
}

/** Level and ability events can also be emitted by the birth kit itself. */
export function progress(this: void, hero: CDOTA_BaseNPC_Hero, learnedAbility?: string): boolean {
    if (!IsServer() || committing || hero !== commander || hero.IsNull()) return false;
    committing = true;
    if (learnedAbility !== undefined && learnedAbility !== "" && !loadout.GuardLearnedAutoOrInnateAbility(hero, learnedAbility)
        && learnedAbility === "tiny_grow" && !usingComposite) {
        Dresser.reassertDressedHeroVisuals(hero);
    }
    loadout.SyncCommanderProgression(hero);
    commit(hero, false);
    committing = false;
    return true;
}

export function snapshot(this: void, hero: CDOTA_BaseNPC_Hero): ClimberStats | undefined {
    return IsServer() && hero === commander && !hero.IsNull() ? stats : undefined;
}
