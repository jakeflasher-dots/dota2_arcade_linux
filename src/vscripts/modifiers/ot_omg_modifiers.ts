import { UnitAmountModifier } from "../shared/amount_modifier";
import * as Tune from "../shared/client_modifier_tuning_generated";
/** `@both` (Server + Client Modifier VM; `IsServer()`-guarded, `0` heavy imports / `_G.debug` / `try-finally`) OMG spell upgrades, creature spell wrappers, and Ability Mutator drivers. */

import { getRuntimeHost, isCombatActive } from "../core/combat_runtime_host";
import { OverhaulHooks } from "../core/overhaul_hooks_bridge";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import * as Carrier from "../shared/client_carrier_modifiers";
import * as Tw from "../items/ot_timewarped_common";
import * as Soa from "../core/unit_state_soa";
import { UnitFlag, UnitFlag2 } from "../core/unit_state_soa";
import { ITEM_BASE_VALUES } from "../shared/item_base_values_generated";
import * as ItemPot from "../shared/item_potency_specials_shared";
const MOD_FILE = "modifiers/ot_omg_modifiers.lua";

export interface OtOmgArbiterServerBridge {
    onDriverCreated?(mod: modifier_ot_mutator_slot_driver, params: object): void;
    onDriverEquipped?(
        mod: modifier_ot_mutator_slot_driver,
        slotId: OmgSlotId,
        runtimeAbility: CDOTABaseAbility,
        variantId?: string,
    ): void;
    onDriverUnequipped?(mod: modifier_ot_mutator_slot_driver, slotId: OmgSlotId): void;
    onDriverResetPrepState?(mod: modifier_ot_mutator_slot_driver): void;
    onDriverRebindHub?(mod: modifier_ot_mutator_slot_driver): void;
    onDriverOwnerRespawned?(mod: modifier_ot_mutator_slot_driver): void;
    onCombatRoundBoundary?(isStarting: boolean): void;
    onDriverThink?(mod: modifier_ot_mutator_slot_driver): void;
    onDriverDestroyed?(mod: modifier_ot_mutator_slot_driver): void;
    /**
     * Absorbs incoming damage on `modifier_ot_mutator_astral_shield` (`M16`).
     * Return blocked magnitude (either `-blocked` per Source 2 convention or `+blocked`; `modifier_ot_mutator_astral_shield` normalizes non-zero returns to `-Math.abs(ret)`).
     */
    absorbAstralShieldDamage?(
        victim: CDOTA_BaseNPC,
        event: ModifierAttackEvent,
        shieldMod: modifier_ot_mutator_astral_shield,
    ): number;
    onAstralShieldDestroyed?(victim: CDOTA_BaseNPC | undefined, shieldMod: modifier_ot_mutator_astral_shield): void;
}

interface CommanderServerGlobalState {
    __otServerOmgUpgradesSnap?: OtOmgUpgradesNetTable;
    __otEmitCombatSound?: (snd: string, ent: CDOTA_BaseNPC | undefined) => void;
    __otCombatActive?: boolean;
    __otOmgArbiterBridge?: OtOmgArbiterServerBridge;
}

interface LazyServerEventHub {
    addShield(unit: CDOTA_BaseNPC, stacksIn: number): void;
    addFury(unit: CDOTA_BaseNPC, stacksIn: number): void;
    subscribeSource<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        evName: "ON_ATTACK_LANDED" | "ON_TAKEDAMAGE" | "ON_ABILITY_FULLY_CAST",
        mod: M,
        fn: (this: M, params: any) => void,
        allowPrep?: boolean,
        allowLowDamage?: boolean,
    ): void;
    subscribeAnyDeath?<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        mod: M,
        fn: (this: M, deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined) => void,
    ): void;
    unsubscribeMod(unit: CDOTA_BaseNPC | undefined, mod: CDOTA_Buff | undefined): void;
    canSpawnFX?(): boolean;
    hasLethalProtection?(u: CDOTA_BaseNPC | undefined): boolean;
    isUnitInActiveCombat?(u: CDOTA_BaseNPC | undefined, allowDead?: boolean): boolean;
    startUniversalDuel?(
        caster: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        duelModName: string,
        defaultDur: number,
        defaultReward: number,
    ): boolean;
    applyUniversalReapersScythe?(
        caster: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
        defaultDph: number,
        noSpellAmp: boolean,
    ): boolean;
    executeUniversalCullingBlade?(
        caster: CDOTA_BaseNPC,
        target: CDOTA_BaseNPC,
        ab: CDOTABaseAbility,
    ): boolean;
}

export function getCommanderOmgUpgradesServerSnap(): OtOmgUpgradesNetTable | undefined {
    return IsServer()
        ? (globalThis as unknown as CommanderServerGlobalState).__otServerOmgUpgradesSnap
        : undefined;
}

export function setOmgArbiterServerBridge(bridge: OtOmgArbiterServerBridge | undefined): void {
    if (IsServer()) {
        (globalThis as unknown as CommanderServerGlobalState).__otOmgArbiterBridge = bridge;
        Tw.registerRoundBoundaryHook("omg_arbiter", (isStarting: boolean) => {
            getOmgArbiterBridge()?.onCombatRoundBoundary?.(isStarting);
        });
    }
}

export function getOmgArbiterBridge(): OtOmgArbiterServerBridge | undefined {
    return IsServer()
        ? (globalThis as unknown as CommanderServerGlobalState).__otOmgArbiterBridge
        : undefined;
}

export class OtPermanentHiddenModifier extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
}

/** A driver binds a single transformation to an existing ability. */
export class OtMutationDriverModifier extends OtPermanentHiddenModifier {
    public boundSlotId?: OmgSlotId;
    public boundVariantId?: string;
    OnMutationEquipped?(slotId: OmgSlotId, runtimeAbility: CDOTABaseAbility, variantId?: string): void;
    OnMutationUnequipped?(slotId: OmgSlotId): void;
    ResetPrepPracticeState?(): void;
}

/** Practice refunds the cooldown directly after casting. */
export function queryCommanderCombatCdrPct(cmd: CDOTA_BaseNPC_Hero | undefined): number {
    if (!IsServer() || cmd === undefined || cmd.IsNull() || typeof cmd.GetCooldownReduction !== "function") {
        return 0;
    }
    const [ok, rawMult] = pcall(M.callGetCooldownReductionSafe, cmd);
    if (!ok || typeof rawMult !== "number" || rawMult < 0) {
        return 0;
    }
    return (1 - rawMult) * 100;
}

/**
 * Exact `14` abilities in `BIRTH_634` whose primary nuke damage is read on C++ Server via `GetAbilityDamage()` (`vtable[+0x980]`),
 * while `server.dll+0x18178a902` synthesizes `"AbilityDamage"` into `m_AbilityValues` for Client `OVERRIDE_ABILITY_SPECIAL_VALUE`.
 * Thus `GetModifierSpellAmplify_Percentage(event.inflictor)` applies `(potencyMult - 1) * 100` on `IsServer()` only (`0` tooltip double-count).
 */
export const TOP_LEVEL_ABILITY_DAMAGE_MAP: Record<string, 1 | undefined> = {
    ancient_apparition_ice_blast: 1,
    kunkka_ghostship: 1,
    leshrac_split_earth: 1,
    mirana_arrow: 1,
    morphling_waveform: 1,
    necrolyte_death_pulse: 1,
    nevermore_requiem: 1,
    pangolier_gyroshell: 1,
    sandking_burrowstrike: 1,
    storm_spirit_ball_lightning: 1,
    sven_storm_bolt: 1,
    tidehunter_ravage: 1,
    ursa_earthshock: 1,
    void_spirit_dissimilate: 1,
};

/** Single consolidated module cache (`1` LuaJIT upvalue across all `@both` modifiers and KV classifiers). */
const M = {
    cachedServerEventHub: undefined as LazyServerEventHub | undefined,
    cachedTempAttrLedger: undefined as typeof import("../core/temp_attr_ledger") | undefined,
    srvRequire<T>(modName: string): T {
        return require(modName) as T;
    },
    getEffAttrItemPotencyFrac(unit: CDOTA_BaseNPC): number {
        if (!IsServer()) return 0;
        const ledger = (M.cachedTempAttrLedger ??= M.srvRequire<typeof import("../core/temp_attr_ledger")>(
            "core.temp_attr_ledger",
        ));
        return ledger.getEffectiveAttrItemPotencyFrac(unit);
    },
    getServerEventHub(): LazyServerEventHub | undefined {
        if (!IsServer()) return undefined;
        if (M.cachedServerEventHub === undefined) {
            M.cachedServerEventHub = M.srvRequire<{ UnitEventHub?: LazyServerEventHub }>("units.combat_event_hub").UnitEventHub;
        }
        return M.cachedServerEventHub;
    },
    emitOmgCombatSound(soundName: string, emitter: CDOTA_BaseNPC | undefined): void {
        if (!IsServer() || emitter === undefined || emitter.IsNull() || soundName === "") return;
        const fn = (globalThis as unknown as CommanderServerGlobalState).__otEmitCombatSound;
        if (fn !== undefined) {
            fn(soundName, emitter);
        } else {
            emitter.EmitSound(soundName);
        }
    },
    callGetCooldownReductionSafe(this: void, u: CDOTA_BaseNPC_Hero): number {
        return u.GetCooldownReduction();
    },
    hasAnySub(s: string, list: readonly string[]): boolean {
        for (let i = 0; i < list.length; i++) {
            if (s.indexOf(list[i]) >= 0) return true;
        }
        return false;
    },
    hasAnyPrefix(s: string, list: readonly string[]): boolean {
        for (let i = 0; i < list.length; i++) {
            if (s.indexOf(list[i]) === 0) return true;
        }
        return false;
    },
    hasAnySuffix(s: string, list: readonly string[]): boolean {
        const sLen = s.length;
        for (let i = 0; i < list.length; i++) {
            const suf = list[i];
            const diff = sLen - suf.length;
            if (diff >= 0 && s.slice(diff) === suf) return true;
        }
        return false;
    },
    classifySpecialKey(abName: string, key: string): number {
        if (key === "") return 0;
        const hasAbRule = abName === "necrolyte_ghost_shroud";
        if (hasAbRule) {
            const sub = M.abSpecialCache[abName];
            const hit = sub !== undefined ? sub[key] : undefined;
            if (hit !== undefined) return hit;
        } else {
            const cached = M.specialKeyCache[key];
            if (cached !== undefined) return cached;
        }

        const lower = string.lower(key);
        const isCompoundMult =
            lower.length >= 5 && lower.slice(lower.length - 5) === "_mult" && lower.indexOf("crit_mult") < 0;
        let isExcluded =
            M.hardExact[lower] === 1 ||
            isCompoundMult ||
            (abName === "necrolyte_ghost_shroud" && lower === "bonus_damage") ||
            M.hasAnyPrefix(lower, M.hardPrefixes) ||
            M.hasAnySuffix(lower, M.hardSuffixes) ||
            M.hasAnySub(lower, M.hardSubstrings);

        if (!isExcluded && lower.indexOf("speed") >= 0) {
            if (M.hasAnySub(lower, M.projSpeedBadSubs) || !M.hasAnySub(lower, M.moveAtkSpeedOkSubs)) {
                isExcluded = true;
            }
        }

        let kind = 0;
        if (!isExcluded) {
            const isDistOrRange = lower.indexOf("distance") >= 0 || lower.indexOf("range") >= 0;
            if (M.hasAnySub(lower, M.a2AoeSubs)) {
                kind = 3;
            } else if (!isDistOrRange && (lower === "abilityduration" || M.hasAnySub(lower, M.a3DurSubs))) {
                kind = 2;
            } else if (!isDistOrRange && (lower === "abilitydamage" || M.hasAnySub(lower, M.a1PotencySubs))) {
                kind = 1;
            }
        }

        let packed = kind;
        if (kind !== 0) {
            if (
                kind === 1 &&
                M.hasAnySub(lower, M.pctCapSubs) &&
                lower.indexOf("attack_slow") < 0 &&
                lower.indexOf("_as_slow") < 0
            ) {
                packed += 4;
            }
            if (kind === 1 && M.hasAnySub(lower, M.negDebuffSubs)) {
                packed += 8;
            }
            if (
                lower === "abilityduration" ||
                lower.indexOf("duration") >= 0 ||
                lower.indexOf("armor") >= 0 ||
                lower.indexOf("per_") >= 0
            ) {
                packed += 16;
            }
            if (kind === 1 && M.hasAnySub(lower, M.mitigation100Subs)) {
                packed += 32;
            }
        }

        if (hasAbRule) {
            let sub = M.abSpecialCache[abName];
            if (sub === undefined) {
                sub = {};
                M.abSpecialCache[abName] = sub;
            }
            sub[key] = packed;
        } else {
            M.specialKeyCache[key] = packed;
        }
        return packed;
    },
    resolveUnitItemPotencyFracs(
        parent: CDOTA_BaseNPC | undefined,
        isCmdUpg: boolean,
        useAttributes: boolean,
    ): LuaMultiReturn<[number, number]> {
        if (parent === undefined || parent.IsNull()) {
            return $multi(0, 0);
        }
        if (Tw.isWeakIllusion(parent)) return $multi(0, 0);
        if (IsServer()) {
            const pIdx = Soa.uEntIdx(parent);
            if (pIdx < 0) return $multi(0, 0);
            let ownerEnt: CDOTA_BaseNPC = parent;
            let oIdx = pIdx;
            if (((Soa.UnitStateSoA.flags[pIdx] ?? 0) & UnitFlag.IS_COMMANDER) !== 0) {
                const direct = Math.max(0, Soa.UnitStateSoA.equipItemPotencyFrac[pIdx] ?? 0)
                    + Math.max(0, Soa.UnitStateSoA.forgedItemPotencyFrac[pIdx] ?? 0);
                return $multi(direct, useAttributes ? M.getEffAttrItemPotencyFrac(parent) : 0);
            }
            if (Soa.hasUnitFlag2(pIdx, UnitFlag2.STRONG_ILLUSION)) {
                ownerEnt = Tw.resolveItemPotencyOwner(parent) ?? parent;
                oIdx = Soa.uEntIdx(ownerEnt);
            } else if (!parent.IsHero()) {
                const sumIdx = Soa.UnitStateSoA.summonOwnerEntIdx[pIdx] ?? -1;
                if (sumIdx > 0) {
                    const cand = EntIndexToHScript(sumIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
                    if (cand !== undefined && !cand.IsNull()) {
                        ownerEnt = cand;
                        oIdx = sumIdx;
                    }
                }
            }
            const pEqSelf = Math.max(0, Soa.UnitStateSoA.equipItemPotencyFrac[pIdx] ?? 0);
            const pEqOwner = Math.max(0, Soa.UnitStateSoA.equipItemPotencyFrac[oIdx] ?? 0);
            const pEq = Math.max(pEqSelf, pEqOwner);
            const isGoodOrMirage =
                isCmdUpg ||
                ownerEnt.GetTeamNumber() === DotaTeam.GOODGUYS ||
                Soa.hasUnitFlag2(oIdx, UnitFlag2.MIRAGE_CLONE);
            if (!isGoodOrMirage) return $multi(pEq, 0);
            const pNonAttr = Math.max(0, Soa.UnitStateSoA.forgedItemPotencyFrac[oIdx] ?? 0) + pEq;
            if (!useAttributes) return $multi(pNonAttr, 0);
            const pAttr = M.getEffAttrItemPotencyFrac(ownerEnt);
            return $multi(pNonAttr, pAttr);
        }

        if (!isCmdUpg && parent.GetTeamNumber() === DotaTeam.GOODGUYS &&
            !Carrier.clientCarrierModifier(parent, "manta")) {
            return $multi(0, 0);
        }
        return Tw.resolveStrongIllusionPotencyFracs(parent, parent, useAttributes);
    },
    upgradeModFuncs: undefined as ModifierFunction[] | undefined,
    extOverrideFuncs: undefined as ModifierFunction[] | undefined,
    castingCoreFallbackFuncs: undefined as ModifierFunction[] | undefined,
    clientUpgSnapFrame: -1,
    clientUpgSnap: undefined as OtOmgUpgradesNetTable | undefined,
    getOmgUpgradesSnap(): OtOmgUpgradesNetTable | undefined {
        const srvSnap = getCommanderOmgUpgradesServerSnap();
        if (srvSnap !== undefined) return srvSnap;
        if (IsServer()) {
            return CustomNetTables.GetTableValue("ot_omg_upgrades", "commander") as OtOmgUpgradesNetTable | undefined;
        }
        const frame = GetFrameCount();
        if (frame !== M.clientUpgSnapFrame) {
            M.clientUpgSnapFrame = frame;
            M.clientUpgSnap = CustomNetTables.GetTableValue("ot_omg_upgrades", "commander") as OtOmgUpgradesNetTable | undefined;
        }
        return M.clientUpgSnap;
    },
    universalScytheStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    universalEtScepterImmStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    universalShieldCrashFuncs: undefined as ModifierFunction[] | undefined,
    universalResonantPulseFuncs: undefined as ModifierFunction[] | undefined,
    slotDriverFuncs: undefined as ModifierFunction[] | undefined,
    phantomStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    standFuncs: undefined as ModifierFunction[] | undefined,
    standStatesLocked: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    standStatesUnlocked: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    astralShieldFuncs: undefined as ModifierFunction[] | undefined,
    csvFields: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as number[],
    cachedOverhaulCsv: "",
    hasLiveOverhaulVals: false,
    liveOverhaulValsByAbKey: {} as Record<string, Record<string, number | undefined> | undefined>,
    liveOverhaulKeys: {} as Record<string, true | undefined>,
    cachedOverhaulById: undefined as
        | Record<string, { readonly targetAbility: string; readonly runtimeAbility: string } | undefined>
        | null
        | undefined,
    safeRequireVoid(this: void, modName: string): unknown {
        return require(modName);
    },
    getOverhaulByIdLazy():
        | Record<string, { readonly targetAbility: string; readonly runtimeAbility: string } | undefined>
        | undefined {
        if (M.cachedOverhaulById === undefined) {
            const [ok, rawMod] = pcall(M.safeRequireVoid, "data.overhauls_generated");
            const mod = rawMod as
                | {
                      OVERHAUL_BY_ID_GEN?: Record<
                          string,
                          { readonly targetAbility: string; readonly runtimeAbility: string } | undefined
                      >;
                  }
                | undefined;
            M.cachedOverhaulById = ok && mod?.OVERHAUL_BY_ID_GEN !== undefined ? mod.OVERHAUL_BY_ID_GEN : null;
        }
        return M.cachedOverhaulById !== null ? M.cachedOverhaulById : undefined;
    },
    syncLiveOverhaulCsv(rawCsv: string): void {
        if (rawCsv === M.cachedOverhaulCsv) {
            return;
        }
        M.cachedOverhaulCsv = rawCsv;
        const byAb = M.liveOverhaulValsByAbKey;
        for (const k in byAb) {
            byAb[k] = undefined;
        }
        const keyMap = M.liveOverhaulKeys;
        for (const k in keyMap) {
            keyMap[k] = undefined;
        }
        M.hasLiveOverhaulVals = false;
        if (rawCsv === "") {
            return;
        }
        const pendingV: Array<{ oid: string; key: string; val: number }> = [];
        let pos = 0;
        const len = rawCsv.length;
        while (pos < len) {
            const pipeIdx = rawCsv.indexOf("|", pos);
            const endIdx = pipeIdx >= 0 ? pipeIdx : len;
            if (endIdx > pos) {
                const entry = rawCsv.slice(pos, endIdx);
                const c1 = entry.indexOf(":");
                if (c1 === 1 && entry.slice(0, 1) === "V") {
                    const c2 = entry.indexOf(":", 2);
                    if (c2 > 2) {
                        const c3 = entry.indexOf(":", c2 + 1);
                        if (c3 > c2 + 1) {
                            const oid = entry.slice(2, c2);
                            const key = entry.slice(c2 + 1, c3);
                            const val = tonumber(entry.slice(c3 + 1));
                            if (key !== "" && val !== undefined) {
                                pendingV.push({ oid, key, val });
                            }
                        }
                    }
                }
            }
            pos = endIdx + 1;
        }
        if (pendingV.length === 0) {
            return;
        }
        const byId = M.getOverhaulByIdLazy();
        if (byId === undefined) {
            return;
        }
        for (let i = 0; i < pendingV.length; i++) {
            const item = pendingV[i];
            const spec = byId[item.oid];
            if (spec === undefined) continue;
            const rtAb = spec.runtimeAbility;
            if (rtAb !== "") {
                const rtMap = (byAb[rtAb] ??= {});
                rtMap[item.key] = item.val;
                keyMap[item.key] = true;
                M.hasLiveOverhaulVals = true;
            }
            if (item.oid === "marci_porters_gauntlets") {
                const thMap = (byAb.ot_marci_grapple_throw ??= {});
                thMap[item.key] = item.val;
                keyMap[item.key] = true;
                M.hasLiveOverhaulVals = true;
            }
        }
    },
    getLiveOverhaulSpecialVal(
        parent: CDOTA_BaseNPC | undefined,
        abName: string,
        key: string,
    ): number | undefined {
        if (!M.hasLiveOverhaulVals) {
            return undefined;
        }
        const bridge = (globalThis as unknown as { __otOverhaulHooksBridge?: { bypassDepth?: number } })
            .__otOverhaulHooksBridge;
        if (bridge !== undefined && (bridge.bypassDepth ?? 0) > 0) {
            return undefined;
        }
        if (IsServer() && parent !== undefined && !parent.IsNull() && parent.GetTeamNumber() === DotaTeam.BADGUYS) {
            const pIdx = Soa.uEntIdx(parent);
            if (!(pIdx >= 0 && Soa.hasUnitFlag2(pIdx, UnitFlag2.ENEMY_CM_HERO))) {
                if (getRuntimeHost()?.isMirageDuelActive() !== true) {
                    return undefined;
                }
            }
        }
        return M.liveOverhaulValsByAbKey[abName]?.[key];
    },
    specialKeyCache: {} as Record<string, number | undefined>,
    abSpecialCache: {} as Record<string, Record<string, number | undefined> | undefined>,
    emptyKv: {} as Record<string, never>,
    durKvScratch: { duration: 0 },
    scytheDmgOpts: {
        victim: undefined as unknown as CDOTA_BaseNPC,
        attacker: undefined as unknown as CDOTA_BaseNPC,
        damage: 0,
        damage_type: 0 as DamageTypes,
        damage_flags: 0 as DamageFlag,
        ability: undefined as CDOTABaseAbility | undefined,
    } as ApplyDamageOptions,
    hardExact: {
        // Category B:
        abilitycooldown: 1,
        abilitychargerestoretime: 1,
        cooldown: 1,
        charge_restore_time: 1,
        restore_time: 1,
        abilitymanacost: 1,
        mana_cost: 1,
        manacost: 1,
        mana_cost_per_second: 1,
        activation_manacost: 1,
        abilitycastpoint: 1,
        cast_point: 1,
        fade_time: 1,
        ally_fade_time: 1,
        // Category C1:
        value: 1,
        abilitycastrange: 1,
        abilitycastrangebuffer: 1,
        abilitychanneltime: 1,
        abilitycharges: 1,
        // Category C2 & C4 exacts:
        leash: 1,
        proc: 1,
        procs: 1,
        bat: 1,
        xp: 1,
        // Category C8 (derived ratio of already-scaled primary spell damage):
        extra_beam_dmg_pct: 1,
    } as Record<string, 1 | undefined>,
    hardPrefixes: [
        // C1:
        "abilitycast",
        "abilitychannel",
        // C2:
        "is_",
        "has_",
        "can_",
        "should_",
        "does_",
        "allow",
        "ignore",
        "pierce",
        "affect",
        "require",
        "dispel",
        "undispellable",
        "proc",
        "applies",
        "breaks",
        "break_on",
        "spawn_zombie_on",
        "castable_while",
        "attack_while",
        "lifesteal_both",
        "auto_cast",
        "always_",
        "only_",
        "no_",
        "disable_",
        "block_damage_type",
        "pure_damage_type",
        "cone_shaped",
        // C7:
        "num_",
        "minimum_",
        "cap_",
        "xp_",
    ] as readonly string[],
    hardSuffixes: [
        // C2:
        "_flag",
        "_bool",
        "_enabled",
        "_immune",
        // C4:
        "_bat",
        // C7:
        "cap",
        // C8 (live override & non-crit compound multipliers):
        "_override",
        "_xp",
    ] as readonly string[],
    hardSubstrings: [
        // Category B:
        "cooldown",
        "manacost",
        "mana_cost",
        "cast_point",
        "charge_restore_time",
        "restore_time",
        // Category C1:
        "cast_range",
        "scepter",
        "shard",
        "facet",
        "linked",
        "tooltip_only",
        "one_tooltip",
        // Category C2:
        "allow",
        "ignore",
        "pierce",
        "affect",
        "require",
        "dispel",
        "applies",
        "break_on",
        "castable_while",
        "attack_while",
        "auto_cast",
        // Category C3:
        "self_damage",
        "self_slow",
        "self_stun",
        "self_root",
        "self_disarm",
        "self_silence",
        "self_armor",
        "self_mana",
        "self_model",
        "to_self",
        "hp_cost",
        "health_cost",
        "healthcost",
        "health_lost",
        "health_sacrifice",
        "incoming_damage",
        "damage_incoming",
        "damage_taken",
        "damage_out_pct",
        "damage_outgoing",
        "outgoing_damage",
        "focusfire_damage_reduction",
        "damage_modifier",
        "penalty",
        "chance_reduce",
        "extra_spell_damage",
        "enemies_negative_heal",
        "per_one_",
        "_per_speed",
        "movement_per_",
        // Category C4:
        "interval",
        "tick_rate",
        "tick_time",
        "immolate_tick",
        "think_time",
        "base_attack_time",
        "attack_rate",
        "animation_rate",
        "turn_rate",
        "drain_rate_multiplier",
        // Category C5 (kinematic durations):
        "delay",
        "windup",
        "crack_time",
        "brew_time",
        "cast_time",
        "plant_time",
        "charge_time",
        "arm_time",
        "detonate_time",
        "launch_time",
        "travel_time",
        "air_time",
        "leap_time",
        "jump_time",
        "toss_duration",
        "push_duration",
        "pull_duration",
        "knockback_duration",
        "pre_hop_duration",
        "swell_down_duration",
        "warp_channel_duration",
        "cast_duration",
        "transform_duration",
        "fade_duration",
        "trap_max_charge_duration",
        "bounce_duration",
        "jump_duration",
        "jump_duration_gyroshell",
        "scepter_leap_duration",
        "leap_duration",
        // Category C6:
        "angle",
        "vision_cone",
        "arc_offset",
        "arcbuffer",
        "rotation_direction",
        "cos_facing",
        "vision",
        "latch_range",
        "break_distance",
        "search_range",
        "search_radius",
        "search_aoe",
        "kill_check_radius",
        "buffer",
        "offset",
        "step",
        "spacing",
        "height",
        "min_distance",
        "max_distance",
        "travel_distance",
        "push_length",
        "knockback_distance",
        // Category C7:
        "count",
        "max_targets",
        "targets",
        "bounces",
        "jumps",
        "splits",
        "arrows",
        "waves",
        "pulses",
        "strikes",
        "shots",
        "bolts",
        "meteors",
        "spirits",
        "wisps",
        "wolves",
        "treants",
        "eidolons",
        "spiders",
        "zombies",
        "familiars",
        "illusions",
        "images",
        "replicas",
        "remnants",
        "traps",
        "mines",
        "wards",
        "turrets",
        "soldiers",
        "rings",
        "panels",
        "cogs",
        "attacks_to",
        "destroy_attacks",
        "hits_to",
        "max_hero_attacks",
        "max_attacks",
        "extra_attack",
        "health_pips",
        "zombie_health",
        "threshold",
        "_cap_",
        "min_health",
        "max_stacks",
        "stack_limit",
        "stacks_per",
        "bonus_level",
        "gold",
        "bounty",
        "chance",
        "probability",
        "odds",
    ] as readonly string[],
    projSpeedBadSubs: [
        "projectile_speed",
        "missile_speed",
        "arrow_speed",
        "bolt_speed",
        "orb_speed",
        "wave_speed",
        "hook_speed",
        "travel_speed",
        "dash_speed",
        "leap_speed",
        "roll_speed",
        "charge_speed",
        "turn_speed",
    ] as readonly string[],
    moveAtkSpeedOkSubs: [
        "move_speed",
        "movement_speed",
        "movespeed",
        "attack_speed",
        "attackspeed",
        "speed_bonus",
        "speed_slow",
        "speed_pct",
        "speed_percent",
    ] as readonly string[],
    a2AoeSubs: [
        "radius",
        "aoe",
        "area_of_effect",
        "width",
        "splash",
        "cleave_ending_width",
        "cleave_starting_width",
        "cleave_distance",
    ] as readonly string[],
    a3DurSubs: [
        "duration",
        "stun",
        "hex_dur",
        "silence_dur",
        "root_dur",
        "fear_dur",
        "taunt_dur",
        "sleep_dur",
        "banish_dur",
        "debuff_time",
        "buff_time",
    ] as readonly string[],
    a1PotencySubs: [
        "damage",
        "dmg",
        "dps",
        "heal",
        "health_regen",
        "hp_regen",
        "mana_regen",
        "mp_regen",
        "mana_restore",
        "regen",
        "shield",
        "barrier",
        "absorb",
        "block",
        "bonus_",
        "armor",
        "magic_resist",
        "spell_resist",
        "status_resist",
        "evasion",
        "miss_rate",
        "miss_chance",
        "blind",
        "slow",
        "move_speed",
        "movespeed",
        "movement_speed",
        "attack_speed",
        "attackspeed",
        "attack",
        "health",
        "strength",
        "agility",
        "intellect",
        "intelligence",
        "all_stats",
        "primary_stat",
        "int_pct",
        "crit",
        "cleave",
        "lifesteal",
        "spell_amp",
        "amp_pct",
        "amplification",
        "mana_burn",
        "mana_drain",
        "mana_void",
        "steal",
        "_hp",
        "hp_",
        "_atk",
        "atk_",
        "miss_pct",
        "reduc_pct",
        "redirect_pct",
        "max_hp_pct",
        "outgoing_pct",
    ] as readonly string[],
    pctCapSubs: [
        "reduction",
        "reduc_pct",
        "resist",
        "evasion",
        "miss_pct",
        "miss_rate",
        "miss_chance",
        "_miss",
        "blind",
        "absorb_pct",
        "shield_pct",
        "slow",
        "lifesteal",
        "mana_shield",
        "dispersion",
        "redirect",
        "status_res",
        "cdr_pct",
    ] as readonly string[],
    negDebuffSubs: [
        "armor",
        "resist",
        "slow",
        "move",
        "speed",
        "attack",
        "damage_reduction",
        "bonus_spell_damage_pct",
        "heal_reduction",
    ] as readonly string[],
    mitigation100Subs: [
        "reduction",
        "reduc_pct",
        "resist",
        "evasion",
        "miss_pct",
        "miss_rate",
        "miss_chance",
        "_miss",
        "blind",
        "absorb_pct",
        "shield_pct",
        "slow",
        "mana_shield",
        "dispersion",
        "redirect",
        "status_res",
    ] as readonly string[],
};

/**
 * Evaluates Category B / C1..C8 / A1..A3 scaling rules for `(abName, key, base)`.
 * Returns `bits 0..1` = kind (`0` = skip, `1` = Potency, `2` = Duration, `3` = AoE), `bit 2` (`4`) = `isPctCappedKey`.
 */
export function getSpecialKeyPacked(abName: string, key: string, base: number): number {
    if (key === "" || base === 0) {
        return 0;
    }
    const meta = M.classifySpecialKey(abName, key);
    const kind = meta & 3;
    if (kind === 0) {
        return 0;
    }
    const absBase = Math.abs(base);
    if (base < 0 && (kind !== 1 || (meta & 8) === 0)) {
        return 0;
    }
    if ((meta & 32) !== 0 && absBase === 100) {
        return 0;
    }
    return kind + ((meta & 4) !== 0 ? 4 : 0);
}

/** Shared item potency and authored hero overrides. Signatures and runes are Commander-only. */
export abstract class OtSpellOverrideBase extends OtPermanentHiddenModifier {
    protected sigAbilityName = "";
    private itemCacheAb?: CDOTABaseAbility;
    private itemCacheKey = "";
    private itemCacheName = "";
    private itemCacheSpec?: ItemPot.ItemPotencyKeySpec;
    private itemCacheNonAttr = -1;
    private itemCacheAttr = -1;
    private itemCacheHasOverride: 0 | 1 = 0;
    private itemCacheLv = -1;
    private itemCacheVal = 0;
    private itemCacheValValid = false;

    protected abstract syncOverrideCache(): void;

    OnCreated(): void {
        if (IsServer()) OverhaulHooks.onPermanentSourceChanged?.(this.GetParent());
    }
    OnDestroy(): void {
        this.itemCacheAb = undefined;
        this.itemCacheSpec = undefined;
        this.itemCacheValValid = false;
        if (IsServer()) OverhaulHooks.onPermanentSourceChanged?.(this.GetParent());
    }

    CheckState(): Partial<Record<ModifierState, boolean>> {
        return Tw.carrierItemStates();
    }

    protected isCommanderUpgradeMod(): boolean {
        return false;
    }

    DeclareFunctions(): ModifierFunction[] {
        return (M.upgradeModFuncs ??= [
            ModifierFunction.OVERRIDE_ABILITY_SPECIAL,
            ModifierFunction.OVERRIDE_ABILITY_SPECIAL_VALUE,
            ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
        ]);
    }

    private queryItemOverride(ab: CDOTABaseAbility, key: string): 0 | 1 {
        const [pNonAttr, pAttr] = M.resolveUnitItemPotencyFracs(this.GetParent(), this.isCommanderUpgradeMod(), true);
        if (pNonAttr <= 0 && pAttr <= 0) {
            return 0;
        }
        if (
            this.itemCacheAb === ab &&
            this.itemCacheKey === key &&
            this.itemCacheNonAttr === pNonAttr &&
            this.itemCacheAttr === pAttr
        ) {
            return this.itemCacheHasOverride;
        }
        const itemName = ab.GetAbilityName();
        const spec = ItemPot.lookupItemPotencyKeySpec(itemName, key, IsServer());
        let hasOv: 0 | 1 = 0;
        if (spec !== undefined) {
            const effAttr = spec.w !== 0 ? pAttr : 0;
            hasOv = pNonAttr + spec.w * effAttr > 0 ? 1 : 0;
        }
        this.itemCacheAb = ab;
        this.itemCacheKey = key;
        this.itemCacheName = itemName;
        this.itemCacheSpec = spec;
        this.itemCacheNonAttr = pNonAttr;
        this.itemCacheAttr = pAttr;
        this.itemCacheHasOverride = hasOv;
        this.itemCacheValValid = false;
        return hasOv;
    }

    private evalCachedItemOverride(ab: CDOTABaseAbility, key: string, lv: number): number {
        const [pNonAttr, pAttr] = M.resolveUnitItemPotencyFracs(this.GetParent(), this.isCommanderUpgradeMod(), true);
        let itemName: string;
        let spec: ItemPot.ItemPotencyKeySpec | undefined;
        if (
            this.itemCacheAb === ab &&
            this.itemCacheKey === key &&
            this.itemCacheNonAttr === pNonAttr &&
            this.itemCacheAttr === pAttr
        ) {
            if (this.itemCacheValValid && this.itemCacheLv === lv) {
                return this.itemCacheVal;
            }
            itemName = this.itemCacheName;
            spec = this.itemCacheSpec;
        } else {
            itemName = ab.GetAbilityName();
            spec = ItemPot.lookupItemPotencyKeySpec(itemName, key, IsServer());
            let hasOv: 0 | 1 = 0;
            if (spec !== undefined) {
                const effAttr = spec.w !== 0 ? pAttr : 0;
                hasOv = pNonAttr + spec.w * effAttr > 0 ? 1 : 0;
            }
            this.itemCacheAb = ab;
            this.itemCacheKey = key;
            this.itemCacheName = itemName;
            this.itemCacheSpec = spec;
            this.itemCacheNonAttr = pNonAttr;
            this.itemCacheAttr = pAttr;
            this.itemCacheHasOverride = hasOv;
            this.itemCacheValValid = false;
        }
        // Whole purchases have one resolved rank. Engine cast and charge fields
        // can live outside AbilityValues and still need the same base as the HUD.
        const base = ITEM_BASE_VALUES[itemName]?.[key] ?? ab.GetLevelSpecialValueNoOverride(key, lv);
        let value = base;
        if (base !== 0 && spec !== undefined) {
            value = ItemPot.evalItemPotencyValue(base, pNonAttr, spec.w !== 0 ? pAttr : 0, spec);
        }
        this.itemCacheLv = lv;
        this.itemCacheVal = value;
        this.itemCacheValValid = true;
        return value;
    }

    GetModifierOverrideAbilitySpecial(event: ModifierOverrideAbilitySpecialEvent): 0 | 1 {
        if (!event || !event.ability || event.ability.IsNull() || !event.ability_special_value) {
            return 0;
        }
        const ab = event.ability;
        if (ab.IsItem()) {
            return this.queryItemOverride(ab, event.ability_special_value);
        }
        const key = event.ability_special_value;
        this.syncOverrideCache();
        if (
            key !== "gold_steal" &&
            (!M.hasLiveOverhaulVals || M.liveOverhaulKeys[key] !== true) &&
            (this.sigAbilityName === "" || (M.classifySpecialKey(this.sigAbilityName, key) & 3) !== 1)
        ) {
            return 0;
        }
        const abName = ab.GetAbilityName();
        if (
            key === "gold_steal" &&
            (abName === "bounty_hunter_jinada" || abName === "bounty_hunter_cutpurse")
        ) {
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && p.GetTeamNumber() === DotaTeam.BADGUYS) {
                return 1;
            }
        }
        if (abName.indexOf("special_bonus_") === 0) {
            return 0;
        }
        if (M.getLiveOverhaulSpecialVal(this.GetParent(), abName, key) !== undefined) {
            return 1;
        }
        const isSig = this.sigAbilityName !== "" && abName === this.sigAbilityName;
        if (!isSig || (M.classifySpecialKey(abName, key) & 3) !== 1) return 0;
        const lv = event.ability_special_level ?? Math.max(0, ab.GetLevel() - 1);
        const base = ab.GetLevelSpecialValueNoOverride(key, lv);
        return (getSpecialKeyPacked(abName, key, base) & 3) !== 0 ? 1 : 0;
    }

    GetModifierOverrideAbilitySpecialValue(event: ModifierOverrideAbilitySpecialEvent): number {
        if (
            !event ||
            !event.ability ||
            event.ability.IsNull() ||
            !event.ability_special_value ||
            event.ability_special_level === undefined
        ) {
            return 0;
        }
        const ab = event.ability;
        if (ab.IsItem()) {
            return this.evalCachedItemOverride(ab, event.ability_special_value, event.ability_special_level);
        }
        const key = event.ability_special_value;
        const lv = event.ability_special_level;
        const abName = ab.GetAbilityName();
        if (
            key === "gold_steal" &&
            (abName === "bounty_hunter_jinada" || abName === "bounty_hunter_cutpurse")
        ) {
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull() && p.GetTeamNumber() === DotaTeam.BADGUYS) {
                return 0;
            }
        }
        this.syncOverrideCache();
        const liveVal = M.getLiveOverhaulSpecialVal(this.GetParent(), abName, key);
        const base = liveVal !== undefined ? liveVal : ab.GetLevelSpecialValueNoOverride(key, lv);
        if (base === 0) {
            return 0;
        }
        const packed = getSpecialKeyPacked(abName, key, base);
        const kind = packed & 3;
        if (kind === 0) {
            return base;
        }

        const isSig = this.sigAbilityName !== "" && abName === this.sigAbilityName;
        if (!isSig || kind !== 1) return base;
        let scaled = base * (1 + Tune.OMG_SIGNATURE_AMP_PCT_GEN * 0.01);
        if ((packed & 4) !== 0) {
            if (base > 0 && base < Tune.CAST_BRIDGE_GEN.signatureChanceCapPct && scaled > Tune.CAST_BRIDGE_GEN.signatureChanceCapPct) {
                scaled = Tune.CAST_BRIDGE_GEN.signatureChanceCapPct;
            } else if (base < 0 && base > -Tune.CAST_BRIDGE_GEN.signatureChanceCapPct && scaled < -Tune.CAST_BRIDGE_GEN.signatureChanceCapPct) {
                scaled = -Tune.CAST_BRIDGE_GEN.signatureChanceCapPct;
            }
        }
        if (Math.abs(base) >= 4 && Math.floor(base) === base) {
            const rounded = Math.floor(Math.abs(scaled) + 0.5);
            return scaled < 0 ? -rounded : rounded;
        }
        const rounded = Math.floor(Math.abs(scaled) * 100 + 0.5) / 100;
        return scaled < 0 ? -rounded : rounded;
    }

    GetModifierSpellAmplify_Percentage(event?: ModifierAttackEvent): number {
        this.syncOverrideCache();
        const inf = event?.inflictor;
        if (!IsServer() || !this.sigAbilityName || !inf || inf.IsNull()) return 0;
        return TOP_LEVEL_ABILITY_DAMAGE_MAP[this.sigAbilityName] === 1 &&
            inf.GetAbilityName() === this.sigAbilityName ? Tune.OMG_SIGNATURE_AMP_PCT_GEN : 0;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_omg_spell_upgrade extends OtSpellOverrideBase {
    private cachedRev = -1;

    protected override isCommanderUpgradeMod(): boolean {
        return true;
    }

    protected override syncOverrideCache(): void {
        const tbl = M.getOmgUpgradesSnap();
        if (tbl === undefined) {
            return;
        }
        const rev = tbl.rev ?? 0;
        if (rev === this.cachedRev) {
            return;
        }
        this.cachedRev = rev;
        M.syncLiveOverhaulCsv(tbl.overhaul_csv ?? "");
        this.sigAbilityName = tbl.sig_ability_name ?? "";
    }
}

/** Equipment and live hero overrides for external units and their proxies. */
@registerModifier(MOD_FILE)
export class modifier_ot_external_spell_overrides extends OtSpellOverrideBase {
    private cachedRev = -1;

    override DeclareFunctions(): ModifierFunction[] {
        return (M.extOverrideFuncs ??= [
            ModifierFunction.OVERRIDE_ABILITY_SPECIAL,
            ModifierFunction.OVERRIDE_ABILITY_SPECIAL_VALUE,
        ]);
    }

    protected override syncOverrideCache(): void {
        const upgTbl = M.getOmgUpgradesSnap();
        if (upgTbl === undefined) {
            return;
        }
        const rev = upgTbl.rev ?? 0;
        if (rev === this.cachedRev) {
            return;
        }
        this.cachedRev = rev;
        M.syncLiveOverhaulCsv(upgTbl.overhaul_csv ?? "");
    }
}

/** Conditional Medusa chassis fallback health (attached only when `modifier_ot_omg_casting_core` stack is 2). */
@registerModifier(MOD_FILE)
export class modifier_ot_omg_casting_core_fallback extends OtPermanentHiddenModifier {
    DeclareFunctions(): ModifierFunction[] {
        return (M.castingCoreFallbackFuncs ??= [ModifierFunction.HEALTH_BONUS]);
    }

    GetModifierHealthBonus(): number {
        if (this.GetStackCount() !== 2) return 0;
        const p = this.GetParent();
        const lv = p !== undefined && !p.IsNull() ? p.GetLevel() : 1;
        return Tune.CAST_BRIDGE_GEN.medusaHealth + Tune.CAST_BRIDGE_GEN.medusaHealthPerLevel * lv;
    }
}

/** 0-func casting core host + universal creature spell execution hooks (Medusa fallback health delegated to `modifier_ot_omg_casting_core_fallback`). */
@registerModifier(MOD_FILE)
export class modifier_ot_omg_casting_core extends OtPermanentHiddenModifier {
    private cachedOmgRev = -2;
    private hasAncestralSpirit = false;
    private hasShieldCrash = false;
    private hasResonantPulse = false;
    private etSpiritTrackSeq = 0;
    private shieldCrashSeq = 0;

    private syncFallbackChild(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) return;
        const stack = this.GetStackCount();
        if (stack === 2) {
            let child = parent.FindModifierByName(modifier_ot_omg_casting_core_fallback.name);
            if (child === undefined || child.IsNull()) {
                child = parent.AddNewModifier(parent, undefined, modifier_ot_omg_casting_core_fallback.name, M.emptyKv);
            }
            if (child !== undefined && !child.IsNull() && child.GetStackCount() !== stack) {
                child.SetStackCount(stack);
            }
        } else {
            parent.RemoveModifierByName(modifier_ot_omg_casting_core_fallback.name);
        }
    }

    public refreshCachedAbilities(): void {
        if (!IsServer()) return;
        this.cachedOmgRev = getCommanderOmgUpgradesServerSnap()?.rev ?? -1;
        this.syncFallbackChild();
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) {
            this.hasAncestralSpirit = false;
            this.hasShieldCrash = false;
            this.hasResonantPulse = false;
            return;
        }
        this.hasAncestralSpirit = parent.HasAbility("elder_titan_ancestral_spirit");
        this.hasShieldCrash = parent.HasAbility("pangolier_shield_crash");
        this.hasResonantPulse = parent.HasAbility("void_spirit_resonant_pulse");
    }

    private syncCachedAbilitiesIfNeeded(): void {
        const rev = getCommanderOmgUpgradesServerSnap()?.rev ?? -1;
        if (rev !== this.cachedOmgRev) {
            this.refreshCachedAbilities();
        }
    }

    rebindHubSubscriptions(): void {
        if (!IsServer()) return;
        const p = this.GetParent();
        const hub = M.getServerEventHub();
        if (hub !== undefined && p !== undefined && !p.IsNull()) {
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCoreAbilityCast, true);
        }
    }

    OnCreated(): void {
        if (!IsServer()) return;
        this.refreshCachedAbilities();
        this.rebindHubSubscriptions();
    }

    OnRefresh(): void {
        if (IsServer()) {
            this.refreshCachedAbilities();
        }
    }

    OnStackCountChanged(): void {
        if (IsServer()) {
            this.syncFallbackChild();
        }
    }

    OnDestroy(): void {
        this.etSpiritTrackSeq += 1;
        this.shieldCrashSeq += 1;
        if (IsServer()) {
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                p.RemoveModifierByName(modifier_ot_omg_casting_core_fallback.name);
            }
            M.getServerEventHub()?.unsubscribeMod(p, this);
        }
    }

    private countEligibleNonRealHeroEnemiesAt(
        parent: CDOTA_BaseNPC,
        center: Vector,
        radius: number,
    ): { heroHits: number; realHeroHit: boolean } {
        const units = FindUnitsInRadius(
            parent.GetTeamNumber(),
            center,
            undefined,
            radius,
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.ANY,
            false,
        );
        let heroHits = 0;
        let realHeroHit = false;
        for (let i = 0; i < units.length; i++) {
            const e = units[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsBuilding() || e.IsOther()) continue;
            if (e.IsRealHero()) {
                realHeroHit = true;
                continue;
            }
            if (Soa.isHeroTargetEligible(e)) {
                heroHits += 1;
            }
        }
        return { heroHits, realHeroHit };
    }

    private findActiveAncestralSpirit(parent: CDOTA_BaseNPC, team: DotaTeam, parentPid: PlayerID): CDOTA_BaseNPC | undefined {
        const friendly = FindUnitsInRadius(
            team,
            parent.GetAbsOrigin(),
            undefined,
            FIND_UNITS_EVERYWHERE,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.ALL,
            UnitTargetFlags.INVULNERABLE + UnitTargetFlags.OUT_OF_WORLD,
            FindOrder.ANY,
            false,
        );
        let fallbackMatch: CDOTA_BaseNPC | undefined;
        for (let i = 0; i < friendly.length; i++) {
            const u = friendly[i];
            if (u === undefined || u.IsNull() || u === parent) continue;
            if (u.GetUnitName() !== "npc_dota_elder_titan_ancestral_spirit") continue;
            const active =
                u.HasModifier("modifier_elder_titan_ancestral_spirit") ||
                !u.HasModifier("modifier_elder_titan_ancestral_spirit_hidden");
            if (!active) continue;
            if (u.GetOwnerEntity() === parent) return u;
            if (fallbackMatch === undefined && parentPid >= 0 && u.GetPlayerOwnerID() === parentPid) {
                fallbackMatch = u;
            }
        }
        return fallbackMatch;
    }

    private applyAncestralSpiritReturnRewards(
        parent: CDOTA_BaseNPC,
        spiritAb: CDOTABaseAbility,
        nHeroHits: number,
        nCreepHits: number,
    ): void {
        const effHeroHits =
            nHeroHits > 0 ? nHeroHits : nCreepHits > 0 ? Math.min(3, Math.ceil(nCreepHits / 4)) : 0;
        if (effHeroHits <= 0 || spiritAb.IsNull()) return;

        const hasScepter =
            parent.HasScepter() || parent.HasModifier("modifier_item_ultimate_scepter_consumed");
        if (!hasScepter) return;

        const rawPerHero = spiritAb.GetSpecialValueFor("scepter_magic_immune_per_hero");
        const immDur = effHeroHits * Math.max(2, rawPerHero > 0 ? rawPerHero : 2);
        M.durKvScratch.duration = immDur;
        parent.AddNewModifier(parent, spiritAb, modifier_ot_universal_et_scepter_immunity.name, M.durKvScratch);
    }

    private handleAncestralSpiritBridge(parent: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        this.etSpiritTrackSeq += 1;
        const seq = this.etSpiritTrackSeq;
        const team = parent.GetTeamNumber();
        const parentPid = parent.GetPlayerOwnerID();
        const rawRad = ab.GetSpecialValueFor("radius");
        const sweepRadius = (rawRad > 0 ? rawRad : 275) + 65;
        const startedAt = GameRules.GetGameTime();
        const startedInCombat = isCombatActive();
        const prevBuff = parent.FindModifierByName("modifier_elder_titan_ancestral_spirit_buff");
        const prevBuffAppliedAt =
            prevBuff !== undefined && !prevBuff.IsNull() ? prevBuff.GetLastAppliedTime() : -1;

        const seenEnemies: Record<number, true | undefined> = {};
        let nHeroHits = 0;
        let nCreepHits = 0;
        let sawSpiritOut = false;
        let cachedSpirit: CDOTA_BaseNPC | undefined;

        const recordSweepAt = (pos: Vector): void => {
            const units = FindUnitsInRadius(
                team,
                pos,
                undefined,
                sweepRadius,
                UnitTargetTeam.ENEMY,
                UnitTargetType.HERO + UnitTargetType.BASIC,
                UnitTargetFlags.NONE,
                FindOrder.ANY,
                false,
            );
            for (let i = 0; i < units.length; i++) {
                const e = units[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsBuilding() || e.IsOther()) continue;
                const eIdx = e.entindex() as number;
                if (seenEnemies[eIdx] === true) continue;
                seenEnemies[eIdx] = true;
                if (e.IsRealHero()) continue;
                if (Soa.isHeroTargetEligible(e, eIdx)) {
                    nHeroHits += 1;
                } else {
                    nCreepHits += 1;
                }
            }
        };

        recordSweepAt(ab.GetCursorPosition());
        recordSweepAt(parent.GetAbsOrigin());

        parent.SetContextThink(
            "OtEtSpiritSweepTracker",
            () => {
                if (parent.IsNull() || !parent.IsAlive() || this.IsNull() || this.etSpiritTrackSeq !== seq) {
                    return undefined;
                }
                if (startedInCombat !== isCombatActive()) {
                    return undefined;
                }
                const now = GameRules.GetGameTime();
                const elapsed = now - startedAt;
                let activeSpirit: CDOTA_BaseNPC | undefined;
                if (cachedSpirit !== undefined) {
                    if (
                        !cachedSpirit.IsNull() &&
                        (cachedSpirit.HasModifier("modifier_elder_titan_ancestral_spirit") ||
                            !cachedSpirit.HasModifier("modifier_elder_titan_ancestral_spirit_hidden"))
                    ) {
                        activeSpirit = cachedSpirit;
                    } else {
                        cachedSpirit = undefined;
                    }
                } else if (!sawSpiritOut) {
                    activeSpirit = this.findActiveAncestralSpirit(parent, team, parentPid);
                    if (activeSpirit !== undefined) {
                        cachedSpirit = activeSpirit;
                    }
                }
                if (activeSpirit !== undefined) {
                    sawSpiritOut = true;
                    recordSweepAt(activeSpirit.GetAbsOrigin());
                }

                const curBuff = parent.FindModifierByName("modifier_elder_titan_ancestral_spirit_buff");
                const buffRefreshed =
                    curBuff !== undefined &&
                    !curBuff.IsNull() &&
                    (curBuff.GetLastAppliedTime() > startedAt + 0.05 ||
                        (prevBuffAppliedAt >= 0 && curBuff.GetLastAppliedTime() > prevBuffAppliedAt + 0.05) ||
                        (elapsed > 0.35 && curBuff.GetElapsedTime() < 0.25));

                if (buffRefreshed || (sawSpiritOut && activeSpirit === undefined)) {
                    recordSweepAt(parent.GetAbsOrigin());
                    this.applyAncestralSpiritReturnRewards(parent, ab, nHeroHits, nCreepHits);
                    return undefined;
                }
                if (elapsed >= 11.0) {
                    return undefined;
                }
                return 0.15;
            },
            0.15,
        );
    }

    private handleShieldCrashBridge(parent: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        const inRoll = parent.HasModifier("modifier_pangolier_gyroshell");
        const rawJump = ab.GetSpecialValueFor(inRoll ? "jump_duration_gyroshell" : "jump_duration");
        const delay = rawJump > 0 ? rawJump : inRoll ? 0.75 : 0.4;
        const startedInCombat = isCombatActive();
        this.shieldCrashSeq += 1;
        const seq = this.shieldCrashSeq;

        parent.SetContextThink(
            "OtShieldCrashHeroBridge",
            () => {
                if (parent.IsNull() || !parent.IsAlive() || ab.IsNull() || this.IsNull() || this.shieldCrashSeq !== seq) {
                    return undefined;
                }
                if (startedInCombat !== isCombatActive()) {
                    return undefined;
                }
                const rawRad = ab.GetSpecialValueFor("radius");
                const radius = rawRad > 0 ? rawRad : 500;
                const hits = this.countEligibleNonRealHeroEnemiesAt(parent, parent.GetAbsOrigin(), radius);
                if (hits.heroHits <= 0) return undefined;

                const rawHeroShield = ab.GetSpecialValueFor("hero_shield");
                const heroShield = rawHeroShield;
                const rawCreepShield = ab.GetSpecialValueFor("creep_shield");
                const creepShield = rawCreepShield > 0 ? rawCreepShield : 0;
                const barrierAmt = Math.max(0, heroShield - creepShield) * hits.heroHits;
                if (barrierAmt <= 0) return undefined;

                const rawDur = ab.GetSpecialValueFor("duration");
                M.durKvScratch.duration = rawDur > 0 ? rawDur : 10.0;
                const mod = parent.AddNewModifier(
                    parent,
                    ab,
                    modifier_ot_universal_shield_crash_barrier.name,
                    M.durKvScratch,
                );
                if (mod !== undefined && !mod.IsNull()) {
                    const shield = mod as UnitAmountModifier;
                    const nextAmt = Math.max(shield.amount, barrierAmt);
                    shield.setAmount(nextAmt, nextAmt);
                }
                return undefined;
            },
            delay,
        );
    }

    private handleResonantPulseBridge(parent: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
        const rawRad = ab.GetSpecialValueFor("radius");
        const radius = rawRad > 0 ? rawRad : 500;
        const hits = this.countEligibleNonRealHeroEnemiesAt(parent, parent.GetAbsOrigin(), radius);
        if (hits.heroHits <= 0) return;

        const rawPerHero = ab.GetSpecialValueFor("absorb_per_hero_hit");
        const perHero = rawPerHero;
        const barrierAmt = perHero * hits.heroHits;
        if (barrierAmt <= 0) return;

        const rawDur = ab.GetSpecialValueFor("buff_duration");
        M.durKvScratch.duration = rawDur > 0 ? rawDur : 10.0;
        const mod = parent.AddNewModifier(
            parent,
            ab,
            modifier_ot_universal_resonant_pulse_barrier.name,
            M.durKvScratch,
        );
        if (mod !== undefined && !mod.IsNull()) {
            const shield = mod as UnitAmountModifier;
            const nextAmt = Math.max(shield.amount, barrierAmt);
            shield.setAmount(nextAmt, nextAmt);
        }
    }

    onCoreAbilityCast(event: ModifierAbilityEvent): void {
        if (!IsServer()) return;
        this.syncCachedAbilitiesIfNeeded();
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull() || event.unit !== parent) return;
        const ab = event.ability;
        if (ab === undefined || ab.IsNull() || ab.IsItem()) return;
        const abName = ab.GetAbilityName();

        if (this.hasAncestralSpirit && abName === "elder_titan_ancestral_spirit") {
            if (parent.HasScepter() || parent.HasModifier("modifier_item_ultimate_scepter_consumed")) {
                this.handleAncestralSpiritBridge(parent, ab);
            }
            return;
        }
        if (this.hasShieldCrash && abName === "pangolier_shield_crash") {
            this.handleShieldCrashBridge(parent, ab);
            return;
        }
        if (this.hasResonantPulse && abName === "void_spirit_resonant_pulse") {
            this.handleResonantPulseBridge(parent, ab);
            return;
        }

        const target = event.target;
        if (target === undefined || target.IsNull() || target.IsRealHero() || !Soa.isHeroTargetEligible(target)) return;

        const hub = M.getServerEventHub();
        if (abName === "legion_commander_duel") {
            if (
                !target.IsAlive() ||
                target.HasModifier("modifier_legion_commander_duel") ||
                target.HasModifier("mod_ot_u_creature_duel")
            ) {
                return;
            }
            const lv = math.max(1, ab.GetLevel());
            hub?.startUniversalDuel?.(
                parent,
                target,
                ab,
                "mod_ot_u_creature_duel",
                3.25 + 0.75 * lv,
                Tune.CAST_BRIDGE_GEN.duelRestorePerRank * lv,
            );
        } else if (abName === "necrolyte_reapers_scythe") {
            if (!target.IsAlive() || target.HasModifier("modifier_necrolyte_reapers_scythe")) {
                return;
            }
            hub?.applyUniversalReapersScythe?.(parent, target, ab, 0.7, false);
        } else if (abName === "axe_culling_blade") {
            if (hub?.executeUniversalCullingBlade !== undefined) {
                hub.executeUniversalCullingBlade(parent, target, ab);
            }
        }
    }
}

/** Universal Reaper's Scythe creature execution (`1.5s` stun + `(maxHp - curHp) * damage_per_health` Magical damage). */
@registerModifier(MOD_FILE)
export class modifier_ot_universal_reapers_scythe extends BaseModifier {
    private dmgPerHealth = 0.7;
    private noSpellAmp = false;
    private scythePfx?: ParticleID;

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsStunDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPurgeException(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        return "necrolyte_reapers_scythe";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (M.universalScytheStates ??= {
            [ModifierState.STUNNED]: true,
        });
    }

    private cleanupScythePfx(): void {
        if (this.scythePfx !== undefined) {
            ParticleManager.DestroyParticle(this.scythePfx, false);
            ParticleManager.ReleaseParticleIndex(this.scythePfx);
            this.scythePfx = undefined;
        }
    }

    public configureScythe(dmgPerHp: number, pfx?: ParticleID, noSpellAmp = false): void {
        if (dmgPerHp > 0) {
            this.dmgPerHealth = dmgPerHp;
        }
        this.noSpellAmp = noSpellAmp === true;
        if (pfx !== undefined) {
            this.cleanupScythePfx();
            this.scythePfx = pfx;
            if (IsServer()) {
                this.StartIntervalThink(0.8);
            }
        }
    }

    OnIntervalThink(): void {
        if (!IsServer()) return;
        this.cleanupScythePfx();
        this.StartIntervalThink(-1);
    }

    OnDestroy(): void {
        if (!IsServer()) return;
        this.cleanupScythePfx();
        const victim = this.GetParent();
        const caster = this.GetCaster();
        const ab = this.GetAbility();
        const hub = M.getServerEventHub();
        if (
            victim === undefined ||
            victim.IsNull() ||
            !victim.IsAlive() ||
            caster === undefined ||
            caster.IsNull() ||
            (hub?.isUnitInActiveCombat !== undefined && !hub.isUnitInActiveCombat(caster, true))
        ) {
            return;
        }
        const missingHp = Math.max(0, victim.GetMaxHealth() - victim.GetHealth());
        const dmg = missingHp * this.dmgPerHealth;
        if (dmg > 0) {
            const sOpts = M.scytheDmgOpts;
            sOpts.victim = victim;
            sOpts.attacker = caster;
            sOpts.damage = dmg;
            sOpts.damage_type = DamageTypes.MAGICAL;
            sOpts.damage_flags = this.noSpellAmp ? DamageFlag.NO_SPELL_AMPLIFICATION : DamageFlag.NONE;
            sOpts.ability = ab !== undefined && !ab.IsNull() ? ab : undefined;
            ApplyDamage(sOpts);
            sOpts.victim = undefined as unknown as CDOTA_BaseNPC;
            sOpts.attacker = undefined as unknown as CDOTA_BaseNPC;
            sOpts.ability = undefined;
        }
    }
}

/** Elder Titan Scepter grants debuff immunity without additional resistance. */
@registerModifier(MOD_FILE)
export class modifier_ot_universal_et_scepter_immunity extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        return "elder_titan_ancestral_spirit";
    }
    GetEffectName(): string {
        return "particles/items_fx/black_king_bar_avatar.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (M.universalEtScepterImmStates ??= {
            [ModifierState.DEBUFF_IMMUNE]: true,
        });
    }

}

/** `@both` Pangolier Shield Crash `ConsideredHero=0` all-damage barrier (`INCOMING_DAMAGE_CONSTANT`). */
@registerModifier(MOD_FILE)
export class modifier_ot_universal_shield_crash_barrier extends UnitAmountModifier {

    IsHidden(): boolean {
        return this.amount <= 0;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        return "pangolier_shield_crash";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.universalShieldCrashFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT]);
    }
    GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
        if (!IsServer()) return event?.report_max ? this.maximumAmount : this.amount;
        const flags = (event as (ModifierAttackEvent & { damage_flags?: number }) | undefined)?.damage_flags ?? 0;
        if ((flags & DamageFlag.HPLOSS) !== 0) return 0;
        const cur = this.amount;
        const dmg = event?.damage ?? 0;
        if (cur <= 0 || dmg <= 0) return 0;
        const absorbed = Math.min(cur, dmg);
        const rem = cur - absorbed;
        if (rem <= 0) {
            this.setAmount(0);
            this.Destroy();
        } else {
            this.setAmount(rem);
        }
        return -absorbed;
    }
}

/** `@both` Void Spirit Resonant Pulse `ConsideredHero=0` physical-damage barrier (`INCOMING_PHYSICAL_DAMAGE_CONSTANT`). */
@registerModifier(MOD_FILE)
export class modifier_ot_universal_resonant_pulse_barrier extends UnitAmountModifier {

    IsHidden(): boolean {
        return this.amount <= 0;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        return "void_spirit_resonant_pulse";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.universalResonantPulseFuncs ??= [ModifierFunction.INCOMING_PHYSICAL_DAMAGE_CONSTANT]);
    }
    GetModifierIncomingPhysicalDamageConstant(event: ModifierAttackEvent): number {
        if (!IsServer()) return event?.report_max ? this.maximumAmount : this.amount;
        if (event === undefined || event.damage_type !== DamageTypes.PHYSICAL) return 0;
        const flags = (event as ModifierAttackEvent & { damage_flags?: number }).damage_flags ?? 0;
        if ((flags & DamageFlag.HPLOSS) !== 0) return 0;
        const cur = this.amount;
        const dmg = event.damage ?? 0;
        if (cur <= 0 || dmg <= 0) return 0;
        const absorbed = Math.min(cur, dmg);
        const rem = cur - absorbed;
        if (rem <= 0) {
            this.setAmount(0);
            this.Destroy();
        } else {
            this.setAmount(rem);
        }
        return -absorbed;
    }
}

// ============================================================================
/** Lifecycle bridge for a single equipped spell. Its status effects own their visible state. */
@registerModifier(MOD_FILE)
export class modifier_ot_mutator_slot_driver extends OtMutationDriverModifier {
    override IsHidden(): boolean {
        return true;
    }
    override GetAttributes(): ModifierAttribute {
        return (
            ModifierAttribute.MULTIPLE |
            ModifierAttribute.PERMANENT |
            ModifierAttribute.IGNORE_INVULNERABLE
        );
    }
    GetPriority(): ModifierPriority {
        return ModifierPriority.HIGH;
    }
    GetTexture(): string {
        return "pugna_oblivion_savant";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.slotDriverFuncs ??= [ModifierFunction.ON_RESPAWN]);
    }
    OnRespawn(event: ModifierUnitEvent): void {
        if (!IsServer()) return;
        if (event.unit === this.GetParent()) {
            getOmgArbiterBridge()?.onDriverOwnerRespawned?.(this);
        }
    }

    OnCreated(params: object): void {
        if (!IsServer()) return;
        getOmgArbiterBridge()?.onDriverCreated?.(this, params);
    }

    override OnMutationEquipped(slotId: OmgSlotId, runtimeAbility: CDOTABaseAbility, variantId?: string): void {
        if (!IsServer()) return;
        this.boundSlotId = slotId;
        if (variantId !== undefined) {
            this.boundVariantId = variantId;
        }
        getOmgArbiterBridge()?.onDriverEquipped?.(this, slotId, runtimeAbility, variantId);
    }

    override OnMutationUnequipped(slotId: OmgSlotId): void {
        if (!IsServer()) return;
        getOmgArbiterBridge()?.onDriverUnequipped?.(this, slotId);
    }

    override ResetPrepPracticeState(): void {
        if (!IsServer()) return;
        getOmgArbiterBridge()?.onDriverResetPrepState?.(this);
    }

    rebindHubSubscriptions(): void {
        if (!IsServer()) return;
        getOmgArbiterBridge()?.onDriverRebindHub?.(this);
    }

    OnIntervalThink(): void {
        if (!IsServer()) return;
        getOmgArbiterBridge()?.onDriverThink?.(this);
    }

    OnDestroy(): void {
        if (!IsServer()) return;
        getOmgArbiterBridge()?.onDriverDestroyed?.(this);
    }

}

/** `@both` Pooled Astral Hero Phantom visual & isolation state (`status_effect_ancestral_spirit.vpcf` @ priority `20010` + translucent render). */
@registerModifier(MOD_FILE)
export class modifier_ot_mutator_phantom_visual extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT | ModifierAttribute.IGNORE_INVULNERABLE;
    }
    StatusEffectPriority(): ModifierPriority {
        return 20010 as ModifierPriority;
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_ancestral_spirit.vpcf";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (M.phantomStates ??= {
            [ModifierState.OUT_OF_GAME]: true,
            [ModifierState.INVULNERABLE]: true,
            [ModifierState.UNTARGETABLE]: true,
            [ModifierState.UNSELECTABLE]: true,
            [ModifierState.NO_TEAM_SELECT]: true,
            [ModifierState.NO_HEALTH_BAR]: true,
            [ModifierState.NOT_ON_MINIMAP]: true,
            [ModifierState.NO_UNIT_COLLISION]: true,
            [ModifierState.COMMAND_RESTRICTED]: true,
            [ModifierState.DISARMED]: true,
            [ModifierState.SILENCED]: true,
            [ModifierState.PASSIVES_DISABLED]: true,
            [ModifierState.ROOTED]: true,
            [ModifierState.FLYING_FOR_PATHING_PURPOSES_ONLY]: true,
        });
    }
}

/**
 * `@both` Pooled Invisible Stand Caster state (`+5000` cast range, `100%` instant cast point, `360°` cast angle,
 * `0` mana/CD gate, untargetable, with signed owner amplification in a separate field).
 * `StackCount === 0` = locked (`COMMAND_RESTRICTED`); `StackCount > 0` (`bit 0 = 1`) = unlocked.
 */
@registerModifier(MOD_FILE)
export class modifier_ot_mutator_stand_state extends UnitAmountModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT | ModifierAttribute.IGNORE_INVULNERABLE;
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.standFuncs ??= [
            ModifierFunction.CAST_RANGE_BONUS_STACKING,
            ModifierFunction.CASTTIME_PERCENTAGE,
            ModifierFunction.IGNORE_CAST_ANGLE,
            ModifierFunction.MANACOST_PERCENTAGE_STACKING,
            ModifierFunction.COOLDOWN_PERCENTAGE,
            ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
        ]);
    }
    GetModifierCastRangeBonusStacking(): number {
        return 5000;
    }
    GetModifierPercentageCasttime(): number {
        return 100;
    }
    GetModifierIgnoreCastAngle(): 0 | 1 {
        return 1;
    }
    GetModifierPercentageManacostStacking(): number {
        return 100;
    }
    GetModifierPercentageCooldown(): number {
        return 100;
    }
    GetModifierSpellAmplify_Percentage(): number {
        return (this.GetStackCount() & 1) !== 0 ? this.amount : 0;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if ((this.GetStackCount() & 1) !== 0) {
            return (M.standStatesUnlocked ??= {
                [ModifierState.OUT_OF_GAME]: true,
                [ModifierState.INVULNERABLE]: true,
                [ModifierState.MAGIC_IMMUNE]: true,
                [ModifierState.ATTACK_IMMUNE]: true,
                [ModifierState.UNTARGETABLE]: true,
                [ModifierState.UNSELECTABLE]: true,
                [ModifierState.NO_TEAM_SELECT]: true,
                [ModifierState.NO_HEALTH_BAR]: true,
                [ModifierState.NOT_ON_MINIMAP]: true,
                [ModifierState.NO_UNIT_COLLISION]: true,
                [ModifierState.DISARMED]: true,
                [ModifierState.FLYING_FOR_PATHING_PURPOSES_ONLY]: true,
            });
        }
        return (M.standStatesLocked ??= {
            [ModifierState.OUT_OF_GAME]: true,
            [ModifierState.INVULNERABLE]: true,
            [ModifierState.MAGIC_IMMUNE]: true,
            [ModifierState.ATTACK_IMMUNE]: true,
            [ModifierState.UNTARGETABLE]: true,
            [ModifierState.UNSELECTABLE]: true,
            [ModifierState.NO_TEAM_SELECT]: true,
            [ModifierState.NO_HEALTH_BAR]: true,
            [ModifierState.NOT_ON_MINIMAP]: true,
            [ModifierState.NO_UNIT_COLLISION]: true,
            [ModifierState.COMMAND_RESTRICTED]: true,
            [ModifierState.DISARMED]: true,
            [ModifierState.FLYING_FOR_PATHING_PURPOSES_ONLY]: true,
        });
    }
}

/** All-damage barrier with an independently consumed balance. */
@registerModifier(MOD_FILE)
export class modifier_ot_mutator_astral_shield extends UnitAmountModifier {
    IsHidden(): boolean {
        return this.amount <= 0;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        return "abaddon_aphotic_shield";
    }
    OnDestroy(): void {
        super.OnDestroy();
        if (IsServer()) {
            getOmgArbiterBridge()?.onAstralShieldDestroyed?.(this.GetParent(), this);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.astralShieldFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT, ModifierFunction.TOOLTIP]);
    }
    OnTooltip(): number {
        return Math.max(0, this.amount);
    }
    GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
        if (!IsServer()) return event?.report_max ? this.maximumAmount : this.amount;
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) {
            return 0;
        }
        const bridge = getOmgArbiterBridge();
        if (bridge !== undefined && bridge.absorbAstralShieldDamage !== undefined) {
            const raw = bridge.absorbAstralShieldDamage(parent, event, this);
            return raw === 0 ? 0 : -Math.abs(raw);
        }
        const cur = this.amount;
        const dmg = event !== undefined ? (event.damage ?? 0) : 0;
        if (cur <= 0 || dmg <= 0) {
            return 0;
        }
        const absorbed = Math.min(cur, dmg);
        const rem = cur - absorbed;
        if (rem <= 0) {
            this.setAmount(0);
            this.Destroy();
        } else {
            this.setAmount(rem);
        }
        return -absorbed;
    }
}

export function computeCommanderTotalAoe(cmd: CDOTA_BaseNPC_Hero): number {
    if (!IsServer()) return 0;
    const sqMod = cmd.FindModifierByName("modifier_ot_squad_stats") as
        | { GetModifierAoEBonusConstantStacking?: () => number }
        | undefined;
    const sqAoe =
        sqMod !== undefined && typeof sqMod.GetModifierAoEBonusConstantStacking === "function"
            ? (sqMod.GetModifierAoEBonusConstantStacking() ?? 0)
            : 0;
    let extraAoe = cmd.HasModifier("modifier_item_bloodstone") ? 75 : 0;
    const allMods = cmd.FindAllModifiers();
    for (let i = 0; i < allMods.length; i++) {
        const m = allMods[i] as unknown as {
            IsNull?: () => boolean;
            GetName?: () => string;
            GetModifierAoEBonusConstantStacking?: () => number;
        };
        if (m === undefined || (typeof m.IsNull === "function" && m.IsNull())) continue;
        const nm = typeof m.GetName === "function" ? m.GetName() : "";
        if (
            nm === "modifier_ot_squad_stats" ||
            nm === "modifier_ot_squad_range_util" ||
            nm === "modifier_ot_mutator_slot_driver"
        ) continue;
        if (typeof m.GetModifierAoEBonusConstantStacking === "function") {
            const v = m.GetModifierAoEBonusConstantStacking();
            if (typeof v === "number" && v > 0) {
                extraAoe += v;
            }
        }
    }
    return Math.max(0, sqAoe + extraAoe);
}
