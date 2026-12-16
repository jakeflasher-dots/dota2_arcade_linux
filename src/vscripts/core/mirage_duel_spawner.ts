/**
 * Isolated Optional Mirage Commander Self-Duel Spawner (`core/mirage_duel_spawner.ts`).
 *
 * DISABLED BY DEFAULT (`BALANCE.combat.optionalMechanics.mirageDuelEnabled === false`).
 * When enabled, spawns a genuine `BADGUYS` `CDOTA_BaseNPC_Hero` reflection of the Main Commander
 * on the active Arena, mirroring cosmetics, inventory (`0..8, 15, 16`), permanent Blessings,
 * equipped Boss Relics, OMG kit, RPG base stats, and Body Forge affixes with Boss EHP scaling.
 *
 * Purged: Overthrow `R7/14/21/28` milestone doors, `MILESTONE_ROUNDS_GEN`, Bazaar free-prize stakes,
 * `trialScoreTiers`, `GameModeHost`, and `unit_roster_bridge` coupling.
 */

import { BALANCE } from "../data/balance_generated";
import { MIRAGE_RULES_GEN } from "../data/encounters_generated";
import { bindBossRelics } from "../items/ot_boss_relics";
import { commitBuildEffects, refreshCarrierCustomItemSpecials } from "../items/ot_timewarped_common";
import * as OtMod from "../modifiers/ot_modifiers";
import * as OmgMod from "../modifiers/ot_omg_modifiers";
import * as OmgArbiter from "../omg/omg_arbiter";
import type { ExternalUnitDriverSpec } from "../omg/omg_arbiter";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { isBossRelic, type BossRelic } from "../shared/boss_relics";
import { ITEM_ATTACH_ORDER, isExcludedArmoryItem } from "../shared/equipment_slots";
import * as Relic from "../shared/legacy_relics";
import { validateProjectedHealth } from "../shared/native_stat";
import * as EnemyDispenser from "../units/ai/enemy_item_dispenser";
import * as UnitAi from "../units/ai/unit_tactical_ai";
import { UnitEventHub } from "../units/combat_event_hub";
import { applyMirageVioletTintAndScale, dressSpawnedIllusionOrClone } from "../units/unit_dresser";
import { commitAttributeBonuses } from "./attribute_bonus_ledger";
import { isHeroReincarnating } from "./combat_runtime_host";
import * as RpgStats from "./commander_rpg_stats";
import { grantInnateZeroStatScepterAndShard } from "./omg_engine";
import { commitSpiritBearBuild, computeLogicalHeroMaxHp } from "./spirit_bear_stats";
import { freezeDeploymentAttrBasis } from "./temp_attr_ledger";
import * as SoA from "./unit_state_soa";
import { UnitFlag } from "./unit_state_soa";

export const MIRAGE_DUEL_DURATION_SEC = MIRAGE_RULES_GEN.durationSec;

const MIRAGE_BLESSING_MODIFIERS: readonly string[] = [
    "modifier_ot_moon_shard_blessing",
    "modifier_ot_tw_cheese_shield_blessing",
    "modifier_ot_tw_devils_bargain_blessing",
    "modifier_ot_tw_investor_blessing",
    "modifier_ot_tw_seed_of_growth_blessing",
];

export interface MirageDuelSpawnOptions {
    /** 0-based act index (`0..3`) indexing `MIRAGE_RULES_GEN.bossHpMultByAct`. */
    readonly actIdx?: number;
    readonly effectiveForgeStats?: Readonly<Record<string, number>>;
    readonly equippedRelics?: readonly BossRelic[];
    readonly rpgAlloc?: OtRpgAllocWire;
    readonly mirrorKit?: (mirage: CDOTA_BaseNPC_Hero) => { driverEntries: ExternalUnitDriverSpec[] };
    readonly registerDamageUnit?: (mirage: CDOTA_BaseNPC_Hero) => void;
    readonly onMirageSpawned?: (mirage: CDOTA_BaseNPC_Hero) => void;
}

export interface MirageDuelSpawnResult {
    readonly mirageBoss?: CDOTA_BaseNPC_Hero;
    readonly initialEnemyHp: number;
}

const SDefault = {
    activeMirageBoss: undefined as CDOTA_BaseNPC_Hero | undefined,
    mirageInitialMaxHp: 1,
    mirageUnitByIdx: {} as Record<number, true | undefined>,
};
const S = ((globalThis as { __otMirageDuelState?: typeof SDefault }).__otMirageDuelState ??= SDefault);
S.mirageUnitByIdx ??= {};

export function isMirageDuelEnabled(): boolean {
    return BALANCE.combat.optionalMechanics.mirageDuelEnabled === true;
}

export function isMirageUnit(entIdx: number): boolean {
    return S.mirageUnitByIdx[entIdx] === true;
}

function mirrorCommanderItemsAndBlessings(mirage: CDOTA_BaseNPC_Hero, cmd: CDOTA_BaseNPC_Hero): boolean {
    const mIdx = SoA.uEntIdx(mirage);
    if (mIdx < 0 || !mirage.HasInventory()) return false;
    const wasSyncing = SoA.hasUnitFlag(mIdx, UnitFlag.ALLOW_ITEM_SYNC);
    SoA.setUnitFlag(mIdx, UnitFlag.ALLOW_ITEM_SYNC);

    const copyMirroredItemState = (it: CDOTA_Item, src: CDOTA_Item): void => {
        const srcLv = src.GetLevel();
        if (srcLv > 1 && it.GetLevel() !== srcLv) it.SetLevel(srcLv);
        const chg = src.GetCurrentCharges();
        if (it.GetCurrentCharges() !== chg) it.SetCurrentCharges(chg);
        const secChg = src.GetSecondaryCharges();
        if (it.GetSecondaryCharges() !== secChg) it.SetSecondaryCharges(secChg);
        if (
            (getSafeBehaviorBits(src) & AbilityBehavior.TOGGLE) !== 0 &&
            typeof src.GetToggleState === "function" &&
            typeof it.GetToggleState === "function" &&
            src.GetToggleState() !== it.GetToggleState()
        ) {
            it.ToggleAbility();
        }
        it.EndCooldown();
    };

    for (const slot of ITEM_ATTACH_ORDER) {
        const src = cmd.GetItemInSlot(slot);
        if (!src || src.IsNull() || isExcludedArmoryItem(src.GetAbilityName()) || isBossRelic(src.GetAbilityName())) {
            continue;
        }
        const it =
            slot === 15 || slot === 16
                ? EnemyDispenser.addLockedNeutralOrTpSlotItem(mirage, src.GetAbilityName(), slot)
                : EnemyDispenser.addLockedActiveSlotItem(mirage, src.GetAbilityName(), slot);
        if (!it || it.IsNull() || mirage.GetItemInSlot(slot) !== it || it.GetAbilityName() !== src.GetAbilityName()) {
            if (!wasSyncing) SoA.clearUnitFlag(mIdx, UnitFlag.ALLOW_ITEM_SYNC);
            Warning(`[OT_MIRAGE] Cannot mirror ${src.GetAbilityName()} into slot ${slot}\n`);
            return false;
        }
        copyMirroredItemState(it, src);
    }

    if (!wasSyncing) SoA.clearUnitFlag(mIdx, UnitFlag.ALLOW_ITEM_SYNC);

    for (let i = 0; i < MIRAGE_BLESSING_MODIFIERS.length; i++) {
        const modName = MIRAGE_BLESSING_MODIFIERS[i];
        const srcMod = cmd.FindModifierByName(modName);
        if (srcMod === undefined || srcMod.IsNull()) continue;
        let dstMod = mirage.FindModifierByName(modName);
        if (dstMod === undefined || dstMod.IsNull()) {
            dstMod = mirage.AddNewModifier(mirage, undefined, modName, {});
        }
        if (!dstMod || dstMod.IsNull()) return false;
        if (modName !== "modifier_ot_tw_cheese_shield_blessing" && srcMod.GetStackCount() > 0) {
            dstMod.SetStackCount(srcMod.GetStackCount());
        }
    }

    (globalThis as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void }).__otSyncPakItemHooks?.(mirage);
    grantInnateZeroStatScepterAndShard(mirage);
    return true;
}

function applyMirageBodyForgeStats(
    unit: CDOTA_BaseNPC_Hero,
    eff: Readonly<Record<string, number>>,
    equippedRelics: readonly BossRelic[],
    hpMult: number,
    hpFloor: number,
): boolean {
    const uIdx = SoA.uEntIdx(unit);
    const val = (k: string): number => eff[k] ?? 0;

    const forgedHp = val("hp");
    const forgedMp = val("mp");
    const hpRegenFlat = val("hpRegen");
    const manaRegenFlat = val("manaRegen");
    const atkFlat = val("atk");
    const asFlat = val("asFlat");
    const armorVal = val("armor");
    const evasionVal = math.min(50, val("evasionPct"));
    const msFlat = val("msFlat");
    const msCapBonus = val("msMaxBonus");
    const aoeBonus = val("aoeBonus");
    const atkRange = val("atkRange");
    const castRangeBonus = val("castRange");
    const batAdjust = val("batReduction");
    const buffAmpPct = val("buffDurPct");
    const debuffAmpPct = val("debuffDurPct");
    const strBonus = val("str");
    const agiBonus = val("agi");
    const intBonus = val("int");

    const mp: OtMod.SquadStatParams = {
        hp: forgedHp,
        mp: forgedMp,
        hpPct: 0,
        hpRegenPct: 0,
        hpRegenFlat,
        manaRegenFlat,
        atk: atkFlat,
        as: asFlat,
        armor: armorVal,
        mr: 0,
        dr: 0,
        sp: 0,
        allDmgPct: 0,
        physBlock: 0,
        str: strBonus,
        agi: agiBonus,
        int: intBonus,
        atkRange,
        evasion: evasionVal,
        msFlat,
        msCapBonus,
        cdrPct: 0,
        manaRedPct: 0,
        aoeBonus,
        castRangeBonus,
        statusResPct: 0,
        batAdjust,
        buffAmpPct,
        debuffAmpPct,
    };

    if (uIdx >= 0) {
        SoA.UnitStateSoA.bonusHp[uIdx] = forgedHp;
        SoA.UnitStateSoA.bonusHpPct[uIdx] = 0;
        SoA.UnitStateSoA.bonusAtk[uIdx] = atkFlat;
        SoA.UnitStateSoA.bonusAs[uIdx] = asFlat;
        SoA.UnitStateSoA.bonusArmor[uIdx] = armorVal;
        SoA.UnitStateSoA.bonusMr[uIdx] = 0;
        SoA.UnitStateSoA.damageReducPct[uIdx] = 0;
        SoA.UnitStateSoA.spellAmpPct[uIdx] = 0;
        SoA.UnitStateSoA.forgedItemPotencyFrac[uIdx] = 0;
        SoA.UnitStateSoA.bonusAllDmgPct[uIdx] = 0;
        SoA.UnitStateSoA.bonusStr[uIdx] = strBonus;
        SoA.UnitStateSoA.bonusAgi[uIdx] = agiBonus;
        SoA.UnitStateSoA.bonusInt[uIdx] = intBonus;
        SoA.UnitStateSoA.bonusAtkRange[uIdx] = atkRange;
        SoA.UnitStateSoA.bonusEvasion[uIdx] = evasionVal;
        SoA.UnitStateSoA.forgedCleavePct[uIdx] = 0;
        SoA.UnitStateSoA.manaRechargeAmp[uIdx] = 1.0;
    }

    if (uIdx >= 0 && SoA.hasUnitFlag2(uIdx, SoA.UnitFlag2.MIRAGE_CLONE)) {
        commitAttributeBonuses(unit, strBonus, agiBonus, intBonus, true);
        const reflection = unit.FindModifierByName("modifier_ot_mirage_reflection_fx") as
            | OtMod.modifier_ot_mirage_reflection_fx
            | undefined;
        if (reflection && !reflection.IsNull()) {
            reflection.commitPotency(SoA.UnitStateSoA.attrItemPotencyFrac[uIdx]);
        }
    }

    OtMod.applySquadStats(unit, mp);
    if (equippedRelics.length > 0 && !bindBossRelics(unit, equippedRelics)) return false;
    refreshCarrierCustomItemSpecials(unit, -1, true);
    unit.CalculateStatBonus(true);

    const baseCurMaxHp = math.max(1, unit.GetMaxHealth());
    const squadMod = unit.FindModifierByName("modifier_ot_squad_stats") as OtMod.modifier_ot_squad_stats | undefined;
    const baseLogicalMaxHp = math.max(baseCurMaxHp, computeLogicalHeroMaxHp(unit, squadMod));
    const targetMaxHp = validateProjectedHealth(math.max(hpFloor, baseLogicalMaxHp * hpMult), "Mirage health");
    const multiplier = 1 + Relic.value(Relic.worn(unit, "giant_tread"), "maxHpPct") / 100;
    const extraFlatHp = math.max(0, (targetMaxHp - baseCurMaxHp) / multiplier);
    if (uIdx >= 0) SoA.UnitStateSoA.logicalMaxHp[uIdx] = targetMaxHp;
    if (extraFlatHp > 0) {
        mp.hp = forgedHp + extraFlatHp;
        if (uIdx >= 0) SoA.UnitStateSoA.bonusHp[uIdx] = mp.hp;
        OtMod.applySquadStats(unit, mp);
        unit.CalculateStatBonus(true);
    }

    if (
        !RpgStats.isZeroManaHero(unit.GetUnitName()) &&
        unit.GetMaxMana() < BALANCE.director.encounters.mirageManaMinimum
    ) {
        unit.SetMaxMana(BALANCE.director.encounters.mirageManaMinimum);
    }
    unit.SetHealth(unit.GetMaxHealth());
    unit.SetMana(unit.GetMaxMana());
    return true;
}

function resetUnitAbilityCooldowns(unit: CDOTA_BaseNPC): void {
    const cnt = unit.GetAbilityCount();
    for (let i = 0; i < cnt; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (ab !== undefined && !ab.IsNull()) {
            const abName = ab.GetAbilityName();
            if (abName === "undying_ceaseless_dirge" || abName === "bounty_hunter_cutpurse") continue;
            ab.EndCooldown();
            (ab as CDOTABaseAbility & { RefreshCharges?: () => void }).RefreshCharges?.();
        }
    }
}

function sanitizeMirageBadguyPassives(hero: CDOTA_BaseNPC_Hero): void {
    const dirge = hero.FindAbilityByName("undying_ceaseless_dirge");
    if (dirge !== undefined && !dirge.IsNull()) {
        if (dirge.GetLevel() < 1) dirge.SetLevel(1);
        dirge.StartCooldown(99999);
        dirge.SetActivated(false);
        hero.RemoveModifierByName("modifier_undying_ceaseless_dirge");
    }
    const cutpurse = hero.FindAbilityByName("bounty_hunter_cutpurse");
    if (cutpurse !== undefined && !cutpurse.IsNull()) {
        cutpurse.SetLevel(0);
        cutpurse.SetActivated(false);
        hero.RemoveModifierByName("modifier_bounty_hunter_cutpurse");
    }
}

function resolveMirageSpawnPos(arenaCenter: Vector, cmdPos: Vector): [Vector, Vector] {
    const dx = arenaCenter.x - cmdPos.x;
    const dy = arenaCenter.y - cmdPos.y;
    const len = math.sqrt(dx * dx + dy * dy);
    const dirX = len > 64 ? dx / len : 0;
    const dirY = len > 64 ? dy / len : -1;
    const spawnPos = Vector(arenaCenter.x + dirX * 768, arenaCenter.y + dirY * 768, arenaCenter.z);
    const faceDir = Vector(-dirX, -dirY, 0);
    return [spawnPos, faceDir];
}

/** Spawns a standalone Mirage Commander reflection on the Arena (no-op when `mirageDuelEnabled === false`). */
export function spawnMirageDuel(
    commander: CDOTA_BaseNPC_Hero | undefined,
    arenaCenter: Vector,
    opts?: MirageDuelSpawnOptions,
): MirageDuelSpawnResult {
    cleanupMirageState();
    if (!isMirageDuelEnabled() || commander === undefined || commander.IsNull()) {
        return { initialEnemyHp: 0 };
    }

    const maxActIdx = math.max(0, MIRAGE_RULES_GEN.bossHpMultByAct.length - 1);
    const actIdx = math.max(0, math.min(maxActIdx, math.floor(opts?.actIdx ?? 0)));
    const [spawnPos, faceDir] = resolveMirageSpawnPos(arenaCenter, commander.GetAbsOrigin());

    const mirage = CreateUnitByName(
        commander.GetUnitName(),
        spawnPos,
        false,
        undefined,
        undefined,
        DotaTeam.BADGUYS,
    ) as CDOTA_BaseNPC_Hero | undefined;
    if (mirage === undefined || mirage.IsNull()) {
        return { initialEnemyHp: 0 };
    }

    mirage.SetRespawnsDisabled(false);
    mirage.SetTimeUntilRespawn(9999.0);
    mirage.SetIdleAcquire(true);
    mirage.SetAcquisitionRange(9999);
    FindClearSpaceForUnit(mirage, spawnPos, true);
    mirage.SetForwardVector(faceDir);

    const mIdx = SoA.uEntIdx(mirage);
    if (mIdx >= 0) {
        SoA.UnitStateSoA.enemyCombatRole[mIdx] = SoA.ENEMY_ROLE_TANK;
        SoA.UnitStateSoA.pairPartnerEntIdx[mIdx] = -1;
        SoA.setUnitFlag(mIdx, UnitFlag.IS_ENEMY_LEADER | UnitFlag.IS_CAPTAIN | UnitFlag.HAS_ACTIVE_SPELLS);
        SoA.setUnitFlag2(mIdx, SoA.UnitFlag2.ENEMY_CM_HERO | SoA.UnitFlag2.MIRAGE_CLONE);
    }

    const mirageEntIdx = mirage.entindex() as number;
    if (mirageEntIdx >= 0) {
        S.mirageUnitByIdx[mirageEntIdx] = true;
    }

    dressSpawnedIllusionOrClone(mirage, commander, commander);
    applyMirageVioletTintAndScale(mirage, 1.08);
    OtMod.modifier_ot_mirage_reflection_fx.apply(mirage, mirage, undefined, {});

    if (!mirage.HasModifier(OmgMod.modifier_ot_external_spell_overrides.name)) {
        mirage.AddNewModifier(mirage, undefined, OmgMod.modifier_ot_external_spell_overrides.name, {});
    }
    if (!mirrorCommanderItemsAndBlessings(mirage, commander)) {
        if (opts?.onMirageSpawned !== undefined) opts.onMirageSpawned(mirage);
        return { initialEnemyHp: 0 };
    }

    if (opts?.mirrorKit !== undefined) {
        const kitRes = opts.mirrorKit(mirage);
        if (kitRes.driverEntries.length > 0) {
            OmgArbiter.registerExternalUnitDrivers(mirage, kitRes.driverEntries);
        }
    }

    const rpgAlloc = opts?.rpgAlloc ?? RpgStats.getActiveCommanderRpgAlloc();
    RpgStats.applyCommanderRpgBaseStats(mirage, rpgAlloc);

    const hpMult = MIRAGE_RULES_GEN.bossHpMultByAct[actIdx] ?? 1.0;
    const hpFloor = MIRAGE_RULES_GEN.bossHpFloorByAct[actIdx] ?? 1000;
    if (
        !applyMirageBodyForgeStats(
            mirage,
            opts?.effectiveForgeStats ?? {},
            opts?.equippedRelics ?? [],
            hpMult,
            hpFloor,
        )
    ) {
        if (opts?.onMirageSpawned !== undefined) opts.onMirageSpawned(mirage);
        return { initialEnemyHp: 0 };
    }

    resetUnitAbilityCooldowns(mirage);
    sanitizeMirageBadguyPassives(mirage);
    freezeDeploymentAttrBasis(mirage);
    commitBuildEffects(mirage);
    commitSpiritBearBuild(mirage);
    Relic.commitRelicPulses(mirage);
    UnitEventHub.rebindUnitPassives(mirage);
    if (mIdx >= 0) {
        UnitAi.notifyUnitAbilitiesChanged(mIdx);
    }

    if (opts?.registerDamageUnit !== undefined) {
        opts.registerDamageUnit(mirage);
    }
    GameRules.SetOverlayHealthBarUnit(mirage, 0);

    S.activeMirageBoss = mirage;
    S.mirageInitialMaxHp = math.max(1, mirage.GetMaxHealth());

    if (opts?.onMirageSpawned !== undefined) {
        opts.onMirageSpawned(mirage);
    }

    return {
        mirageBoss: mirage,
        initialEnemyHp: S.mirageInitialMaxHp,
    };
}

export function computeMirageBossHpDealtFrac(): number {
    const boss = S.activeMirageBoss;
    if (boss === undefined || boss.IsNull()) {
        return 1.0;
    }
    if (!boss.IsAlive()) {
        return isHeroReincarnating(boss) ? 0.0 : 1.0;
    }
    const maxHp = math.max(1, S.mirageInitialMaxHp, boss.GetMaxHealth());
    const remHp = math.max(0, boss.GetHealth());
    return math.max(0, math.min(1, 1.0 - remHp / maxHp));
}

export function cleanupMirageState(): void {
    S.activeMirageBoss = undefined;
    S.mirageInitialMaxHp = 1;
    S.mirageUnitByIdx = {};
}
