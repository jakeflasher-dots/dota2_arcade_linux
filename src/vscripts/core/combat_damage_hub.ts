/** Centralized `SetDamageFilter` + `O(1)` `UnitStateSoA` & `unitCombatRegistry[entindex]` hub for relic dodge/mitigations/procs, baked enemy stat parity, `1 HP` clamp, mana gain, Focus Mark, omnivamp/reflect, and `ot_combat_stats`. */

import { ACTIVE_ITEM_SLOTS } from "../shared/equipment_slots";
import * as Relic from "../shared/legacy_relics";
import * as Tw from "../items/ot_timewarped_common";
import { BALANCE } from "../data/balance_generated";
import { numberText } from "./numeric_text";
import { EDICT_PARAMS_GEN } from "../data/edict_params_generated";
import * as EvHub from "../units/combat_event_hub";
import { OmgHooks } from "../omg/omg_hooks_bridge";
import * as AmpDamp from "./attr_amp_damping_catalog";
import { CUSTOM_ITEM_POTENCY_CFG_GEN } from "../shared/item_potency_specials_shared";
import { ICE_BLAST_MOD_NAMES, hasIceBlastHealBlock } from "../shared/ice_blast";
import { OverhaulHooks } from "./overhaul_hooks_bridge";
import * as SoA from "./unit_state_soa";
import {
    getEffectiveAttrItemPotencyFrac,
    getEffectiveAttrSpellAmpFrac,
    registerLiveSpellAmpInvalidator,
} from "./temp_attr_ledger";
import * as PerfTrace from "./perf_trace";
import { SeededRng } from "./seeded_rng";
import { reloadable } from "../lib/tstl-utils";

const mathFloor = math.floor;
const mathMin = math.min;
const mathMax = math.max;

interface OtLuaPendingDmgBridge {
    __otLuaDmgFlagDepth?: number;
    __otLuaDmgFlags?: number;
    __otLuaDmgEchoPure?: boolean;
    __otLuaDmgPreScaled?: boolean;
    __otLuaDmgWOverride?: number;
    __otLuaDmgAttackerIdx?: number;
    __otLuaDmgVictimIdx?: number;
    __otLuaDmgItemIdx?: number;
    __otAwaitingItemFilter?: boolean;
    __otLuaDmgSynthKey?: string;
}

const gLuaDmgBridge = globalThis as unknown as OtLuaPendingDmgBridge;

function matchesLuaPendingDmgBridge(aIdx: number, vIdx: number, infIdx?: number): boolean {
    if ((gLuaDmgBridge.__otLuaDmgFlagDepth ?? 0) <= 0) return false;
    if (gLuaDmgBridge.__otLuaDmgAttackerIdx !== undefined && gLuaDmgBridge.__otLuaDmgAttackerIdx !== aIdx) return false;
    if (gLuaDmgBridge.__otLuaDmgVictimIdx !== undefined && gLuaDmgBridge.__otLuaDmgVictimIdx !== vIdx) return false;
    if (infIdx === undefined) return true;
    const bridgeInf = gLuaDmgBridge.__otLuaDmgItemIdx;
    if (bridgeInf === -1) return infIdx <= 0;
    return bridgeInf === undefined || bridgeInf === infIdx;
}

// A scripted hazard has a source key but no ability entity. Keep the actual
// entity check separate, so no lookup is attempted for a synthetic index.
function hasScriptedSource(attacker: number, victim: number): boolean {
    const key = gLuaDmgBridge.__otLuaDmgSynthKey;
    return key !== undefined && key !== "" && matchesLuaPendingDmgBridge(attacker, victim);
}

const FX_BANISH_BURST = "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_prison_end_dmg.vpcf";
const FX_ITEM_ATK_LIFESTEAL = "particles/econ/items/drow/drow_arcana/drow_arcana_lifesteal.vpcf";
const FX_ITEM_SPELL_LIFESTEAL = "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_spell_lifesteal_v2.vpcf";

const ZERO_MANA_ARCANE_ESSENCE_SPELLS: Readonly<Record<string, true>> = {
    antimage_mana_void: true,
    nyx_assassin_jolt: true,
    medusa_mystic_snake: true,
};

const POISON_CUT_MODIFIERS_BY_SOURCE: Readonly<Record<string, readonly string[]>> = {
    venomancer_poison_sting: ["modifier_venomancer_poison_sting_debuff", "modifier_venomancer_poison_sting"],
    venomancer_plague_ward: ["modifier_venomancer_poison_sting_debuff", "modifier_venomancer_poison_sting"],
    venomancer_venomous_gale: ["modifier_venomancer_venomous_gale"],
    venomancer_poison_nova: ["modifier_venomancer_poison_nova"],
    venomancer_noxious_plague: ["modifier_venomancer_poison_nova", "modifier_venomancer_noxious_plague"],
    viper_poison_attack: ["modifier_viper_poison_attack_slow"],
    viper_corrosive_skin: ["modifier_viper_corrosive_skin_slow"],
    viper_viper_strike: ["modifier_viper_viper_strike_slow"],
    ancient_apparition_ice_blast: ["modifier_ice_blast", "modifier_ancient_apparition_ice_blast"],
    ot_ancient_apparition_ice_blast: ["modifier_ot_oh_aa_frostbite_curse"],
    item_ot_tw_shivas_guard: ["modifier_ot_tw_shivas_aura", "modifier_ot_tw_shivas_blast_slow"],
    item_skadi: ["modifier_item_skadi_slow", "modifier_ot_tw_skadi_spell_frost", "modifier_ot_skadi_ice_blast"],
    item_ot_tw_spirit_vessel: ["modifier_ot_tw_spirit_vessel_damage", "modifier_spirit_vessel_damage"],
    item_spirit_vessel: ["modifier_spirit_vessel_damage", "modifier_ot_tw_spirit_vessel_damage"],
    item_orb_of_venom: ["modifier_ot_relic_orb_of_venom_poison"],
    rubick_spell_steal: [
        "modifier_venomancer_poison_sting_debuff",
        "modifier_venomancer_poison_sting",
        "modifier_venomancer_venomous_gale",
        "modifier_venomancer_poison_nova",
        "modifier_venomancer_noxious_plague",
        "modifier_viper_poison_attack_slow",
        "modifier_viper_corrosive_skin_slow",
        "modifier_viper_viper_strike_slow",
        "modifier_ice_blast",
        "modifier_ancient_apparition_ice_blast",
        "modifier_ot_oh_aa_frostbite_curse",
    ],
    ot_rubick_spell_steal: [
        "modifier_venomancer_poison_sting_debuff",
        "modifier_venomancer_poison_sting",
        "modifier_venomancer_venomous_gale",
        "modifier_venomancer_poison_nova",
        "modifier_venomancer_noxious_plague",
        "modifier_viper_poison_attack_slow",
        "modifier_viper_corrosive_skin_slow",
        "modifier_viper_viper_strike_slow",
        "modifier_ice_blast",
        "modifier_ancient_apparition_ice_blast",
        "modifier_ot_oh_aa_frostbite_curse",
        "modifier_ot_oh_rubick_unravel_debuff",
    ],
    ot_winter_wyvern_winters_curse: ["modifier_ot_oh_wyvern_rime_curse"],
    ot_shadow_demon_disruption: ["modifier_ot_oh_sd_fractured_root"],
    ot_pugna_decrepify: ["modifier_ot_oh_pugna_nether_veil"],
    ot_terrorblade_sunder: ["modifier_ot_oh_tb_soul_contract_debuff"],
};

const ROUND_STATUS_SOURCES = {
    frostBySource: {
        item_skadi: ["modifier_item_skadi_slow", "modifier_ot_tw_skadi_spell_frost", "modifier_ot_skadi_ice_blast"],
        item_ot_tw_shivas_guard: ["modifier_ot_tw_shivas_aura", "modifier_ot_tw_shivas_blast_slow"],
        crystal_maiden_frostbite: ["modifier_crystal_maiden_frostbite"],
        crystal_maiden_crystal_nova: ["modifier_crystal_maiden_crystal_nova"],
        crystal_maiden_freezing_field: ["modifier_crystal_maiden_freezing_field_slow"],
        lich_frost_nova: ["modifier_lich_frostnova_slow"],
        lich_sinister_gaze: ["modifier_lich_sinister_gaze"],
        ancient_apparition_cold_feet: ["modifier_ancient_apparition_cold_feet"],
        ancient_apparition_ice_vortex: ["modifier_ancient_apparition_ice_vortex"],
        ancient_apparition_chilling_touch: ["modifier_ancient_apparition_chilling_touch_slow"],
        ancient_apparition_ice_blast: ["modifier_ancient_apparition_ice_blast"],
        ot_ancient_apparition_ice_blast: ["modifier_ot_oh_aa_frostbite_curse"],
        drow_ranger_frost_arrows: ["modifier_drow_ranger_frost_arrows_slow"],
        jakiro_dual_breath: ["modifier_jakiro_dual_breath_slow"],
        jakiro_ice_path: ["modifier_jakiro_ice_path_stun"],
        tusk_frozen_sigil: ["modifier_tusk_frozen_sigil_aura"],
        rubick_spell_steal: [
            "modifier_crystal_maiden_frostbite",
            "modifier_crystal_maiden_crystal_nova",
            "modifier_crystal_maiden_freezing_field_slow",
            "modifier_lich_frostnova_slow",
            "modifier_lich_sinister_gaze",
            "modifier_ancient_apparition_cold_feet",
            "modifier_ancient_apparition_ice_vortex",
            "modifier_ancient_apparition_chilling_touch_slow",
            "modifier_ancient_apparition_ice_blast",
            "modifier_ot_oh_aa_frostbite_curse",
            "modifier_drow_ranger_frost_arrows_slow",
            "modifier_jakiro_dual_breath_slow",
            "modifier_jakiro_ice_path_stun",
            "modifier_tusk_frozen_sigil_aura",
        ],
        ot_rubick_spell_steal: [
            "modifier_crystal_maiden_frostbite",
            "modifier_crystal_maiden_crystal_nova",
            "modifier_crystal_maiden_freezing_field_slow",
            "modifier_lich_frostnova_slow",
            "modifier_lich_sinister_gaze",
            "modifier_ancient_apparition_cold_feet",
            "modifier_ancient_apparition_ice_vortex",
            "modifier_ancient_apparition_chilling_touch_slow",
            "modifier_ancient_apparition_ice_blast",
            "modifier_ot_oh_aa_frostbite_curse",
            "modifier_drow_ranger_frost_arrows_slow",
            "modifier_jakiro_dual_breath_slow",
            "modifier_jakiro_ice_path_stun",
            "modifier_tusk_frozen_sigil_aura",
        ],
    } as Readonly<Record<string, readonly string[]>>,
    m28FrostMods: ["modifier_ot_mutator_o28_rime", "modifier_ot_mutator_o28_freeze"] as readonly string[],
    extraPoisonAbilities: {
        viper_corrosive_skin: true,
        viper_viper_strike: true,
        viper_nethertoxin: true,
        alchemist_corrosive_weaponry: true,
        item_orb_of_venom: true,
    } as Readonly<Record<string, true | undefined>>,
    isPoisonAbility(abName: string): boolean {
        return (
            ROUND_STATUS_SOURCES.extraPoisonAbilities[abName] === true ||
            abName.indexOf("venomancer") >= 0 ||
            abName.indexOf("poison") >= 0
        );
    },
};

export interface CombatStatSeedRow {
    key: string;
    label: string;
    heroName: string;
    iconName: string;
    isHero: boolean;
}

type DamageSourceKind = "a" | "i" | "k";

interface DamageSourceAccum {
    total: number;
    phys: number;
    mag: number;
    pure: number;
    hits: number;
    kind: DamageSourceKind;
}

interface InternalStatAccum {
    key: string;
    label: string;
    heroName: string;
    iconName: string;
    isHero: boolean;
    dealtPhys: number;
    dealtMag: number;
    dealtPure: number;
    takenTotal: number;
    takenPhys: number;
    takenMag: number;
    takenPure: number;
    takenReflect: number;
    healedTotal: number;
    healCutBlocked: number;
    sources: Record<string, DamageSourceAccum | undefined>;
    takenSources: Record<string, DamageSourceAccum | undefined>;
    healSources: Record<string, DamageSourceAccum | undefined>;
}

export interface CombatUnitEntry {
    entindex?: number;
    unit: CDOTA_BaseNPC;
    team?: DotaTeam;
    /** Stat row key in `ot_combat_stats` ("commander" or "" for enemies). */
    statKey?: string;
    label?: string;
    heroName?: string;
    iconName?: string;
    isHero?: boolean;
    isCommander?: boolean;
    /** Clamp lethal damage at `1 HP` and banish persistent unit (or fire `onLethalClamp`). */
    clampOneHp?: boolean;
    /** Multiplier on attack/hurt mana gain (default `1.0`). */
    manaRechargeAmp?: number;
    /** Reference max active ability/ult mana cost (auto-resolved on `RegisterUnit` if omitted). */
    ultManaRef?: number;
    /** Grant basic-attack mana inside `CombatDamageHub`. */
    grantAttackMana?: boolean;
    /** Ally/Commander omnivamp % (`0..100`, e.g. Keystone / Swarm / Blood Chalice). */
    omnivampPct?: number;
    /** Enemy `PRISMATIC_CARAPACE` base reflect % (`22` standard). */
    carapaceReflectPct?: number;
    /** Enemy `VAMPIRIC` Edict lifesteal % (`30` standard, reduced by `60%` under poison/heal-cut). */
    vampiricPct?: number;
    /** Apply `modifier_ot_focus_mark` on enemies damaged by this unit (default `true` for Commander). */
    applyFocusMarkOnHit?: boolean;
    /** Optional per-unit lethal clamp callback; returning `true` cancels banish (e.g. Life-Crystal save). */
    onLethalClamp?: (victim: CDOTA_BaseNPC, attacker?: CDOTA_BaseNPC) => boolean | void;

    // Runtime mutable state managed by `CombatDamageHub`:
    poisonCutMod?: CDOTA_Buff;
    poisonCutCheckAt?: number;
    frostChillMod?: CDOTA_Buff;
    frostChillCheckAt?: number;
    defeated?: boolean;
    carapaceShattered?: boolean;
    carapaceSpellAccum?: number;
    lastCarapaceFxTime?: number;
    lastVampFxTime?: number;
    lastAtkManaTime?: number;
    lastFocusMarkTime?: number;
}

interface CombatDamageHubHooks {
    tryCommanderAegis?: (victim: CDOTA_BaseNPC) => boolean;
    /** Optional external combat-phase predicate; combined with `BeginCombatRound` / `EndCombatRound`. */
    isCombatActive?: () => boolean;
    /** Fired when a `clampOneHp` or `isCommander` unit reaches `<= 1 HP`; return `true` to cancel lethal banish. */
    onLethalClamp?: (victim: CDOTA_BaseNPC, entry: CombatUnitEntry | undefined, attacker?: CDOTA_BaseNPC) => boolean | void;
    /** Fired when a `BADGUYS` enemy takes post-mitigation damage in active combat (checks `<= 50%` HP Assassin triggers). */
    onEnemyDamaged?: (
        victim: CDOTA_BaseNPC,
        attacker?: CDOTA_BaseNPC,
        estPostHp?: number,
        maxHp?: number,
    ) => void;
    /** Returns `O(1)` bitmask `KS_FLAG_*` of equipped commander relics. */
    getCommanderTalentFlags?: () => number;
    /** Optional accessor for `commanderHero`. */
    getCommander?: () => CDOTA_BaseNPC_Hero | undefined;
}

function clampNum(v: number, lo: number, hi: number): number {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

const MANA = BALANCE.combat.manaGain;
const AMOUNT = BALANCE.combat.combatAmounts;
const CARRY_CUTOFF = BALANCE.combat.numericRules.damageCarryCutoff;

function resolveUnitUltManaRef(unit: CDOTA_BaseNPC): number {
    let ref = MANA.reference;
    const cnt = mathMin(16, unit.GetAbilityCount());
    for (let i = 0; i < cnt; i++) {
        const ab = unit.GetAbilityByIndex(i);
        if (ab !== undefined && !ab.IsNull() && ab.GetLevel() > 0 && !ab.IsPassive() && !ab.IsHidden()) {
            const cost = ab.GetManaCost(-1);
            if (cost > ref) {
                ref = cost;
            }
        }
    }
    return clampNum(ref, MANA.referenceMin, MANA.referenceMax);
}

function appendUniqueSourceMods(
    out: string[],
    sourceMap: Readonly<Record<string, readonly string[]>>,
    srcName: string,
): void {
    const list = sourceMap[srcName];
    if (list === undefined) return;
    for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (out.indexOf(m) < 0) {
            out.push(m);
        }
    }
}

const NATIVE_LETHAL_PROTECTION_MODIFIERS: string[] = [
    "modifier_dazzle_shallow_grave",
    "modifier_abaddon_borrowed_time",
    "modifier_oracle_false_promise_timer",
    "modifier_troll_warlord_battle_trance",
    "modifier_ot_overhaul_troll_free_trance",
    "modifier_skeleton_king_reincarnation_scepter_active",
    "modifier_ot_tw_sny_undying",
];

function hasCoreNativeLethalProtection(victim: CDOTA_BaseNPC): boolean {
    if (victim.IsReincarnating()) {
        return true;
    }
    const willReinc = (victim as CDOTA_BaseNPC_Hero & { WillReincarnate?: () => boolean }).WillReincarnate;
    if (typeof willReinc === "function" && willReinc.call(victim) === true) {
        return true;
    }
    for (let i = 0; i < NATIVE_LETHAL_PROTECTION_MODIFIERS.length; i++) {
        if (victim.HasModifier(NATIVE_LETHAL_PROTECTION_MODIFIERS[i])) {
            return true;
        }
    }
    const isRealNonIllusionHero =
        typeof victim.IsRealHero === "function" && victim.IsRealHero() && !victim.IsIllusion();
    if (isRealNonIllusionHero) {
        if (Tw.hasHelmWraith(victim)) return true;
        if (victim.HasModifier("modifier_skeleton_king_reincarnation_scepter")) {
            return true;
        }
        if (!victim.PassivesDisabled() && victim.HasAbility("skeleton_king_vampiric_spirit")) {
            const vs = victim.FindAbilityByName("skeleton_king_vampiric_spirit");
            if (vs !== undefined && !vs.IsNull() && vs.GetLevel() > 0 && vs.IsActivated()) {
                return true;
            }
        }
    }
    if (!victim.PassivesDisabled() && victim.HasAbility("abaddon_borrowed_time")) {
        const bt = victim.FindAbilityByName("abaddon_borrowed_time");
        if (bt !== undefined && !bt.IsNull() && bt.GetLevel() > 0 && bt.IsActivated() && bt.IsCooldownReady()) {
            return true;
        }
    }
    if (victim.HasAbility("skeleton_king_reincarnation")) {
        const reinc = victim.FindAbilityByName("skeleton_king_reincarnation");
        if (
            reinc !== undefined &&
            !reinc.IsNull() &&
            reinc.GetLevel() > 0 &&
            reinc.IsActivated() &&
            reinc.IsCooldownReady() &&
            victim.GetMana() >= reinc.GetManaCost(-1)
        ) {
            return true;
        }
    }
    return false;
}

/** These permanent items spend a shared per-name bank. Only duplicate copies need a second pass. */
function spendRoundSave(victim: CDOTA_BaseNPC, item: CDOTA_Item, copies: number): void {
    const next = mathMax(0, item.GetCurrentCharges() - 1);
    item.SetCurrentCharges(next);
    if (copies <= 1) return;
    const name = item.GetAbilityName();
    for (const slot of ACTIVE_ITEM_SLOTS) {
        const other = victim.GetItemInSlot(slot);
        if (other && !other.IsNull() && other !== item && other.GetAbilityName() === name) {
            other.SetCurrentCharges(mathMin(next, other.GetCurrentCharges()));
        }
    }
}

/** Native protections run first, then Ash, Commander respawns and finally Helm. */
function tryPreventDeath(
    victim: CDOTA_BaseNPC,
    maxHp: number,
    attacker: CDOTA_BaseNPC | undefined,
    hooks: CombatDamageHubHooks,
): boolean {
    if (victim.IsIllusion()) return false;
    const commander = victim === hooks.getCommander?.();
    if (commander && victim.HasModifier("modifier_ot_commander_rebirth")) return true;
    if (!victim.HasInventory()) return false;
    let ash: CDOTA_Item | undefined;
    let helm: CDOTA_Item | undefined;
    let ashCopies = 0;
    let helmCopies = 0;
    for (const slot of ACTIVE_ITEM_SLOTS) {
        const it = victim.GetItemInSlot(slot);
        if (!it || it.IsNull()) continue;
        const name = it.GetAbilityName();
        if (name === "item_phoenix_ash") {
            ashCopies++;
            if (!ash && it.GetCurrentCharges() > 0 && !Tw.isEquipmentMuted(it, victim, slot)) ash = it;
        } else if (name === "item_helm_of_the_undying") {
            helmCopies++;
            if (!helm && it.GetCurrentCharges() > 0 && !Tw.isEquipmentMuted(it, victim, slot)) helm = it;
        }
    }

    // Spend a recovery before borrowing time. Only one save may answer this damage packet.
    if (ash) {
        const healthPct = mathMax(0, mathMin(100, ash.GetSpecialValueFor("health_pct")));
        spendRoundSave(victim, ash, ashCopies);
        victim.Purge(false, true, false, false, false);
        const targetHp = mathMax(1, maxHp * (healthPct / 100));
        victim.SetHealth(1);
        victim.Heal(targetHp - 1, ash);
        if (victim.GetHealth() < targetHp) victim.SetHealth(targetHp);
        const abCnt = victim.GetAbilityCount();
        for (let i = 0; i < abCnt; i++) {
            const ab = victim.GetAbilityByIndex(i);
            if (ab && !ab.IsNull() && !ab.IsItem() && ab.GetLevel() > 0 &&
                ab.GetAbilityType() !== AbilityTypes.ULTIMATE) ab.EndCooldown();
        }
        if (EvHub.UnitEventHub.canSpawnFX()) {
            const pfx = ParticleManager.CreateParticle(
                "particles/units/heroes/hero_phoenix/phoenix_supernova_reborn.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                victim,
            );
            ParticleManager.ReleaseParticleIndex(pfx);
        }
        EvHub.UnitEventHub.emitCombatSound("Hero_Phoenix.SuperNova.Explode", victim);
        return true;
    }
    if (commander && hooks.tryCommanderAegis?.(victim)) return true;
    if (!helm || !victim.IsRealHero()) return false;
    const duration = helm.GetSpecialValueFor("duration");
    if (duration <= 0) return false;
    const form = victim.AddNewModifier(victim, helm, "modifier_ot_helm_wraith", { duration }) as Tw.HelmWraithState | undefined;
    if (!form || form.IsNull()) return false;
    form.lethalAttacker = attacker;
    spendRoundSave(victim, helm, helmCopies);
    victim.SetHealth(1);
    EvHub.UnitEventHub.emitCombatSound("Hero_SkeletonKing.Reincarnate.Ghost", victim);
    return true;
}

function purgeBloodLedgerOnVictim(victim?: CDOTA_BaseNPC): void {
    const fn = (globalThis as { __otPurgeBloodLedgerDebt?: (v?: CDOTA_BaseNPC) => void }).__otPurgeBloodLedgerDebt;
    if (fn !== undefined) {
        fn(victim);
    }
}

const FOCUS_MARK_KV = { duration: BALANCE.combat.focusMarkDurationSec };
const ARMOR_VERDICT_SHRED_KV = { duration: 0, armor: 0, cap: 0 };
const FORMAT_SRC_NAMES: string[] = [];
let sortSourcesRef: Record<string, DamageSourceAccum | undefined> = {};
function compareDamageSources(this: void, a: string, b: string): boolean {
    const ta = sortSourcesRef[a]!.total;
    const tb = sortSourcesRef[b]!.total;
    if (ta !== tb) return ta > tb;
    return a < b;
}

@reloadable
export class CombatDamageHub {
    private filterInstalled = false;
    private combatActive = false;
    private dmgFilterCallsWindow = 0;
    private currentRound = 1;
    private dirty = false;
    private hooks: CombatDamageHubHooks = {};
    private unitCombatRegistry: Record<number, CombatUnitEntry | undefined> = {};
    private lastAtkManaByEnt: Record<number, number | undefined> = {};
    private allyStatKeyCache: Record<number, string | undefined> = {};
    private inflictorEntCache: Record<number, CBaseEntity | undefined> = {};
    private inflictorNameCache: Record<number, string | undefined> = {};
    private inflictorIsItemCache: Record<number, boolean | undefined> = {};
    private inDamageFilterDepth = 0;
    private curInfIdx = -1;
    private curInfName = "";
    private curInfKind: DamageSourceKind = "a";
    private curInfEnt: CBaseEntity | undefined;
    private manaBreakBodyByEnt: Record<number, CDOTA_BaseNPC | undefined> = {};
    private manaBreakBuildByEnt: Record<number, number | undefined> = {};
    private manaBreakAbByEnt: Record<number, CDOTABaseAbility | boolean | undefined> = {};
    /** Break can apply between damage events within the same engine frame.
     * Only the transient native reading expires. The permanent build stays intact. */
    public InvalidateLiveSpellAmp(idx: number): void {
        if (idx >= 0) this.ampCacheFrameByEnt[idx] = undefined;
        this.boundAmpFrame = -1;
    }

    private ampCacheBodyByEnt: Record<number, CDOTA_BaseNPC | undefined> = {};
    private ampCacheFrameByEnt: Record<number, number | undefined> = {};
    private ampCacheBuildByEnt: Record<number, number | undefined> = {};
    private ampCacheCombatRevByEnt: Record<number, number | undefined> = {};
    // A multi-target cast shares the same bound modifiers within this frame.
    private boundAmpFrame = -1;
    private boundAmpBuild = -1;
    private boundAmpCombatRev = -1;
    private boundAmpSource?: CDOTA_BaseNPC;
    private boundAmpAbility?: CDOTABaseAbility;
    private boundAmpValue = 0;
    private ampCacheSRawByEnt: Record<number, number | undefined> = {};
    private readonly boundAmpEvScratch: { inflictor?: CDOTABaseAbility } = { inflictor: undefined };
    private lastItemLsFxByEnt: Record<number, number | undefined> = {};
    private activeRoundPoisonMods: string[] = [];
    private activeRoundFrostMods: string[] = [];
    private statRows: Record<string, InternalStatAccum | undefined> = {};
    private commanderEnt: CDOTA_BaseNPC | undefined = undefined;
    private commanderDirectTakenTotal = 0;
    private combatStartTime = 0;
    private combatEndTime = 0;

    // Relic dodge streaks belong to each victim. On-hit cooldowns belong to each attacker/victim pair.
    private prdRng = new SeededRng(73856093);
    private inTalentBonusProc = false;
    private syntheticSourceKey = "";
    private pendingHealTargetIdx = -1;

    public InstallFilter(hooks?: CombatDamageHubHooks): void {
        // script_reload replaces prototypes but preserves existing instances.
        this.ampCacheBodyByEnt ??= {};
        this.ampCacheFrameByEnt ??= {};
        this.ampCacheBuildByEnt ??= {};
        this.ampCacheCombatRevByEnt ??= {};
        this.ampCacheSRawByEnt ??= {};
        this.boundAmpCombatRev ??= -1;
        registerLiveSpellAmpInvalidator((idx: number) => this.InvalidateLiveSpellAmp(idx));
        this.inDamageFilterDepth ??= 0;
        this.curInfIdx ??= -1;
        this.curInfName ??= "";
        this.curInfKind ??= "a";
        this.manaBreakBodyByEnt ??= {};
        this.manaBreakBuildByEnt ??= {};
        this.manaBreakAbByEnt ??= {};
        this.activeRoundPoisonMods ??= [];
        this.activeRoundFrostMods ??= [];
        if (hooks !== undefined) {
            this.hooks = hooks;
        }
        const gEdict = globalThis as {
            __otHasRoundPoisonCut?: (unit: CDOTA_BaseNPC) => boolean;
            __otHasRoundFrostChill?: (unit: CDOTA_BaseNPC) => boolean;
            __otIsPoisonAbility?: (abName: string) => boolean;
            __otCreditHealCutBlocked?: (victim: CDOTA_BaseNPC, blockedAmt: number) => void;
        };
        gEdict.__otHasRoundPoisonCut = (unit: CDOTA_BaseNPC): boolean => {
            const idx = SoA.uEntIdx(unit);
            return this.hasRoundPoisonCut(unit, idx >= 0 ? this.unitCombatRegistry[idx] : undefined, GameRules.GetGameTime());
        };
        gEdict.__otHasRoundFrostChill = (unit: CDOTA_BaseNPC): boolean => {
            const idx = SoA.uEntIdx(unit);
            return this.hasRoundFrostChill(unit, idx >= 0 ? this.unitCombatRegistry[idx] : undefined, GameRules.GetGameTime());
        };
        gEdict.__otIsPoisonAbility = (abName: string): boolean => ROUND_STATUS_SOURCES.isPoisonAbility(abName);
        gEdict.__otCreditHealCutBlocked = (victim: CDOTA_BaseNPC, blockedAmt: number): void => {
            if (blockedAmt <= 0 || victim.IsNull() || victim.GetTeamNumber() !== DotaTeam.GOODGUYS) return;
            const vIdx = SoA.uEntIdx(victim);
            const vCutKey = this.resolveAllyStatKey(vIdx, victim, vIdx >= 0 ? this.unitCombatRegistry[vIdx] : undefined);
            if (vCutKey !== undefined && this.statRows[vCutKey] !== undefined) {
                this.statRows[vCutKey]!.healCutBlocked += blockedAmt;
                this.dirty = true;
            }
        };
        if (this.filterInstalled) {
            return;
        }
        this.filterInstalled = true;
        const mode = GameRules.GetGameModeEntity();
        mode.SetDamageFilter((ev) => this.onDamageFilter(ev), this);
        mode.SetHealingFilter((ev) => this.onHealingFilter(ev), this);
    }

    private isCombatActive(): boolean {
        if (!this.combatActive) {
            return false;
        }
        if (this.hooks.isCombatActive !== undefined) {
            return this.hooks.isCombatActive();
        }
        return true;
    }

    public ConsumeDmgFilterCalls(): number {
        const n = this.dmgFilterCallsWindow;
        this.dmgFilterCallsWindow = 0;
        return n;
    }

    public SetSyntheticSourceKey(key: string): void {
        this.syntheticSourceKey = key;
    }

    public ReseedPrd(seed: number): void {
        (this.prdRng ??= new SeededRng(seed)).reseed(seed);
    }

    /** Seeds `activeRoundPoisonMods` & `activeRoundFrostMods` once per round from the Commander’s abilities, items & mutators (`0` per-hit/tick C++ calls when empty!). */
    public SeedActiveRoundPoisonMods(units: readonly (CDOTA_BaseNPC | undefined)[]): void {
        const poisonOut = (this.activeRoundPoisonMods ??= []);
        const frostOut = (this.activeRoundFrostMods ??= []);
        poisonOut.length = 0;
        frostOut.length = 0;
        for (let uIdx = 0; uIdx < units.length; uIdx++) {
            const u = units[uIdx];
            if (u === undefined || u.IsNull()) continue;
            const abCnt = mathMin(24, u.GetAbilityCount());
            for (let i = 0; i < abCnt; i++) {
                const ab = u.GetAbilityByIndex(i);
                if (ab !== undefined && !ab.IsNull() && ab.GetLevel() > 0) {
                    const abName = ab.GetAbilityName();
                    appendUniqueSourceMods(poisonOut, POISON_CUT_MODIFIERS_BY_SOURCE, abName);
                    appendUniqueSourceMods(frostOut, ROUND_STATUS_SOURCES.frostBySource, abName);
                }
            }
            if (u.HasInventory()) {
                for (const s of ACTIVE_ITEM_SLOTS) {
                    const it = u.GetItemInSlot(s);
                    if (it !== undefined && !it.IsNull()) {
                        const itName = it.GetAbilityName();
                        appendUniqueSourceMods(poisonOut, POISON_CUT_MODIFIERS_BY_SOURCE, itName);
                        appendUniqueSourceMods(frostOut, ROUND_STATUS_SOURCES.frostBySource, itName);
                    }
                }
            }
            const drivers = u.FindAllModifiersByName("modifier_ot_mutator_slot_driver") as (CDOTA_Buff & {
                boundVariantId?: string;
            })[];
            for (let i = 0; i < drivers.length; i++) {
                const drv = drivers[i];
                const vid = drv !== undefined && !drv.IsNull() ? drv.boundVariantId : undefined;
                if (vid !== undefined && (vid.endsWith(":M28") || vid.endsWith(":O28"))) {
                    const m28 = ROUND_STATUS_SOURCES.m28FrostMods;
                    for (let j = 0; j < m28.length; j++) {
                        if (frostOut.indexOf(m28[j]) < 0) frostOut.push(m28[j]);
                    }
                    break;
                }
            }
        }
    }

    private hasRoundPoisonCut(
        unit: CDOTA_BaseNPC,
        entry: CombatUnitEntry | undefined,
        now: number,
    ): boolean {
        const mods = this.activeRoundPoisonMods;
        const len = mods.length;
        if (len === 0) {
            return false;
        }
        if (entry !== undefined) {
            const cachedBuff = entry.poisonCutMod;
            if (cachedBuff !== undefined) {
                if (!cachedBuff.IsNull()) {
                    return true;
                }
                entry.poisonCutMod = undefined;
            }
            if (now < (entry.poisonCutCheckAt ?? -10)) {
                return false;
            }
            for (let i = 0; i < len; i++) {
                const buff = unit.FindModifierByName(mods[i]);
                if (buff !== undefined && !buff.IsNull()) {
                    entry.poisonCutMod = buff;
                    return true;
                }
            }
            entry.poisonCutCheckAt = now + 0.25;
            return false;
        }
        for (let i = 0; i < len; i++) {
            if (unit.HasModifier(mods[i])) {
                return true;
            }
        }
        return false;
    }

    private hasRoundFrostChill(
        unit: CDOTA_BaseNPC,
        entry: CombatUnitEntry | undefined,
        now: number,
    ): boolean {
        const mods = this.activeRoundFrostMods;
        const len = mods !== undefined ? mods.length : 0;
        if (len === 0) {
            return false;
        }
        if (entry !== undefined) {
            const cachedBuff = entry.frostChillMod;
            if (cachedBuff !== undefined) {
                if (!cachedBuff.IsNull()) {
                    return true;
                }
                entry.frostChillMod = undefined;
            }
            if (now < (entry.frostChillCheckAt ?? -10)) {
                return false;
            }
            for (let i = 0; i < len; i++) {
                const buff = unit.FindModifierByName(mods[i]);
                if (buff !== undefined && !buff.IsNull()) {
                    entry.frostChillMod = buff;
                    return true;
                }
            }
            entry.frostChillCheckAt = now + 0.25;
            return false;
        }
        for (let i = 0; i < len; i++) {
            if (unit.HasModifier(mods[i])) {
                return true;
            }
        }
        return false;
    }

    private resetCombatUnitState(): void {
        SoA.UnitStateSoA.healCredits = {};
        SoA.UnitStateSoA.watchedCreditDirty = true;
        for (const [i] of pairs(SoA.UnitStateSoA.dmgCreditBody)) {
            SoA.UnitStateSoA.dmgCredit[i] = 0;
        }
        SoA.UnitStateSoA.dmgCreditBody = {};
        this.syntheticSourceKey = "";
        this.pendingHealTargetIdx = -1;
        this.unitCombatRegistry = {};
        this.lastAtkManaByEnt = {};
        this.allyStatKeyCache = {};
        this.inflictorEntCache = {};
        this.inflictorNameCache = {};
        this.inflictorIsItemCache = {};
        this.inDamageFilterDepth = 0;
        this.curInfIdx = -1;
        this.curInfEnt = undefined;
        this.manaBreakBodyByEnt = {};
        this.manaBreakBuildByEnt = {};
        this.manaBreakAbByEnt = {};
        this.boundAmpSource = undefined;
        this.boundAmpAbility = undefined;
        this.boundAmpFrame = -1;
        this.boundAmpBuild = -1;
        this.boundAmpCombatRev = -1;
        this.ampCacheBodyByEnt = {};
        this.ampCacheFrameByEnt = {};
        this.ampCacheSRawByEnt = {};
        this.ampCacheBuildByEnt = {};
        this.ampCacheCombatRevByEnt = {};
        this.lastItemLsFxByEnt = {};
        (this.activeRoundPoisonMods ??= []).length = 0;
        (this.activeRoundFrostMods ??= []).length = 0;
    }

    public BeginCombatRound(round: number, seedRows?: CombatStatSeedRow[]): void {
        purgeBloodLedgerOnVictim(undefined);
        (globalThis as { __otOnCombatRoundBoundary?: (isStarting: boolean) => void }).__otOnCombatRoundBoundary?.(true);
        this.currentRound = mathMax(1, mathFloor(round));
        (GameRules as unknown as { OT_CurrentRound?: number }).OT_CurrentRound = this.currentRound;
        this.combatActive = true;
        EvHub.setHitDamageFunnelCombatActive(true);
        this.dmgFilterCallsWindow = 0;
        this.combatStartTime = GameRules.GetGameTime();
        this.combatEndTime = 0;
        this.inTalentBonusProc = false;
        this.resetCombatUnitState();
        this.statRows = {};
        this.commanderEnt = undefined;
        this.commanderDirectTakenTotal = 0;
        if (seedRows !== undefined) {
            for (let i = 0; i < seedRows.length; i++) {
                this.seedStatRow(seedRows[i]);
            }
        }
        this.dirty = true;
    }

    public EndCombatRound(): void {
        purgeBloodLedgerOnVictim(undefined);
        (globalThis as { __otOnCombatRoundBoundary?: (isStarting: boolean) => void }).__otOnCombatRoundBoundary?.(false);
        if (this.combatActive) {
            this.combatEndTime = GameRules.GetGameTime();
        }
        this.combatActive = false;
        EvHub.setHitDamageFunnelCombatActive(false);
        this.resetCombatUnitState();
        this.dirty = true;
    }

    public HasPendingStats(): boolean {
        return this.dirty;
    }

    private seedStatRow(seed: CombatStatSeedRow): void {
        if (seed.key === "") return;
        this.dirty = true;
        const existing = this.statRows[seed.key];
        if (existing !== undefined) {
            existing.label = seed.label;
            existing.heroName = seed.heroName;
            existing.iconName = seed.iconName;
            existing.isHero = seed.isHero;
            return;
        }
        this.statRows[seed.key] = {
            key: seed.key,
            label: seed.label,
            heroName: seed.heroName,
            iconName: seed.iconName,
            isHero: seed.isHero,
            dealtPhys: 0,
            dealtMag: 0,
            dealtPure: 0,
            takenTotal: 0,
            takenPhys: 0,
            takenMag: 0,
            takenPure: 0,
            takenReflect: 0,
            healedTotal: 0,
            healCutBlocked: 0,
            sources: {},
            takenSources: {},
            healSources: {},
        };
    }

    public InvalidateEntitySlot(entIdx: number, replacement?: CDOTA_BaseNPC): void {
        if (entIdx <= 0) return;
        const prev = this.unitCombatRegistry[entIdx];
        if (prev !== undefined && (prev.unit === undefined || prev.unit.IsNull() || (replacement !== undefined && prev.unit !== replacement))) {
            this.unitCombatRegistry[entIdx] = undefined;
        }
        this.allyStatKeyCache[entIdx] = undefined;
        this.lastAtkManaByEnt[entIdx] = undefined;
        this.lastItemLsFxByEnt[entIdx] = undefined;
        const prevAmp = this.ampCacheBodyByEnt[entIdx];
        if (prevAmp !== undefined && (prevAmp.IsNull() || (replacement !== undefined && prevAmp !== replacement))) {
            this.ampCacheBodyByEnt[entIdx] = undefined;
            this.ampCacheFrameByEnt[entIdx] = undefined;
            this.ampCacheSRawByEnt[entIdx] = undefined;
            this.ampCacheBuildByEnt[entIdx] = undefined;
            this.ampCacheCombatRevByEnt[entIdx] = undefined;
        }
        const prevMb = this.manaBreakBodyByEnt[entIdx];
        if (prevMb !== undefined && (prevMb.IsNull() || (replacement !== undefined && prevMb !== replacement))) {
            this.manaBreakBodyByEnt[entIdx] = undefined;
            this.manaBreakBuildByEnt[entIdx] = undefined;
            this.manaBreakAbByEnt[entIdx] = undefined;
        }
        const prevCreditBody = SoA.UnitStateSoA.dmgCreditBody[entIdx];
        if (
            (SoA.UnitStateSoA.dmgCredit[entIdx] ?? 0) !== 0 &&
            (prevCreditBody === undefined ||
                prevCreditBody.IsNull() ||
                replacement === undefined ||
                prevCreditBody !== replacement)
        ) {
            SoA.clearUnitDamageCarry(entIdx);
        }
    }

    private resolveRegisteredUnit(
        idx: number,
        knownEnt?: CDOTA_BaseNPC,
    ): LuaMultiReturn<[CombatUnitEntry | undefined, CDOTA_BaseNPC | undefined]> {
        if (idx <= 0) return $multi(undefined, undefined);
        let entry = this.unitCombatRegistry[idx];
        if (entry !== undefined) {
            const u = entry.unit;
            if (u === undefined || u.IsNull() || (knownEnt !== undefined && u !== knownEnt)) {
                this.InvalidateEntitySlot(idx, knownEnt);
                entry = undefined;
            } else {
                return $multi(entry, u);
            }
        }
        const resolved = knownEnt ?? (EntIndexToHScript(idx as EntityIndex) as CDOTA_BaseNPC | undefined);
        const live = resolved !== undefined && !resolved.IsNull() ? resolved : undefined;
        return $multi(undefined, live);
    }

    public RegisterUnit(entry: CombatUnitEntry): CombatUnitEntry | undefined {
        const u = entry.unit;
        if (u === undefined || u.IsNull()) {
            return undefined;
        }
        const entIdx = entry.entindex ?? SoA.uEntIdx(u);
        if (entIdx < 0) {
            return undefined;
        }
        entry.entindex = entIdx;
        if (entry.team === undefined) {
            entry.team = u.GetTeamNumber();
        }
        if (entry.ultManaRef === undefined || entry.ultManaRef <= 0) {
            entry.ultManaRef = u.GetMaxMana() > 0 ? resolveUnitUltManaRef(u) : MANA.reference;
        }
        entry.poisonCutMod = undefined;
        entry.poisonCutCheckAt = -10;
        entry.frostChillMod = undefined;
        entry.frostChillCheckAt = -10;
        if (entry.defeated === undefined) {
            entry.defeated = false;
        }
        if (entry.lastAtkManaTime === undefined) {
            entry.lastAtkManaTime = -10;
        }
        if (entry.lastFocusMarkTime === undefined) {
            entry.lastFocusMarkTime = -10;
        }

        if (entry.isCommander === true) {
            this.commanderEnt = u;
            SoA.setUnitFlag(entIdx, SoA.UnitFlag.IS_COMMANDER);
        }
        if (entry.clampOneHp === true) {
            SoA.setUnitFlag(entIdx, SoA.UnitFlag.PERSISTENT);
        }
        if (entry.manaRechargeAmp !== undefined && entry.manaRechargeAmp > 0) {
            SoA.UnitStateSoA.manaRechargeAmp[entIdx] = entry.manaRechargeAmp;
        }

        this.unitCombatRegistry[entIdx] = entry;

        if (entry.statKey !== undefined && entry.statKey !== "") {
            this.allyStatKeyCache[entIdx] = entry.statKey;
            if (this.statRows[entry.statKey] === undefined) {
                this.seedStatRow({
                    key: entry.statKey,
                    label: entry.label ?? (entry.isCommander ? "Commander" : entry.statKey),
                    heroName: entry.heroName ?? (u.IsHero() ? u.GetUnitName() : ""),
                    iconName: entry.iconName ?? "",
                    isHero: entry.isHero ?? u.IsHero(),
                });
            }
        } else if (entry.isCommander === true) {
            this.allyStatKeyCache[entIdx] = "commander";
        } else {
            this.allyStatKeyCache[entIdx] = entry.team === DotaTeam.GOODGUYS ? undefined : "";
        }

        return entry;
    }

    private dodgeWithFeatherward(
        victim: CDOTA_BaseNPC, vIdx: number, hasInflictor: boolean,
    ): boolean {
        const item = Relic.worn(victim, "featherward");
        if (!item) return false;
        const evasion = clampNum(victim.GetEvasion(), 0, Relic.value(item, "evasionCapPct") * 0.01);
        const spell = clampNum(evasion * Relic.value(item, "spellDodgeSharePct") * 0.01,
            0, Relic.value(item, "spellDodgeCapPct") * 0.01);
        const all = clampNum(spell * Relic.value(item, "allDodgeFromSpellPct") * 0.01,
            0, Relic.value(item, "allDodgeCapPct") * 0.01);
        const p = clampNum(hasInflictor ? mathMax(spell, all) : all, 0, 1);
        if (p <= 0) return false;
        const baseC = p * p * (1.5708 - p * (1.0 - 0.66 * p));
        const count = (item.dodgeMisses ?? 0) + 1;
        const dodged = (this.prdRng ??= new SeededRng(73856093)).nextFloat() < mathMin(1.0, baseC * count);
        item.dodgeMisses = dodged ? 0 : count;
        return dodged;
    }

    private mitigateRelicHit(victim: CDOTA_BaseNPC, flags: number, dmg: number): number {
        if ((flags & Relic.KS_FLAG_MANA_WARD) !== 0 && dmg > 0) {
            const ward = Relic.worn(victim, "mana_ward");
            const mana = victim.GetMana();
            if (ward && mana > 0) {
                const absorb = mathMin(mana, dmg * clampNum(Relic.value(ward, "manaAbsorbPct"), 0, 100) * 0.01);
                if (absorb > 0) {
                    victim.SetMana(mathMax(0, mana - absorb));
                    dmg = mathMax(0, dmg - absorb);
                }
            }
        }
        return dmg;
    }

    private fireRelicAttackProcs(
        attacker: CDOTA_BaseNPC,
        victim: CDOTA_BaseNPC,
        flags: number,
    ): void {
        if (this.inTalentBonusProc || attacker.IsNull() || victim.IsNull() || !victim.IsAlive()) return;
        // The wearer snapshot already includes potency. Keep the item as
        // inflictor and mark these packets as already scaled in the damage bridge.
        if ((flags & Relic.KS_FLAG_ARMOR_VERDICT) !== 0) {
            const item = Relic.worn(attacker, "armor_verdict");
            if (item?.source && !item.source.IsNull()) {
                const source = item.source;
                ARMOR_VERDICT_SHRED_KV.duration = Relic.value(item, "armorShredDurationSec");
                ARMOR_VERDICT_SHRED_KV.armor = Relic.value(item, "armorShredPerStack");
                ARMOR_VERDICT_SHRED_KV.cap = Relic.value(item, "armorShredMaxStacks");
                victim.AddNewModifier(attacker, undefined, "modifier_ot_keystone_armor_verdict_shred", ARMOR_VERDICT_SHRED_KV);
                if (attacker.IsNull() || !attacker.IsAlive() || victim.IsNull() || !victim.IsAlive() ||
                    source !== item.source || source.IsNull()) return;
                const amount = Relic.value(item, "armorPureDmgPct") * 0.01 *
                    mathMax(0, attacker.GetPhysicalArmorValue(false));
                if (amount > 0) {
                    this.inTalentBonusProc = true;
                    Tw.dealEchoItemDamage(attacker, victim, item.source, amount, DamageTypes.PURE, DamageFlag.NO_SPELL_LIFESTEAL);
                    this.inTalentBonusProc = false;
                }
            }
        }
        if ((flags & Relic.KS_FLAG_ARCANE_STRIKE) !== 0 && !attacker.IsNull() && attacker.IsAlive() && !victim.IsNull() && victim.IsAlive()) {
            const item = Relic.worn(attacker, "arcane_strike");
            if (item?.source && !item.source.IsNull()) {
                const amount = Relic.value(item, "attackMagicDmgPct") * 0.01 *
                    attacker.GetAverageTrueAttackDamage(victim);
                if (amount > 0) {
                    this.inTalentBonusProc = true;
                    Tw.dealEchoItemDamage(attacker, victim, item.source, amount, DamageTypes.MAGICAL);
                    this.inTalentBonusProc = false;
                }
            }
        }
    }

    public GetTotalDealtDamage(): number {
        let total = 0;
        for (const k in this.statRows) {
            const r = this.statRows[k];
            if (r !== undefined) {
                total += r.dealtPhys + r.dealtMag + r.dealtPure;
            }
        }
        return total;
    }

    public GetRoundTelemetryBreakdown(): {
        dealtPhys: number;
        dealtMag: number;
        dealtPure: number;
        takenTotal: number;
        takenPhys: number;
        takenMag: number;
        takenPure: number;
        commanderDealtTotal: number;
        commanderTakenTotal: number;
    } {
        let dealtPhys = 0;
        let dealtMag = 0;
        let dealtPure = 0;
        let takenTotal = 0;
        let takenPhys = 0;
        let takenMag = 0;
        let takenPure = 0;
        let commanderDealtTotal = 0;
        for (const k in this.statRows) {
            const r = this.statRows[k];
            if (r === undefined) continue;
            dealtPhys += r.dealtPhys;
            dealtMag += r.dealtMag;
            dealtPure += r.dealtPure;
            takenTotal += r.takenTotal;
            takenPhys += r.takenPhys;
            takenMag += r.takenMag;
            takenPure += r.takenPure;
            if (k === "commander") {
                commanderDealtTotal = r.dealtPhys + r.dealtMag + r.dealtPure;
            }
        }
        return {
            dealtPhys,
            dealtMag,
            dealtPure,
            takenTotal,
            takenPhys,
            takenMag,
            takenPure,
            commanderDealtTotal,
            commanderTakenTotal: this.commanderDirectTakenTotal,
        };
    }

    private formatSourcesCsv(sources: Record<string, DamageSourceAccum | undefined>): string {
        FORMAT_SRC_NAMES.length = 0;
        let count = 0;
        for (const name in sources) {
            const source = sources[name];
            if (source === undefined) continue;
            source.total = source.phys + source.mag + source.pure;
            if (source.total <= 0) continue;
            FORMAT_SRC_NAMES[count] = name;
            count += 1;
        }
        if (count === 0) return "";
        if (count > 1) {
            sortSourcesRef = sources;
            table.sort(FORMAT_SRC_NAMES, compareDamageSources);
            sortSourcesRef = {};
            if (count > 14) {
                for (let i = count - 1; i >= 14; i--) {
                    FORMAT_SRC_NAMES[i] = undefined as unknown as string;
                }
                count = 14;
            }
        }
        for (let i = 0; i < count; i++) {
            const name = FORMAT_SRC_NAMES[i];
            const it = sources[name]!;
            FORMAT_SRC_NAMES[i] = `${name}:${numberText(it.phys)}:${numberText(it.mag)}:${numberText(it.pure)}:${tostring(it.hits)}:${it.kind}`;
        }
        const out = FORMAT_SRC_NAMES.join(",");
        FORMAT_SRC_NAMES.length = 0;
        return out;
    }

    public BuildStatsPayload(rev: number, forceActive?: boolean): OtCombatStatsNetTable {
        const rows: Record<string, OtCombatStatRowPayload> = {};
        for (const k in this.statRows) {
            const r = this.statRows[k];
            if (r === undefined) continue;
            rows[k] = {
                key: r.key,
                label: r.label,
                hero_name: r.heroName,
                icon_name: r.iconName,
                is_hero: r.isHero ? 1 : 0,
                dealt_phys: r.dealtPhys,
                dealt_mag: r.dealtMag,
                dealt_pure: r.dealtPure,
                dealt_total: r.dealtPhys + r.dealtMag + r.dealtPure,
                taken_total: r.takenTotal,
                taken_phys: r.takenPhys,
                taken_mag: r.takenMag,
                taken_pure: r.takenPure,
                taken_reflect: r.takenReflect,
                healed_total: r.healedTotal,
                heal_cut_blocked: r.healCutBlocked,
                sources_csv: this.formatSourcesCsv(r.sources),
                taken_csv: this.formatSourcesCsv(r.takenSources),
                heal_csv: this.formatSourcesCsv(r.healSources),
            };
        }
        this.dirty = false;
        const activeFlag = forceActive !== undefined ? forceActive : this.isCombatActive();
        const refEnd = activeFlag
            ? GameRules.GetGameTime()
            : this.combatEndTime > 0
              ? this.combatEndTime
              : this.combatStartTime;
        const elapsedSec =
            this.combatStartTime > 0 && refEnd >= this.combatStartTime
                ? refEnd - this.combatStartTime
                : 0;
        return {
            rev,
            round: this.currentRound,
            active: activeFlag ? 1 : 0,
            elapsed_sec: elapsedSec,
            rows,
        };
    }

    private resolveAllyStatKey(
        entIdx: number,
        unit: CDOTA_BaseNPC,
        entry: CombatUnitEntry | undefined,
    ): string | undefined {
        const isOmgProxy = entIdx >= 0 && SoA.hasUnitFlag(entIdx, SoA.UnitFlag.OMG_PROXY);
        if (!isOmgProxy) {
            const cached = this.allyStatKeyCache[entIdx];
            if (cached !== undefined) {
                return cached === "" ? undefined : cached;
            }
        }
        if (unit.GetTeamNumber() !== DotaTeam.GOODGUYS) {
            if (!isOmgProxy) {
                this.allyStatKeyCache[entIdx] = "";
            }
            return undefined;
        }
        // Every player-owned summon and proxy contributes to the same Commander row.
        const key = entry?.statKey;
        const resolved = key !== undefined && key !== "" ? key : "commander";
        if (!isOmgProxy) this.allyStatKeyCache[entIdx] = resolved;
        return resolved;
    }

    private getAttackerSpellAmp(
        aEnt: CDOTA_BaseNPC,
        aIdx: number,
    ): number {
        // Debuffs and temporary attribute transitions can change raw amplification mid-frame.
        const frame = GetFrameCount();
        const build = aIdx >= 0 ? SoA.UnitStateSoA.buildRevision[aIdx] : 0;
        const combatRev = aIdx >= 0 ? SoA.UnitStateSoA.combatRevision[aIdx] : 0;
        if (
            aIdx >= 0 &&
            this.ampCacheFrameByEnt[aIdx] === frame &&
            this.ampCacheBodyByEnt[aIdx] === aEnt &&
            this.ampCacheBuildByEnt[aIdx] === build &&
            this.ampCacheCombatRevByEnt[aIdx] === combatRev
        ) {
            return this.ampCacheSRawByEnt[aIdx] ?? 0;
        }
        const sRaw = typeof aEnt.GetSpellAmplification === "function" ? aEnt.GetSpellAmplification(false) : 0;
        if (aIdx >= 0) {
            this.ampCacheBodyByEnt[aIdx] = aEnt;
            this.ampCacheFrameByEnt[aIdx] = frame;
            this.ampCacheBuildByEnt[aIdx] = build;
            this.ampCacheCombatRevByEnt[aIdx] = combatRev;
            this.ampCacheSRawByEnt[aIdx] = sRaw;
        }
        return sRaw;
    }

    private resolveBoundSpellAmp(aEnt: CDOTA_BaseNPC, aIdx: number, inf: CDOTABaseAbility | undefined): number {
        if (inf === undefined || inf.IsNull() || (typeof inf.IsItem === "function" && inf.IsItem())) {
            return 0;
        }
        const frame = GetFrameCount();
        const build = SoA.UnitStateSoA.buildRevision[aIdx] ?? 0;
        const combatRev = SoA.UnitStateSoA.combatRevision[aIdx] ?? 0;
        if (
            this.boundAmpFrame === frame &&
            this.boundAmpBuild === build &&
            this.boundAmpCombatRev === combatRev &&
            this.boundAmpSource === aEnt &&
            this.boundAmpAbility === inf
        ) {
            return this.boundAmpValue;
        }
        const ev = this.boundAmpEvScratch;
        ev.inflictor = inf;
        let boundPct = 0;
        const upgMod = aEnt.FindModifierByName("modifier_ot_omg_spell_upgrade") as unknown as
            | {
                  IsNull?: () => boolean;
                  GetModifierSpellAmplify_Percentage?: (e?: object) => number;
              }
            | undefined;
        if (
            upgMod !== undefined &&
            (typeof upgMod.IsNull !== "function" || !upgMod.IsNull()) &&
            typeof upgMod.GetModifierSpellAmplify_Percentage === "function"
        ) {
            const delta =
                upgMod.GetModifierSpellAmplify_Percentage(ev) - upgMod.GetModifierSpellAmplify_Percentage(undefined);
            if (delta !== 0) {
                boundPct += delta;
            }
        }
        ev.inflictor = undefined;
        this.boundAmpFrame = frame;
        this.boundAmpBuild = build;
        this.boundAmpCombatRev = combatRev;
        this.boundAmpSource = aEnt;
        this.boundAmpAbility = inf;
        this.boundAmpValue = boundPct * 0.01;
        return this.boundAmpValue;
    }

    private applySourceScaling(
        dmg: number,
        aEnt: CDOTA_BaseNPC,
        aIdx: number,
        vIdx: number,
        infIdx: number,
        infEnt: CDOTABaseAbility | undefined,
        damageFlags: number,
        damageType: DamageTypes,
    ): number {
        if (dmg <= 0) {
            return dmg;
        }
        const isMirage = aIdx > 0 && SoA.hasUnitFlag2(aIdx, SoA.UnitFlag2.MIRAGE_CLONE);
        const commanderSide = aEnt.GetTeamNumber() === DotaTeam.GOODGUYS || isMirage;
        const hasLuaBridge = matchesLuaPendingDmgBridge(aIdx, vIdx, infIdx);
        if (hasLuaBridge && (gLuaDmgBridge.__otLuaDmgEchoPure === true || gLuaDmgBridge.__otLuaDmgPreScaled === true)) {
            return dmg;
        }
        const [infName, infKind] = this.resolveInflictorInfo(infIdx, infEnt);
        if (infKind === "a") {
            if (!commanderSide) return dmg;
            if (
                (damageFlags &
                    (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_DAMAGE_MULTIPLIERS | DamageFlag.REFLECTION)) !==
                0
            ) {
                return dmg;
            }
            const sAttr = getEffectiveAttrSpellAmpFrac(aEnt);
            const wAb = AmpDamp.ABILITY_ATTR_AMP_SHARE[infName];
            if (wAb !== undefined && wAb < 1 && sAttr > 0) {
                const sRaw = this.getAttackerSpellAmp(aEnt, aIdx);
                const resolvedInf =
                    infEnt !== undefined && !infEnt.IsNull()
                        ? infEnt
                        : (this.inflictorEntCache[infIdx] as CDOTABaseAbility | undefined);
                const boundAmp = this.resolveBoundSpellAmp(aEnt, aIdx, resolvedInf);
                const sCpp = sRaw + boundAmp;
                const denom = 1.0 + sCpp;
                if (!(denom > 0) || denom >= math.huge) {
                    return dmg;
                }
                return dmg * (mathMax(0, denom - (1.0 - wAb) * sAttr) / denom);
            }
            return dmg;
        }
        if (infName === "item_bfury" && damageType === DamageTypes.PHYSICAL) {
            return dmg;
        }
        // Scripted item packets suppress engine spell amp at emission. Native
        // packets arrive after engine amplification. Normalize those once on
        // both teams, including enemy loadouts without squad modifiers.
        const noCppAmp =
            AmpDamp.ITEM_NO_CPP_SPELL_AMP[infName] === true ||
            (damageFlags & (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_DAMAGE_MULTIPLIERS)) !== 0;
        if (!noCppAmp) {
            const amp = this.getAttackerSpellAmp(aEnt, aIdx);
            const denom = 1 + amp;
            if (denom > 0 && denom < math.huge) dmg /= denom;
        }
        if (!CUSTOM_ITEM_POTENCY_CFG_GEN.enabled) return dmg;
        let potencyOwner: CDOTA_BaseNPC | undefined;
        if (!commanderSide) {
            if (!SoA.hasUnitFlag2(aIdx, SoA.UnitFlag2.STRONG_ILLUSION)) {
                return dmg * (1 + mathMax(0, SoA.UnitStateSoA.equipItemPotencyFrac[aIdx] ?? 0));
            }
            // A Mirage's Manta copy shares the Mirage's committed contribution.
            potencyOwner = Tw.resolveItemPotencyOwner(aEnt);
        } else if (isMirage || SoA.hasUnitFlag(aIdx, SoA.UnitFlag.IS_COMMANDER)) {
            potencyOwner = aEnt;
        } else if (
            SoA.hasUnitFlag2(aIdx, SoA.UnitFlag2.STRONG_ILLUSION) ||
            (SoA.hasUnitFlag(aIdx, SoA.UnitFlag.COMMANDER_OWNED) && !aEnt.IsIllusion())
        ) {
            potencyOwner = this.hooks.getCommander !== undefined ? this.hooks.getCommander() : undefined;
        } else {
            const resolvedInf =
                infEnt !== undefined && !infEnt.IsNull()
                    ? infEnt
                    : (this.inflictorEntCache[infIdx] as CDOTABaseAbility | undefined);
            const infCaster =
                resolvedInf !== undefined && !resolvedInf.IsNull() && typeof resolvedInf.GetCaster === "function"
                    ? (resolvedInf.GetCaster() as CDOTA_BaseNPC | undefined)
                    : undefined;
            if (infCaster !== undefined && !infCaster.IsNull() && !aEnt.IsIllusion()) {
                const icIdx = SoA.uEntIdx(infCaster);
                if (SoA.hasUnitFlag(icIdx, SoA.UnitFlag.IS_COMMANDER)) {
                    potencyOwner = infCaster;
                } else if (
                    icIdx >= 0 &&
                    SoA.hasUnitFlag(icIdx, SoA.UnitFlag.COMMANDER_OWNED) &&
                    this.hooks.getCommander !== undefined
                ) {
                    potencyOwner = this.hooks.getCommander();
                }
            }
        }
        if (potencyOwner === undefined || potencyOwner.IsNull()) {
            return dmg;
        }
        const oIdx = SoA.uEntIdx(potencyOwner);
        const pForged = oIdx >= 0 ? (SoA.UnitStateSoA.forgedItemPotencyFrac[oIdx] ?? 0) : 0;
        const pEquip = mathMax(
            aIdx >= 0 ? (SoA.UnitStateSoA.equipItemPotencyFrac[aIdx] ?? 0) : 0,
            oIdx >= 0 ? (SoA.UnitStateSoA.equipItemPotencyFrac[oIdx] ?? 0) : 0,
        );
        const pAttr = getEffectiveAttrItemPotencyFrac(potencyOwner);
        const wOverride = hasLuaBridge ? gLuaDmgBridge.__otLuaDmgWOverride : undefined;
        const wItem = wOverride !== undefined ? wOverride : (AmpDamp.ITEM_ATTR_POTENCY_SHARE[infName] ?? 1.0);
        const mItem = 1.0 + pForged + pEquip + wItem * pAttr;
        return dmg * mItem;
    }

    private resolveInflictorInfo(infIdx: number, knownEnt?: CDOTABaseAbility): LuaMultiReturn<[string, DamageSourceKind]> {
        if (
            this.inDamageFilterDepth > 0 &&
            infIdx === this.curInfIdx &&
            (knownEnt === undefined || knownEnt === this.curInfEnt)
        ) {
            return $multi(this.curInfName, this.curInfKind);
        }
        let cachedName = this.inflictorNameCache[infIdx];
        let cachedIsItem = this.inflictorIsItemCache[infIdx];
        const ce = this.inflictorEntCache[infIdx];
        if (
            cachedName !== undefined &&
            cachedIsItem !== undefined &&
            ce !== undefined &&
            !ce.IsNull() &&
            (knownEnt === undefined || knownEnt === ce)
        ) {
            const kind: DamageSourceKind = cachedIsItem ? "i" : "a";
            if (this.inDamageFilterDepth > 0) {
                this.curInfIdx = infIdx;
                this.curInfName = cachedName;
                this.curInfKind = kind;
                this.curInfEnt = ce;
            }
            return $multi(cachedName, kind);
        }
        let ent = knownEnt;
        if (ent === undefined || ent.IsNull()) {
            ent = EntIndexToHScript(infIdx as EntityIndex) as CDOTABaseAbility | undefined;
        }
        if (ent !== undefined && !ent.IsNull()) {
            cachedName = typeof ent.GetAbilityName === "function" ? ent.GetAbilityName() : "";
            if (cachedName === "") {
                cachedName = "spell";
            }
            cachedIsItem =
                typeof ent.IsItem === "function" ? ent.IsItem() : cachedName.indexOf("item_") === 0;
            this.inflictorEntCache[infIdx] = ent;
            this.inflictorNameCache[infIdx] = cachedName;
            this.inflictorIsItemCache[infIdx] = cachedIsItem;
            const kind: DamageSourceKind = cachedIsItem ? "i" : "a";
            if (this.inDamageFilterDepth > 0) {
                this.curInfIdx = infIdx;
                this.curInfName = cachedName;
                this.curInfKind = kind;
                this.curInfEnt = ent;
            }
            return $multi(cachedName, kind);
        }
        this.inflictorEntCache[infIdx] = undefined;
        this.inflictorNameCache[infIdx] = undefined;
        this.inflictorIsItemCache[infIdx] = undefined;
        return $multi("spell", "a");
    }

    private recordSourceAccum(
        map: Record<string, DamageSourceAccum | undefined>,
        srcKey: string,
        kind: DamageSourceKind,
        amount: number,
        dtype: number,
    ): void {
        let sEntry = map[srcKey];
        if (sEntry === undefined) {
            sEntry = { total: 0, phys: 0, mag: 0, pure: 0, hits: 0, kind };
            map[srcKey] = sEntry;
        }
        if (dtype === DamageTypes.PURE) {
            sEntry.pure += amount;
        } else if (dtype === DamageTypes.MAGICAL) {
            sEntry.mag += amount;
        } else {
            sEntry.phys += amount;
        }
        sEntry.hits += 1;
        sEntry.kind = kind;
    }

    private healWithAttribution(
        healer: CDOTA_BaseNPC,
        amount: number,
        srcKey: string,
        kind: DamageSourceKind,
        allyKey: string | undefined,
    ): number {
        if (!(amount > 0) || healer.IsNull() || !healer.IsAlive()) return 0;
        const targetIdx = SoA.uEntIdx(healer);
        const hpBefore = healer.GetHealth();
        const prevTargetIdx = this.pendingHealTargetIdx;
        this.pendingHealTargetIdx = targetIdx;
        // 7.42a C++ Heal(float) natively accumulates sub-1 HP without weak-LuaMap HealCredit banking.
        healer.Heal(amount, undefined);
        this.pendingHealTargetIdx = prevTargetIdx;
        const actualHealed =
            !healer.IsNull() && healer.IsAlive() ? mathMax(0, healer.GetHealth() - hpBefore) : 0;
        if (actualHealed > 0 && allyKey !== undefined) {
            const hRow = this.statRows[allyKey];
            if (hRow !== undefined) {
                hRow.healedTotal += actualHealed;
                this.recordSourceAccum(hRow.healSources, srcKey, kind, actualHealed, DamageTypes.PHYSICAL);
                this.dirty = true;
            }
        }
        return actualHealed;
    }

    private resolveUnifiedLifestealSplit(
        aIdx: number,
        hasInflictor: boolean,
        dtype: DamageTypes,
    ): LuaMultiReturn<[number, number]> {
        if (hasInflictor) {
            return $multi(0, SoA.UnitStateSoA.spellLifestealPct[aIdx] ?? 0);
        }
        const atkLs = SoA.UnitStateSoA.attackLifestealPct[aIdx] ?? 0;
        if (dtype === DamageTypes.MAGICAL) {
            return $multi(atkLs, SoA.UnitStateSoA.spellLifestealPct[aIdx] ?? 0);
        }
        return $multi(atkLs, 0);
    }

    private isItemSpellLifestealBlocked(
        hasInflictor: boolean,
        infIdx: number,
        infEnt: CDOTABaseAbility | undefined,
        dtype: DamageTypes,
    ): boolean {
        if (!hasInflictor || infIdx <= 0) {
            return false;
        }
        const [infName] = this.resolveInflictorInfo(infIdx, infEnt);
        return (
            (infName === "item_bfury" && dtype === DamageTypes.PHYSICAL) ||
            infName === "item_blade_mail" ||
            infName === "item_force_field" ||
            infName === "item_rattlecage" ||
            infName === "item_pyrrhic_cloak"
        );
    }

    private onHealingFilter(ev: HealingFilterEvent): boolean {
        const rawHeal = ev.heal;
        if (rawHeal === undefined || !(rawHeal > 0) || rawHeal >= math.huge) {
            if (rawHeal !== undefined && (rawHeal !== rawHeal || rawHeal >= math.huge || rawHeal <= -math.huge)) {
                ev.heal = 0;
                return false;
            }
            return true;
        }
        const combatOn = this.isCombatActive();
        if (!combatOn) {
            const earlyIdx = (ev.entindex_target_const ?? -1) as number;
            if (earlyIdx <= 0 || (SoA.UnitStateSoA.dmgCredit[earlyIdx] ?? 0) === 0) {
                if (earlyIdx > 0 && SoA.UnitStateSoA.watchedEffectIndex === earlyIdx) {
                    (globalThis as { __otNotifySelectedRes?: (entIdx: number) => void }).__otNotifySelectedRes?.(earlyIdx);
                }
                return true;
            }
        }
        const targetIdx = (ev.entindex_target_const ?? -1) as number;
        if (targetIdx <= 0) {
            return true;
        }
        const [targetEntry, target] = this.resolveRegisteredUnit(targetIdx);
        if (target === undefined || !target.IsAlive()) {
            return true;
        }
        const isPendingSelfHeal = this.pendingHealTargetIdx > 0 && targetIdx === this.pendingHealTargetIdx;
        if (!isPendingSelfHeal && hasIceBlastHealBlock(target)) {
            if (combatOn) {
                const blocked = mathMin(rawHeal, mathMax(0, target.GetMaxHealth() - target.GetHealth()));
                if (blocked > 0) {
                    const tTeam = targetEntry?.team ?? target.GetTeamNumber();
                    let creditUnit: CDOTA_BaseNPC | undefined;
                    let creditIdx = -1;
                    let creditEntry: CombatUnitEntry | undefined;
                    if (tTeam === DotaTeam.GOODGUYS) {
                        creditUnit = target;
                        creditIdx = targetIdx;
                        creditEntry = targetEntry;
                    } else {
                        for (const modName in ICE_BLAST_MOD_NAMES) {
                            const iceMod = target.FindModifierByName(modName) as
                                | (CDOTA_Buff & { GetDisableHealing?: () => number })
                                | undefined;
                            if (iceMod === undefined || iceMod.IsNull()) continue;
                            if (
                                modName === "modifier_ot_skadi_ice_blast" &&
                                (typeof iceMod.GetDisableHealing !== "function" || iceMod.GetDisableHealing() !== 1)
                            ) {
                                continue;
                            }
                            const iceCaster = iceMod.GetCaster() as CDOTA_BaseNPC | undefined;
                            if (
                                iceCaster !== undefined &&
                                !iceCaster.IsNull() &&
                                iceCaster.GetTeamNumber() === DotaTeam.GOODGUYS
                            ) {
                                creditUnit = iceCaster;
                                creditIdx = SoA.uEntIdx(iceCaster);
                                creditEntry = creditIdx >= 0 ? this.unitCombatRegistry[creditIdx] : undefined;
                                break;
                            }
                        }
                    }
                    if (creditUnit !== undefined) {
                        const blockedKey = this.resolveAllyStatKey(creditIdx, creditUnit, creditEntry);
                        const blockedRow = blockedKey !== undefined ? this.statRows[blockedKey] : undefined;
                        if (blockedRow !== undefined) {
                            blockedRow.healCutBlocked += blocked;
                            this.dirty = true;
                        }
                    }
                }
            }
            ev.heal = 0;
            return false;
        }
        if (SoA.UnitStateSoA.watchedEffectIndex === targetIdx) {
            (globalThis as { __otNotifySelectedRes?: (entIdx: number) => void }).__otNotifySelectedRes?.(targetIdx);
        }
        if (rawHeal > 0) {
            const heart = SoA.UnitStateSoA.heartListeners[targetIdx];
            if (heart && !heart.IsNull()) heart.creditHealing(target, rawHeal);
        }
        const preHealHp = target.GetHealth();
        const maxHealHp = target.GetMaxHealth();
        const missingHp = mathMax(0, maxHealHp - preHealHp);
        const overhealAmt = rawHeal - missingHp;
        if (overhealAmt > 0) {
            // Option C anti-exploit settlement: only subtract actual overheal from pending fractional damage carry.
            const carry = SoA.UnitStateSoA.dmgCredit[targetIdx] ?? 0;
            if (carry !== 0) {
                if (
                    !(carry > 0) ||
                    carry >= 1 ||
                    SoA.UnitStateSoA.dmgCreditBody[targetIdx] !== target ||
                    overhealAmt >= carry
                ) {
                    SoA.UnitStateSoA.dmgCredit[targetIdx] = 0;
                    SoA.UnitStateSoA.dmgCreditBody[targetIdx] = undefined;
                } else {
                    SoA.UnitStateSoA.dmgCredit[targetIdx] = carry - overhealAmt;
                }
            }
            if (maxHealHp > 0) {
                // Both teams can drain or convert excess healing, including at full HP.
                const sourceIdx = (ev.entindex_inflictor_const ?? -1) as number;
                OverhaulHooks.onDrainOverheal?.(target, overhealAmt, sourceIdx);
                OverhaulHooks.onBloodMistOverheal?.(target, overhealAmt, sourceIdx, maxHealHp);
                if (preHealHp >= maxHealHp * 0.99) {
                    (
                        globalThis as {
                            __otNotifyOverheal?: (target: CDOTA_BaseNPC, targetIdx: number, overheal: number) => void;
                        }
                    ).__otNotifyOverheal?.(target, targetIdx, overhealAmt);
                }
            }
        }
        if (!combatOn) {
            return true;
        }
        if (isPendingSelfHeal) {
            return true;
        }
        if ((targetEntry?.team ?? target.GetTeamNumber()) !== DotaTeam.GOODGUYS) {
            return true;
        }
        if (
            SoA.hasUnitFlag(
                targetIdx,
                SoA.UnitFlag.BANISHED |
                    SoA.UnitFlag.DEFEATED |
                    SoA.UnitFlag.OMG_PROXY,
            ) ||
            (SoA.UnitStateSoA.peaceStandbyCount[targetIdx] ?? 0) > 0
        ) {
            return true;
        }
        const effHeal = mathMin(rawHeal, missingHp);
        if (effHeal <= 0) {
            return true;
        }
        const rawHealerIdx = (ev.entindex_healer_const ?? -1) as number;
        const healerIdx = rawHealerIdx > 0 ? rawHealerIdx : targetIdx;
        let healerEntry: CombatUnitEntry | undefined;
        let healer: CDOTA_BaseNPC | undefined;
        if (healerIdx === targetIdx) {
            healerEntry = targetEntry;
            healer = target;
        } else {
            [healerEntry, healer] = this.resolveRegisteredUnit(healerIdx);
        }
        if (healer === undefined) {
            return true;
        }
        const healerKey = this.resolveAllyStatKey(healerIdx, healer, healerEntry);
        if (healerKey !== undefined) {
            const hRow = this.statRows[healerKey];
            if (hRow !== undefined) {
                let srcKey = "heal_misc";
                let kind: DamageSourceKind = "k";
                const infIdx = (ev.entindex_inflictor_const ?? -1) as number;
                if (infIdx > 0) {
                    const [infName, infKind] = this.resolveInflictorInfo(infIdx);
                    srcKey = infName;
                    kind = infKind;
                }
                hRow.healedTotal += effHeal;
                this.recordSourceAccum(hRow.healSources, srcKey, kind, effHeal, DamageTypes.PHYSICAL);
                this.dirty = true;
            }
        }
        return true;
    }

    private resolveZeroDmgArcaneEssencePromotion(ev: DamageFilterEvent): number {
        const infIdx = (ev.entindex_inflictor_const ?? -1) as number;
        if (infIdx <= 0) return 0;
        const [infName] = this.resolveInflictorInfo(infIdx);
        if (ZERO_MANA_ARCANE_ESSENCE_SPELLS[infName] !== true) return 0;
        const vIdx = (ev.entindex_victim_const ?? -1) as number;
        if (vIdx <= 0) return 0;
        const vEnt =
            this.unitCombatRegistry[vIdx]?.unit ??
            (EntIndexToHScript(ev.entindex_victim_const) as CDOTA_BaseNPC | undefined);
        if (vEnt === undefined || vEnt.IsNull() || !vEnt.IsAlive() || vEnt.GetMaxMana() > 0) return 0;
        const rawBonus = BALANCE.combat.zeroManaHealthPct * 0.01 * vEnt.GetMaxHealth();
        const isBoss =
            SoA.hasUnitFlag(vIdx, SoA.UnitFlag.IS_ENEMY_LEADER) ||
            (typeof vEnt.IsAncient === "function" && vEnt.IsAncient() && !vEnt.IsRealHero());
        const bonus = isBoss ? mathMin(AMOUNT.zeroManaBossDamageCap, rawBonus) : rawBonus;
        if (bonus > 0) {
            ev.damage = bonus;
        }
        return bonus;
    }

    private resolveManaBreakAbility(attacker: CDOTA_BaseNPC, attackerIdx: number): CDOTABaseAbility | undefined {
        const build = SoA.UnitStateSoA.buildRevision[attackerIdx] ?? 0;
        if (
            this.manaBreakBodyByEnt[attackerIdx] === attacker &&
            this.manaBreakBuildByEnt[attackerIdx] === build
        ) {
            const cached = this.manaBreakAbByEnt[attackerIdx];
            if (cached === false) return undefined;
            if (cached === true) {
                const live = attacker.FindAbilityByName("antimage_mana_break");
                return live !== undefined && !live.IsNull() ? live : undefined;
            }
            if (cached !== undefined && !cached.IsNull()) return cached;
        }
        const isEligible =
            attacker.IsHero() ||
            attacker.GetUnitName().indexOf("npc_dota_lone_druid_bear") === 0 ||
            this.unitCombatRegistry[attackerIdx]?.isHero === true ||
            SoA.hasUnitFlag(
                attackerIdx,
                SoA.UnitFlag.IS_COMMANDER |
                    SoA.UnitFlag.IS_CAPTAIN |
                    SoA.UnitFlag.IS_ENEMY_LEADER,
            );
        this.manaBreakBodyByEnt[attackerIdx] = attacker;
        this.manaBreakBuildByEnt[attackerIdx] = build;
        if (!isEligible) {
            this.manaBreakAbByEnt[attackerIdx] = false;
            return undefined;
        }
        if (
            SoA.hasUnitFlag(attackerIdx, SoA.UnitFlag.OMG_PROXY) ||
            attacker.HasAbility("morphling_replicate") ||
            attacker.HasModifier("modifier_ot_bex_bogg_clone")
        ) {
            this.manaBreakAbByEnt[attackerIdx] = true;
            const live = attacker.FindAbilityByName("antimage_mana_break");
            return live !== undefined && !live.IsNull() ? live : undefined;
        }
        const mbAb = attacker.FindAbilityByName("antimage_mana_break");
        if (mbAb !== undefined && !mbAb.IsNull()) {
            this.manaBreakAbByEnt[attackerIdx] = mbAb;
            return mbAb;
        }
        this.manaBreakAbByEnt[attackerIdx] = false;
        return undefined;
    }

    private applyZeroManaArcaneEssenceBonus(
        ev: DamageFilterEvent,
        dmg: number,
        attacker: CDOTA_BaseNPC,
        attackerIdx: number,
        victim: CDOTA_BaseNPC,
        victimIdx: number,
        infIdx: number,
        hasInflictor: boolean,
        dtype: DamageTypes,
    ): number {
        if (hasInflictor) {
            const [infName] = this.resolveInflictorInfo(infIdx);
            if (ZERO_MANA_ARCANE_ESSENCE_SPELLS[infName] !== true || victim.GetMaxMana() > 0) {
                return dmg;
            }
            const rawBonus = BALANCE.combat.zeroManaHealthPct * 0.01 * victim.GetMaxHealth();
            const isBoss =
                SoA.hasUnitFlag(victimIdx, SoA.UnitFlag.IS_ENEMY_LEADER) ||
                (typeof victim.IsAncient === "function" && victim.IsAncient() && !victim.IsRealHero());
            const nextDmg = dmg + (isBoss ? mathMin(AMOUNT.zeroManaBossDamageCap, rawBonus) : rawBonus);
            ev.damage = nextDmg;
            return nextDmg;
        }
        if (this.inTalentBonusProc || (dtype !== DamageTypes.PHYSICAL && dtype !== DamageTypes.MAGICAL)) {
            return dmg;
        }
        const mbAb = this.resolveManaBreakAbility(attacker, attackerIdx);
        if (
            mbAb !== undefined &&
            mbAb.GetLevel() > 0 &&
            !attacker.PassivesDisabled() &&
            victim.GetMaxMana() <= 0
        ) {
            const nextDmg = dmg + AMOUNT.zeroManaBreakBase + AMOUNT.zeroManaBreakPerRank * mbAb.GetLevel();
            ev.damage = nextDmg;
            return nextDmg;
        }
        return dmg;
    }

    /** Option C pure-read damage carry with late-game zero-overhead cutoff (`CARRY_CUTOFF`). Never mutates SoA! */
    private previewDamageCarry(
        vIdx: number,
        victim: CDOTA_BaseNPC,
        dmg: number,
    ): LuaMultiReturn<[number, number]> {
        if (!(dmg > 0) || dmg >= math.huge) {
            return $multi(0, 0);
        }
        if (CARRY_CUTOFF <= 0 || vIdx < 0) {
            return $multi(dmg, 0);
        }
        const rawCarry = SoA.UnitStateSoA.dmgCredit[vIdx] ?? 0;
        const carryValid = rawCarry > 0 && rawCarry < 1 && SoA.UnitStateSoA.dmgCreditBody[vIdx] === victim;
        if (dmg >= CARRY_CUTOFF) {
            if (!carryValid) {
                return $multi(mathFloor(dmg), 0);
            }
            return $multi(mathFloor(dmg + rawCarry), 0);
        }
        if (!carryValid) {
            const whole = mathFloor(dmg);
            if (whole === dmg) {
                return $multi(dmg, 0);
            }
            return $multi(whole, dmg - whole);
        }
        const total = dmg + rawCarry;
        const whole = mathFloor(total);
        return $multi(whole, total - whole);
    }

    /** Commits Option C fractional carry immediately after Step 1C and before any re-entrant procs. */
    private commitDamageCarry(vIdx: number, victim: CDOTA_BaseNPC, rem: number): void {
        if (CARRY_CUTOFF <= 0 || vIdx < 0) return;
        if (!(rem > 0) || rem >= 1) {
            if ((SoA.UnitStateSoA.dmgCredit[vIdx] ?? 0) !== 0) {
                SoA.UnitStateSoA.dmgCredit[vIdx] = 0;
                SoA.UnitStateSoA.dmgCreditBody[vIdx] = undefined;
            }
            return;
        }
        SoA.UnitStateSoA.dmgCredit[vIdx] = rem;
        SoA.UnitStateSoA.dmgCreditBody[vIdx] = victim;
    }

    private clearDamageCarry(vIdx: number): void {
        if (vIdx >= 0 && (SoA.UnitStateSoA.dmgCredit[vIdx] ?? 0) !== 0) {
            SoA.clearUnitDamageCarry(vIdx);
        }
    }

    private applyBloodLedgerDeferral(
        attacker: CDOTA_BaseNPC,
        attackerIdx: number,
        victim: CDOTA_BaseNPC,
        dmg: number,
    ): number {
        const blCarriers = (globalThis as { __otBloodLedgerCarriers?: Record<number, CDOTA_BaseNPC | undefined> })
            .__otBloodLedgerCarriers;
        if (
            blCarriers === undefined ||
            blCarriers[attackerIdx] !== attacker ||
            attacker.IsNull() ||
            !attacker.IsAlive() ||
            attacker.PassivesDisabled() ||
            attacker.IsStunned() ||
            !attacker.HasModifier("modifier_ot_blood_ledger")
        ) {
            return dmg;
        }
        const enqueueDebt = (
            globalThis as {
                __otEnqueueBloodLedgerDebt?: (
                    att: CDOTA_BaseNPC,
                    vic: CDOTA_BaseNPC,
                    deferredDmg: number,
                ) => void;
            }
        ).__otEnqueueBloodLedgerDebt;
        if (enqueueDebt === undefined) {
            return dmg;
        }
        const blDeferredPct = EDICT_PARAMS_GEN.BLOOD_LEDGER.deferredPct;
        const deferred = dmg * (blDeferredPct * 0.01);
        enqueueDebt(attacker, victim, deferred);
        return dmg - deferred;
    }

    private checkIceBlastShatter(
        victim: CDOTA_BaseNPC,
        preHookHp: number,
        whole: number,
        maxHp: number,
        rem = 0,
    ): boolean {
        if (!(whole > 0)) {
            return false;
        }
        const iceMod =
            victim.FindModifierByName("modifier_ice_blast") ??
            victim.FindModifierByName("modifier_ancient_apparition_ice_blast");
        if (iceMod === undefined || iceMod.IsNull()) {
            return false;
        }
        const iceAb = iceMod.GetAbility();
        const rawKillPct = iceAb !== undefined && !iceAb.IsNull() ? iceAb.GetSpecialValueFor("kill_pct") : 0;
        const killPct = rawKillPct > 0 ? rawKillPct : 13;
        const effPostHp = rem > 0 ? mathMax(0, preHookHp - whole - 1) : preHookHp - whole;
        return effPostHp * 100 <= maxHp * killPct;
    }

    private banishPersistentUnit(
        victim: CDOTA_BaseNPC,
        victimIdx: number,
        victimEntry: CombatUnitEntry | undefined,
        victimIsCommander: boolean,
        attacker: CDOTA_BaseNPC | undefined,
    ): number {
        this.clearDamageCarry(victimIdx);
        const curHp = victim.GetHealth();
        const actualRemoved = curHp > 1 ? mathMax(0, curHp - 1) : 0;
        purgeBloodLedgerOnVictim(victim);
        if (victimEntry !== undefined) {
            victimEntry.defeated = true;
        }
        SoA.setUnitFlag(victimIdx, SoA.UnitFlag.DEFEATED);
        if (curHp > 1) {
            victim.SetHealth(1);
            if (SoA.UnitStateSoA.watchedEffectIndex === victimIdx) {
                (globalThis as { __otNotifySelectedRes?: (entIdx: number) => void })
                    .__otNotifySelectedRes?.(victimIdx);
            }
        }
        if (victimIsCommander) {
            victim.SetDayTimeVisionRange(0);
            victim.SetNightTimeVisionRange(0);
            if (OmgHooks.activeDriverCount > 0) {
                OmgHooks.onOwnerDied?.(victim);
            }
            EvHub.UnitEventHub.onPersistentUnitBanished(victim, attacker);
        } else {
            SoA.setUnitFlag(victimIdx, SoA.UnitFlag.BANISHED);
            if (!victim.HasModifier("modifier_ot_banished")) {
                victim.AddNewModifier(victim, undefined, "modifier_ot_banished", {});
            }
            if (EvHub.UnitEventHub.canSpawnFX()) {
                const fx = ParticleManager.CreateParticle(
                    FX_BANISH_BURST,
                    ParticleAttachment.ABSORIGIN,
                    victim,
                );
                ParticleManager.ReleaseParticleIndex(fx);
            }
            EvHub.UnitEventHub.onPersistentUnitBanished(victim, attacker);
        }
        return actualRemoved;
    }

    private warnedLostRelic = false;
    private onDamageFilter(ev: DamageFilterEvent): boolean {
        this.inDamageFilterDepth += 1;
        this.curInfIdx = -1;
        this.curInfEnt = undefined;
        let res: boolean;
        if (!PerfTrace.perfFlags.enabled) {
            res = this.onDamageFilterInner(ev);
        } else {
            const t0 = PerfTrace.perfNowMs();
            res = this.onDamageFilterInner(ev);
            PerfTrace.recordDmgFilter(PerfTrace.perfNowMs() - t0);
        }
        this.curInfIdx = -1;
        this.curInfEnt = undefined;
        this.inDamageFilterDepth -= 1;
        const vIdx = (ev.entindex_victim_const ?? -1) as number;
        if (res && vIdx > 0 && (ev.damage ?? 0) > 0 && SoA.UnitStateSoA.watchedEffectIndex === vIdx) {
            (globalThis as { __otNotifySelectedRes?: (entIdx: number) => void }).__otNotifySelectedRes?.(vIdx);
        }
        return res;
    }

    private handleNonCombatDamageFilter(ev: DamageFilterEvent, rawDmg: number): boolean {
        const vIdx = (ev.entindex_victim_const ?? -1) as number;
        if (vIdx <= 0) return true;
        const vEnt = EntIndexToHScript(ev.entindex_victim_const) as CDOTA_BaseNPC | undefined;
        if (vEnt === undefined || vEnt.IsNull()) return true;

        const peaceCnt = SoA.UnitStateSoA.peaceStandbyCount[vIdx] ?? 0;
        if (peaceCnt > 0) {
            ev.damage = 0;
            return false;
        }

        const aIdxPrep = (ev.entindex_attacker_const ?? -1) as number;
        if (
            aIdxPrep === vIdx &&
            matchesLuaPendingDmgBridge(aIdxPrep, vIdx, ev.entindex_inflictor_const) &&
            ((gLuaDmgBridge.__otLuaDmgFlags ?? 0) & (DamageFlag.HPLOSS | DamageFlag.NON_LETHAL)) ===
                (DamageFlag.HPLOSS | DamageFlag.NON_LETHAL)
        ) {
            return true;
        }

        if (SoA.hasUnitFlag(vIdx, SoA.UnitFlag.IS_COMMANDER) && vEnt.GetHealth() - rawDmg <= 1) {
            this.clearDamageCarry(vIdx);
            purgeBloodLedgerOnVictim(vEnt);
            if (vEnt.GetHealth() > 1) {
                vEnt.SetHealth(1);
                if (SoA.UnitStateSoA.watchedEffectIndex === vIdx) {
                    (globalThis as { __otNotifySelectedRes?: (entIdx: number) => void }).__otNotifySelectedRes?.(vIdx);
                }
            }
            ev.damage = 0;
            return false;
        }
        return true;
    }

    private onDamageFilterInner(ev: DamageFilterEvent): boolean {
        // Consume once before any nested damage. If the engine drops a private
        // relic inflictor, reject the hit before practice or attack classification.
        if (gLuaDmgBridge.__otAwaitingItemFilter &&
            gLuaDmgBridge.__otLuaDmgAttackerIdx === ev.entindex_attacker_const &&
            gLuaDmgBridge.__otLuaDmgVictimIdx === ev.entindex_victim_const) {
            gLuaDmgBridge.__otAwaitingItemFilter = false;
            const expected = gLuaDmgBridge.__otLuaDmgItemIdx;
            if (expected !== undefined && expected !== ev.entindex_inflictor_const) {
                const source = EntIndexToHScript(expected as EntityIndex) as CDOTABaseAbility | undefined;
                if (source && !source.IsNull() && source.GetAbilityName().indexOf("item_ot_boss_") === 0) {
                    ev.damage = 0;
                    if (!this.warnedLostRelic) {
                        this.warnedLostRelic = true;
                        print("[OT_RELIC] Damage rejected. Missing inflictor for " + source.GetAbilityName());
                    }
                    return false;
                }
            }
        }
        let rawDmg = ev.damage;
        let promotedZeroMana = false;
        if (rawDmg === undefined || !(rawDmg > 0) || rawDmg >= math.huge) {
            if (rawDmg !== undefined && (rawDmg !== rawDmg || rawDmg >= math.huge || rawDmg <= -math.huge)) {
                ev.damage = 0;
                return false;
            }
            const promoted = this.resolveZeroDmgArcaneEssencePromotion(ev);
            if (!(promoted > 0) || promoted >= math.huge) {
                return true;
            }
            rawDmg = promoted;
            promotedZeroMana = true;
        }

        // Non-combat safety guard:
        if (!this.isCombatActive()) {
            return this.handleNonCombatDamageFilter(ev, rawDmg);
        }

        this.dmgFilterCallsWindow += 1;

        const victimIdx = (ev.entindex_victim_const ?? -1) as number;
        if (victimIdx <= 0) {
            return true;
        }
        const [victimEntry, victim] = this.resolveRegisteredUnit(victimIdx);
        if (victim === undefined) {
            return true;
        }

        if (victimEntry?.defeated === true || SoA.hasUnitFlag(victimIdx, SoA.UnitFlag.DEFEATED)) {
            ev.damage = 0;
            return false;
        }

        const vTeam = victimEntry?.team ?? victim.GetTeamNumber();

        if (
            vTeam !== DotaTeam.BADGUYS &&
            ((SoA.UnitStateSoA.peaceStandbyCount[victimIdx] ?? 0) > 0 || SoA.hasUnitFlag(victimIdx, SoA.UnitFlag.BANISHED))
        ) {
            ev.damage = 0;
            return false;
        }

        const attackerIdx = (ev.entindex_attacker_const ?? -1) as number;
        const [attackerEntry, attacker] = this.resolveRegisteredUnit(attackerIdx);
        const aTeam = attacker !== undefined ? (attackerEntry?.team ?? attacker.GetTeamNumber()) : -1;

        const infIdx = (ev.entindex_inflictor_const ?? -1) as number;
        const hasInflictor = infIdx > 0;
        const sourced = hasInflictor || hasScriptedSource(attackerIdx, victimIdx);
        let infEnt: CDOTABaseAbility | undefined;
        let dtype = ev.damagetype_const;
        const damageFlags =
            ((ev as DamageFilterEvent & { damage_flags?: number }).damage_flags ?? 0) |
            (matchesLuaPendingDmgBridge(attackerIdx, victimIdx, infIdx) ? (gLuaDmgBridge.__otLuaDmgFlags ?? 0) : 0);
        const isReflect = (damageFlags & DamageFlag.REFLECTION) !== 0;
        const now = GameRules.GetGameTime();
        const isHpRemoval = (damageFlags & DamageFlag.HPLOSS) !== 0;
        // A nonlethal self-payment uses the engine's 1 HP floor. It must not
        // trigger a death save or mark the Commander defeated at exactly 1 HP.
        if (isHpRemoval && attacker === victim && (damageFlags & DamageFlag.NON_LETHAL) !== 0) return true;
        const victimIsCommander = victimEntry?.isCommander === true || SoA.hasUnitFlag(victimIdx, SoA.UnitFlag.IS_COMMANDER);
        const attackerIsCommander =
            attacker !== undefined &&
            attackerIdx > 0 &&
            (attackerEntry?.isCommander === true || SoA.hasUnitFlag(attackerIdx, SoA.UnitFlag.IS_COMMANDER));
        const cmdFlags =
            (victimIsCommander || attackerIsCommander) && this.hooks.getCommanderTalentFlags !== undefined
                ? this.hooks.getCommanderTalentFlags()
                : 0;

        const defensiveFlags = victimIsCommander ? cmdFlags : (SoA.UnitStateSoA.legacyRelicFlags[victimIdx] ?? 0);
        const offensiveFlags = attackerIsCommander ? cmdFlags : (SoA.UnitStateSoA.legacyRelicFlags[attackerIdx] ?? 0);
        if (!isHpRemoval && !isReflect && aTeam !== vTeam && (defensiveFlags & Relic.KS_FLAG_FEATHERWARD) !== 0 &&
            this.dodgeWithFeatherward(victim, victimIdx, sourced)) {
            ev.damage = 0;
            SendOverheadEventMessage(undefined, OverheadAlert.MISS, victim, 0, undefined);
            if (OmgHooks.activeDriverCount > 0) OmgHooks.onOwnerEvaded?.(victim, attacker);
            return false;
        }

        // 1B. Outgoing amps, baked enemy creep / Boss retinue SoA stats & incoming mitigations (`!isHpRemoval`):
        let dmg = rawDmg;
        if (
            !isReflect &&
            attacker !== undefined &&
            (hasInflictor || (!isHpRemoval && dtype === DamageTypes.MAGICAL)) &&
            !victim.IsRealHero() &&
            SoA.isHeroTargetEligible(victim, victimIdx)
        ) {
            if (hasInflictor) {
                dmg = this.clampAndCompensateCreatureHeroSpellDamage(
                    ev,
                    dmg,
                    attacker,
                    attackerIdx,
                    victim,
                    victimIdx,
                    infIdx,
                    infEnt,
                    dtype,
                    isHpRemoval,
                );
                if (!(dmg > 0) || dmg >= math.huge) {
                    ev.damage = 0;
                    return false;
                }
            }
            if (!isHpRemoval && dtype === DamageTypes.MAGICAL) {
                const extraMagicMult = EvHub.UnitEventHub.getSupplementalMagicAmpMult(victim, victimIdx);
                if (extraMagicMult > 1) {
                    dmg = dmg * extraMagicMult;
                    ev.damage = dmg;
                }
            }
        }
        if (!isHpRemoval) {
            if (!isReflect && attacker !== undefined && attacker !== victim && aTeam !== vTeam && attackerIdx > 0) {
                if (!SoA.hasUnitFlag2(attackerIdx, SoA.UnitFlag2.HAS_SQUAD_STATS)) {
                    const bonusAllDmgPct = SoA.UnitStateSoA.bonusAllDmgPct[attackerIdx] ?? 0;
                    if (bonusAllDmgPct !== 0) {
                        dmg = dmg * (1.0 + bonusAllDmgPct * 0.01);
                    }
                    if (hasInflictor && (damageFlags & DamageFlag.NO_SPELL_AMPLIFICATION) === 0 &&
                        this.resolveInflictorInfo(infIdx, infEnt)[1] !== "i") {
                        const spellAmpPct = SoA.UnitStateSoA.spellAmpPct[attackerIdx] ?? 0;
                        if (spellAmpPct !== 0) {
                            dmg = dmg * (1.0 + spellAmpPct * 0.01);
                        }
                    }
                }
                if (!promotedZeroMana && hasInflictor) {
                    dmg = this.applySourceScaling(
                        dmg,
                        attacker,
                        attackerIdx,
                        victimIdx,
                        infIdx,
                        infEnt,
                        damageFlags,
                        dtype,
                    );
                }
                if (!promotedZeroMana && (!sourced || infIdx > 0)) {
                    dmg = this.applyZeroManaArcaneEssenceBonus(
                        ev,
                        dmg,
                        attacker,
                        attackerIdx,
                        victim,
                        victimIdx,
                        infIdx,
                        hasInflictor,
                        dtype,
                    );
                }
            } else if (
                isReflect &&
                !promotedZeroMana &&
                hasInflictor &&
                attacker !== undefined &&
                attacker !== victim &&
                aTeam !== vTeam &&
                attackerIdx > 0 &&
                this.resolveInflictorInfo(infIdx, infEnt)[1] === "i"
            ) {
                dmg = this.applySourceScaling(
                    dmg,
                    attacker,
                    attackerIdx,
                    victimIdx,
                    infIdx,
                    infEnt,
                    damageFlags,
                    dtype,
                );
            }

            // Baked creep DR:
            if (!isReflect && !SoA.hasUnitFlag2(victimIdx, SoA.UnitFlag2.HAS_SQUAD_STATS)) {
                const bakedDrPct = SoA.UnitStateSoA.damageReducPct[victimIdx] ?? 0;
                if (bakedDrPct !== 0 && dmg > 0 && !(OmgHooks.bypassDepth > 0)) {
                    dmg = dmg * (1.0 - clampNum(bakedDrPct, -100, BALANCE.combat.damageReduction.combinedCapPct) * 0.01);
                }
            }

            if (aTeam !== vTeam && (defensiveFlags & Relic.KS_FLAG_MANA_WARD) !== 0) {
                dmg = this.mitigateRelicHit(victim, defensiveFlags, dmg);
            }

            if (!(dmg > 0) || dmg >= math.huge) {
                ev.damage = 0;
                return false;
            }
            ev.damage = dmg;
            if (!isReflect && (OmgHooks.activeDriverCount > 0 || OverhaulHooks.activeCount > 0)) {
                if (hasInflictor && infEnt === undefined) {
                    if (this.curInfIdx === infIdx && this.curInfEnt !== undefined && !this.curInfEnt.IsNull()) {
                        infEnt = this.curInfEnt as CDOTABaseAbility;
                    } else {
                        const cachedInf = this.inflictorEntCache[infIdx];
                        infEnt =
                            cachedInf !== undefined && !cachedInf.IsNull()
                                ? (cachedInf as CDOTABaseAbility)
                                : (EntIndexToHScript(infIdx as EntityIndex) as CDOTABaseAbility | undefined);
                    }
                }
                if (
                    aTeam !== vTeam &&
                    OmgHooks.activeDriverCount > 0 &&
                    !(OmgHooks.onDamageFilter !== undefined
                        ? OmgHooks.onDamageFilter(ev, attacker, victim, infEnt, damageFlags, victimIdx, attackerIdx, now)
                        : true)
                ) {
                    return false;
                }
                if (
                    OverhaulHooks.activeCount > 0 &&
                    !(OverhaulHooks.onDamageFilter !== undefined
                        ? OverhaulHooks.onDamageFilter(ev, attacker, victim, infEnt, damageFlags, sourced)
                        : true)
                ) {
                    return false;
                }
                if (
                    victim.IsNull() ||
                    !victim.IsAlive() ||
                    (victimEntry !== undefined && (victimEntry.defeated as boolean | undefined) === true) ||
                    SoA.hasUnitFlag(victimIdx, SoA.UnitFlag.DEFEATED)
                ) {
                    ev.damage = 0;
                    return false;
                }
                dmg = ev.damage;
                dtype = ev.damagetype_const;
                if (!(dmg > 0) || dmg >= math.huge) {
                    ev.damage = 0;
                    return false;
                }
            }
        }

        // 1C. Reality Escrow, Blood Ledger deferral, Option C damage carry, threshold saves & persistent `1 HP` clamp:
        const shouldClampOneHp =
            victimIsCommander ||
            victimEntry?.clampOneHp === true ||
            SoA.hasUnitFlag(victimIdx, SoA.UnitFlag.PERSISTENT);
        let appliedDmg = dmg;
        let statDmg = dmg;
        let clampedToOneHp = false;
        const preHookHp = victim.GetHealth();
        let maxHp = 0;

        if (dmg > 0 && !isHpRemoval) {
            // Reality Escrow runs strictly AFTER all incoming Lua mitigations (Featherward, Triad Immunity,
            // Mana Ward, OmgHooks/OverhaulHooks) and BEFORE Option C carry / threshold saves / 1-HP clamp.
            const escrowed = (
                globalThis as {
                    __otInterceptRealityEscrowDamage?: (victim: CDOTA_BaseNPC, dmg: number, victimIdx?: number) => boolean;
                }
            ).__otInterceptRealityEscrowDamage?.(victim, dmg, victimIdx);
            if (escrowed === true) {
                ev.damage = 0;
                return false;
            }
            if (!isReflect && attacker !== undefined && attacker !== victim && aTeam !== vTeam) {
                const afterLedger = this.applyBloodLedgerDeferral(attacker, attackerIdx, victim, dmg);
                if (afterLedger !== dmg) {
                    dmg = afterLedger;
                    appliedDmg = dmg;
                    statDmg = dmg;
                    if (!(dmg > 0) || dmg >= math.huge) {
                        ev.damage = 0;
                        return false;
                    }
                    ev.damage = dmg;
                }
            }
        }

        // Pure-read Option C fractional carry BEFORE threshold/lethal checks (never mutate dmgCredit before saves!).
        let [whole, rem] = this.previewDamageCarry(victimIdx, victim, dmg);

        let itemSaveRes: number | undefined;
        if (whole > 0 && !isHpRemoval) {
            itemSaveRes = (
                globalThis as {
                    __otCheckItemDamageThresholdSaves?: (
                        victim: CDOTA_BaseNPC,
                        preHp: number,
                        maxHp: number,
                        dmg: number,
                        victimIdx?: number,
                    ) => number | undefined;
                }
            ).__otCheckItemDamageThresholdSaves?.(victim, preHookHp, maxHp, whole, victimIdx);
            if (itemSaveRes === 1) {
                ev.damage = 0;
                return false;
            }
        }
        if (
            (preHookHp - whole < 1 || (preHookHp - whole <= 1 && rem > 0)) &&
            ((damageFlags & DamageFlag.NON_LETHAL) !== 0 ||
                itemSaveRes === 2 ||
                victim.HasModifier("modifier_ot_tw_sny_undying") ||
                victim.HasModifier("modifier_ot_overhaul_troll_free_trance"))
        ) {
            whole = mathMax(0, preHookHp - 1);
            rem = 0;
            appliedDmg = whole;
            statDmg = whole;
            if (!(whole > 0) || whole >= math.huge) {
                this.clearDamageCarry(victimIdx);
                ev.damage = 0;
                return false;
            }
        }

        if (!shouldClampOneHp) {
            if (preHookHp - whole < 1) {
                rem = 0;
                if (!hasCoreNativeLethalProtection(victim)) {
                    const savedByHub = EvHub.UnitEventHub.checkLethalProtection(victim, whole);
                    let savedByItem = false;
                    if (!savedByHub && victimEntry?.isHero === true) {
                        if (maxHp <= 0) maxHp = mathMax(1, victim.GetMaxHealth());
                        savedByItem = tryPreventDeath(victim, maxHp, attacker, this.hooks);
                    }
                    if (savedByHub || savedByItem) {
                        this.clearDamageCarry(victimIdx);
                        const saveDmg = mathMax(0, preHookHp - 1);
                        if (saveDmg > 0 && aTeam !== vTeam && !victim.IsNull()) {
                            this.recordCombatDamageStats(
                                victim,
                                victimIdx,
                                victimEntry,
                                attacker,
                                attackerIdx,
                                attackerEntry,
                                attackerIsCommander,
                                infIdx,
                                hasInflictor,
                                infEnt,
                                dtype,
                                isReflect,
                                saveDmg,
                            );
                        }
                        purgeBloodLedgerOnVictim(victim);
                        ev.damage = 0;
                        return false;
                    }
                }
            } else if (preHookHp - whole <= 1 && rem > 0 && hasCoreNativeLethalProtection(victim)) {
                rem = 0;
            }
        } else {
            let iceBlastShatterLethal = false;
            if (!isHpRemoval && whole > 0 && hasIceBlastHealBlock(victim)) {
                if (maxHp <= 0) maxHp = mathMax(1, victim.GetMaxHealth());
                iceBlastShatterLethal = this.checkIceBlastShatter(victim, preHookHp, whole, maxHp, rem);
            }
            if (preHookHp - whole < 1 || iceBlastShatterLethal) {
                rem = 0;
                if (!hasCoreNativeLethalProtection(victim)) {
                    if (maxHp <= 0) maxHp = mathMax(1, victim.GetMaxHealth());
                    if (
                        !iceBlastShatterLethal &&
                        (EvHub.UnitEventHub.checkLethalProtection(victim, whole) ||
                            tryPreventDeath(victim, maxHp, attacker, this.hooks))
                    ) {
                        this.clearDamageCarry(victimIdx);
                        const saveDmg = mathMax(0, preHookHp - 1);
                        if (saveDmg > 0 && aTeam !== vTeam && !victim.IsNull()) {
                            this.recordCombatDamageStats(
                                victim,
                                victimIdx,
                                victimEntry,
                                attacker,
                                attackerIdx,
                                attackerEntry,
                                attackerIsCommander,
                                infIdx,
                                hasInflictor,
                                infEnt,
                                dtype,
                                isReflect,
                                saveDmg,
                            );
                        }
                        purgeBloodLedgerOnVictim(victim);
                        ev.damage = 0;
                        return false;
                    }
                    const gPend = globalThis as unknown as { __otPendingLethalAttacker?: CDOTA_BaseNPC };
                    gPend.__otPendingLethalAttacker = attacker;
                    const savedByUnit =
                        victimEntry?.onLethalClamp !== undefined
                            ? victimEntry.onLethalClamp(victim, attacker) === true
                            : false;
                    const savedByHook =
                        !savedByUnit && this.hooks.onLethalClamp !== undefined
                            ? this.hooks.onLethalClamp(victim, victimEntry, attacker) === true
                            : false;
                    gPend.__otPendingLethalAttacker = undefined;

                    if (savedByUnit || savedByHook) {
                        this.clearDamageCarry(victimIdx);
                        purgeBloodLedgerOnVictim(victim);
                        ev.damage = 0;
                        return false;
                    }

                    if (iceBlastShatterLethal) {
                        victim.RemoveModifierByName("modifier_ice_blast");
                        victim.RemoveModifierByName("modifier_ancient_apparition_ice_blast");
                        EvHub.UnitEventHub.emitCombatSound("Hero_Ancient_Apparition.IceBlastRelease.Tick", victim);
                    }
                    clampedToOneHp = true;
                    ev.damage = 0;
                    const actualRemoved = this.banishPersistentUnit(
                        victim,
                        victimIdx,
                        victimEntry,
                        victimIsCommander,
                        attacker,
                    );
                    appliedDmg = actualRemoved;
                    statDmg = actualRemoved;
                }
            } else if (preHookHp - whole <= 1 && rem > 0 && hasCoreNativeLethalProtection(victim)) {
                rem = 0;
            }
        }

        // Commit Option C carry & quantized HP packet IMMEDIATELY after Step 1C and BEFORE Step 1D
        // (`onEnemyDamaged`, `fireRelicAttackProcs`, `applyCombatVampAndLifesteal`)
        // to prevent re-entrancy corruption when nested procs damage the same `victim`.
        if (!clampedToOneHp) {
            ev.damage = whole;
            this.commitDamageCarry(victimIdx, victim, rem);
        }

        // 1D. Check `<= 50%` HP Assassin trigger whenever an enemy takes post-mitigation damage:
        if (vTeam === DotaTeam.BADGUYS && appliedDmg > 0 && this.hooks.onEnemyDamaged !== undefined) {
            const armedAsn = SoA.UnitStateSoA.assassinReinforceState[victimIdx] === SoA.ASSASSIN_STATE_ARMED;
            if (armedAsn) {
                this.hooks.onEnemyDamaged(
                    victim,
                    attacker,
                    preHookHp - appliedDmg,
                    maxHp > 0 ? maxHp : mathMax(1, victim.GetMaxHealth()),
                );
            }
        }

        // 2. Ult-normalized clamped hurt & attack mana gain (on post-mitigation `appliedDmg`):
        if (!isHpRemoval && !isReflect && appliedDmg > 0 && attacker !== victim && aTeam !== vTeam) {
            const maxMana = !clampedToOneHp && (victimEntry !== undefined || vTeam === DotaTeam.GOODGUYS)
                ? victim.GetMaxMana() : 0;
            if (maxMana > 0) {
                const soaVAmp = SoA.UnitStateSoA.manaRechargeAmp[victimIdx] ?? 0;
                const vAmp = victimEntry?.manaRechargeAmp ?? (soaVAmp > 0 ? soaVAmp : 1.0);
                const vUltRef = victimEntry?.ultManaRef ?? MANA.reference;
                const ultScale = clampNum(vUltRef / MANA.reference, MANA.hurtScaleMin, MANA.hurtScaleMax);
                const maxHurtGain = mathMin(MANA.hurtMax, maxMana * MANA.hurtManaFraction);
                const hurtMana = mathMin(maxHurtGain, appliedDmg * MANA.hurtDamageRatio * ultScale) * vAmp;
                if (hurtMana >= MANA.minimum && hurtMana > 0) {
                    victim.GiveMana(hurtMana);
                }
            }

            if (
                !sourced &&
                attacker !== undefined &&
                !attacker.IsNull() &&
                attacker.IsAlive() &&
                attackerIdx > 0 &&
                attackerEntry?.grantAttackMana !== false
            ) {
                const lastAtkT = attackerEntry?.lastAtkManaTime ?? this.lastAtkManaByEnt[attackerIdx] ?? -10;
                if (now - lastAtkT >= MANA.attackInterval && attacker.GetMaxMana() > 0) {
                    if (attackerEntry !== undefined) {
                        attackerEntry.lastAtkManaTime = now;
                    } else {
                        this.lastAtkManaByEnt[attackerIdx] = now;
                    }
                    const soaAAmp = SoA.UnitStateSoA.manaRechargeAmp[attackerIdx] ?? 0;
                    const aAmp = attackerEntry?.manaRechargeAmp ?? (soaAAmp > 0 ? soaAAmp : 1.0);
                    const aUltRef = attackerEntry?.ultManaRef ?? MANA.reference;
                    const ultScale = clampNum(aUltRef / MANA.reference, MANA.attackScaleMin, MANA.attackScaleMax);
                    const atkMana = mathMin(MANA.attackMax, (MANA.attackBase + mathMin(MANA.attackDamageCap, appliedDmg * MANA.attackDamageRatio)) * ultScale) * aAmp;
                    if (atkMana >= MANA.minimum && atkMana > 0) {
                        attacker.GiveMana(atkMana);
                        if (SoA.UnitStateSoA.watchedEffectIndex === attackerIdx) {
                            (globalThis as { __otNotifySelectedRes?: (entIdx: number) => void })
                                .__otNotifySelectedRes?.(attackerIdx);
                        }
                    }
                }
            }
        }

        // 3. Commander Focus Mark and on-hit relics (armor break and magic damage):
        const isCrossTeamHit =
            !isHpRemoval &&
            !isReflect &&
            appliedDmg > 0 &&
            attacker !== undefined &&
            attacker !== victim &&
            aTeam !== vTeam;

        if (isCrossTeamHit && !clampedToOneHp) {
            const wantsFocus =
                (attackerIsCommander || attackerEntry?.applyFocusMarkOnHit === true) &&
                attackerEntry !== undefined &&
                attackerEntry.applyFocusMarkOnHit !== false &&
                FOCUS_MARK_KV.duration > 0 &&
                now - (attackerEntry.lastFocusMarkTime ?? -10) >= BALANCE.combat.focusMarkIntervalSec;
            const wantsRelicProc =
                !sourced &&
                attackerIdx > 0 &&
                (dtype === DamageTypes.PHYSICAL || dtype === DamageTypes.MAGICAL) &&
                (offensiveFlags & (Relic.KS_FLAG_ARMOR_VERDICT | Relic.KS_FLAG_ARCANE_STRIKE)) !== 0;
            if ((wantsFocus || wantsRelicProc) && victim.IsAlive()) {
                if (wantsFocus) {
                    attackerEntry!.lastFocusMarkTime = now;
                    victim.AddNewModifier(attacker, undefined, "modifier_ot_focus_mark", FOCUS_MARK_KV);
                }
                if (wantsRelicProc) {
                    this.fireRelicAttackProcs(attacker, victim, offensiveFlags);
                }
            }
        }

        // 4. Attacker omnivamp (`omnivampPct`), unified item lifesteal (`UnitStateSoA.*LifestealPct`) & enemy `VAMPIRIC` Edict heal:
        if (
            isCrossTeamHit &&
            ((attackerEntry?.omnivampPct ?? 0) > 0 ||
                (attackerIdx > 0 &&
                    ((SoA.UnitStateSoA.attackLifestealPct[attackerIdx] ?? 0) > 0 ||
                        (SoA.UnitStateSoA.spellLifestealPct[attackerIdx] ?? 0) > 0))) &&
            !attacker.IsNull() &&
            attacker.IsAlive()
        ) {
            this.applyCombatVampAndLifesteal(
                attacker,
                attackerIdx,
                attackerEntry,
                victim,
                victimIdx,
                victimEntry,
                aTeam as DotaTeam,
                vTeam,
                appliedDmg,
                sourced,
                infIdx,
                infEnt,
                dtype,
                damageFlags,
                now,
            );
        }

        // 5. `OtCombatStatRowPayload` dealt/taken per-ability & per-item accumulation:
        if (statDmg > 0 && aTeam !== vTeam) {
            this.recordCombatDamageStats(
                victim,
                victimIdx,
                victimEntry,
                attacker,
                attackerIdx,
                attackerEntry,
                attackerIsCommander,
                infIdx,
                hasInflictor,
                infEnt,
                dtype,
                isReflect,
                statDmg,
            );
        }

        return !clampedToOneHp && whole > 0;
    }

    private clampAndCompensateCreatureHeroSpellDamage(
        ev: DamageFilterEvent,
        dmgIn: number,
        attacker: CDOTA_BaseNPC,
        attackerIdx: number,
        victim: CDOTA_BaseNPC,
        victimIdx: number,
        infIdx: number,
        knownInfEnt: CDOTABaseAbility | undefined,
        dtype: number,
        isHpRemoval: boolean,
    ): number {
        let dmg = dmgIn;
        const [infName] = this.resolveInflictorInfo(infIdx, knownInfEnt);
        if (infName === "mirana_arrow" || infName === "pudge_meat_hook") {
            const infEnt =
                knownInfEnt !== undefined && !knownInfEnt.IsNull()
                    ? knownInfEnt
                    : (this.inflictorEntCache[infIdx] as CDOTABaseAbility | undefined);
            const rawAmp = mathMax(0, this.getAttackerSpellAmp(attacker, attackerIdx));
            // The squad modifier is already part of GetSpellAmplification.
            const soaAmp = attackerIdx > 0 && !SoA.hasUnitFlag2(attackerIdx, SoA.UnitFlag2.HAS_SQUAD_STATS)
                ? mathMax(0, (SoA.UnitStateSoA.spellAmpPct[attackerIdx] ?? 0) * 0.01) : 0;
            const ampMult = 1.0 + rawAmp + soaAmp;
            if (infName === "mirana_arrow") {
                const maxCap = AMOUNT.arrowDamageCap * ampMult;
                const isMag = dtype === DamageTypes.MAGICAL && !isHpRemoval;
                const rawMr = isMag
                    ? (victim as unknown as { Script_GetMagicalArmorValue(inflictor?: object): number })
                        .Script_GetMagicalArmorValue(infEnt)
                    : undefined;
                const mr = isMag
                    ? clampNum(rawMr ?? BALANCE.combat.numericRules.baseMagicResistancePct / 100, -0.5, 0.85)
                    : 0;
                const effCap = maxCap * (1.0 - mr);
                if (dmg > effCap) {
                    dmg = effCap;
                    ev.damage = dmg;
                }
            } else {
                const rawHook = infEnt !== undefined && !infEnt.IsNull() ? infEnt.GetSpecialValueFor("damage") : 0;
                const hookBase = rawHook > 0 ? mathMin(AMOUNT.hookDamageCap, rawHook) : AMOUNT.hookDamageCap;
                const maxCap = hookBase * ampMult;
                if (dmg > maxCap) {
                    dmg = maxCap;
                    ev.damage = dmg;
                }
            }
        } else if (infName === "crystal_maiden_frostbite" && !isHpRemoval && victim.IsAncient()) {
            const infEnt =
                knownInfEnt !== undefined && !knownInfEnt.IsNull()
                    ? knownInfEnt
                    : (this.inflictorEntCache[infIdx] as CDOTABaseAbility | undefined);
            const lv = infEnt !== undefined && !infEnt.IsNull() ? mathMax(1, infEnt.GetLevel()) : 4;
            const rawAmp = mathMax(0, this.getAttackerSpellAmp(attacker, attackerIdx));
            const rawMr = (
                victim as unknown as { Script_GetMagicalArmorValue(inflictor?: object): number }
            ).Script_GetMagicalArmorValue(infEnt);
            const mr = clampNum(rawMr ?? BALANCE.combat.numericRules.baseMagicResistancePct / 100, -0.5, 0.85);
            const minTick = (AMOUNT.frostbiteAncientBase + AMOUNT.frostbiteAncientPerRank * lv) * (1.0 - mr) * (1.0 + rawAmp);
            dmg = mathMax(dmg * 1.5, minTick);
            ev.damage = dmg;
        }
        return dmg;
    }

    private applyCombatVampAndLifesteal(
        attacker: CDOTA_BaseNPC,
        attackerIdx: number,
        attackerEntry: CombatUnitEntry | undefined,
        victim: CDOTA_BaseNPC,
        victimIdx: number,
        victimEntry: CombatUnitEntry | undefined,
        aTeam: DotaTeam,
        vTeam: DotaTeam,
        appliedDmg: number,
        hasInflictor: boolean,
        infIdx: number,
        infEnt: CDOTABaseAbility | undefined,
        dtype: DamageTypes,
        damageFlags: number,
        now: number,
    ): void {
        if (appliedDmg <= 0) return;
        const omniPct = attackerEntry?.omnivampPct ?? 0;
        const [atkLsPct, rawSpellLsPct] = this.resolveUnifiedLifestealSplit(attackerIdx, hasInflictor, dtype);
        const allowFlags = attackerIdx > 0 && (damageFlags & DamageFlag.NO_SPELL_LIFESTEAL) === 0;
        const spellLsPct =
            allowFlags && rawSpellLsPct > 0 && !this.isItemSpellLifestealBlocked(hasInflictor, infIdx, infEnt, dtype)
                ? rawSpellLsPct
                : 0;
        const effAtkLsPct = allowFlags ? atkLsPct : 0;
        // No victim classification, inflictor lookups or modifier queries for
        // the common case of an attacker without either source.
        const itemEligible = (effAtkLsPct > 0 || spellLsPct > 0) && !victim.IsBuilding() && !victim.IsOther();
        if (omniPct <= 0 && !itemEligible) return;
        const omni = omniPct > 0 ? appliedDmg * (omniPct / 100) *
            (hasInflictor ? BALANCE.combat.spellOmnivampShare : 1) : 0;
        const atkItem = itemEligible && effAtkLsPct > 0 ? appliedDmg * (effAtkLsPct * 0.01) : 0;
        const spellItem = itemEligible && spellLsPct > 0 ? appliedDmg * (spellLsPct * 0.01) : 0;
        if (hasIceBlastHealBlock(attacker)) {
            if (vTeam === DotaTeam.GOODGUYS) {
                const key = this.resolveAllyStatKey(victimIdx, victim, victimEntry);
                const row = key !== undefined ? this.statRows[key] : undefined;
                if (row) {
                    row.healCutBlocked += omni + atkItem + spellItem;
                    this.dirty = true;
                }
            }
            return;
        }
        const key = aTeam === DotaTeam.GOODGUYS ? this.resolveAllyStatKey(attackerIdx, attacker, attackerEntry) : undefined;
        if (omni > 0) this.healWithAttribution(attacker, omni, "omnivamp", "k", key);
        if ((atkItem <= 0 && spellItem <= 0) || (omni > 0 && (attacker.IsNull() || !attacker.IsAlive()))) return;
        let paid = 0;
        let spellFx = false;
        if (atkItem > 0) {
            paid += this.healWithAttribution(attacker, atkItem, "lifesteal", "k", key);
        }
        if (spellItem > 0 && !attacker.IsNull() && attacker.IsAlive()) {
            const sPaid = this.healWithAttribution(attacker, spellItem, "spell_lifesteal", "k", key);
            if (sPaid > 0) {
                paid += sPaid;
                spellFx = true;
            }
        }
        if (paid > 0 && now - (this.lastItemLsFxByEnt[attackerIdx] ?? -10) >= 0.25 && EvHub.UnitEventHub.canSpawnFX()) {
            this.lastItemLsFxByEnt[attackerIdx] = now;
            const pfx = ParticleManager.CreateParticle(
                spellFx ? FX_ITEM_SPELL_LIFESTEAL : FX_ITEM_ATK_LIFESTEAL,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                attacker,
            );
            ParticleManager.ReleaseParticleIndex(pfx);
        }
    }

    private recordCombatDamageStats(
        victim: CDOTA_BaseNPC,
        victimIdx: number,
        victimEntry: CombatUnitEntry | undefined,
        attacker: CDOTA_BaseNPC | undefined,
        attackerIdx: number,
        attackerEntry: CombatUnitEntry | undefined,
        attackerIsCommander: boolean,
        infIdx: number,
        hasInflictor: boolean,
        infEnt: CDOTABaseAbility | undefined,
        dtype: number,
        isReflect: boolean,
        statDmg: number,
    ): void {
        const victimKey = this.resolveAllyStatKey(victimIdx, victim, victimEntry);
        if (victimKey !== undefined) {
            const cmdEnt =
                this.commanderEnt !== undefined && !this.commanderEnt.IsNull()
                    ? this.commanderEnt
                    : this.hooks.getCommander?.();
            if (cmdEnt !== undefined && victim === cmdEnt) {
                this.commanderDirectTakenTotal += statDmg;
            }
            const vRow = this.statRows[victimKey];
            if (vRow !== undefined) {
                vRow.takenTotal += statDmg;
                if (dtype === DamageTypes.PURE) {
                    vRow.takenPure += statDmg;
                } else if (dtype === DamageTypes.MAGICAL) {
                    vRow.takenMag += statDmg;
                } else {
                    vRow.takenPhys += statDmg;
                }
                if (isReflect) {
                    vRow.takenReflect += statDmg;
                }
                let srcKey = "attack";
                let kind: DamageSourceKind = "a";
                if (hasInflictor) {
                    const [infName, infKind] = this.resolveInflictorInfo(infIdx, infEnt);
                    srcKey = infName;
                    kind = infKind;
                } else if (this.syntheticSourceKey !== "") {
                    srcKey = this.syntheticSourceKey;
                    kind = "k";
                } else if (
                    matchesLuaPendingDmgBridge(attackerIdx, victimIdx) &&
                    gLuaDmgBridge.__otLuaDmgSynthKey !== undefined &&
                    gLuaDmgBridge.__otLuaDmgSynthKey !== ""
                ) {
                    srcKey = gLuaDmgBridge.__otLuaDmgSynthKey;
                    kind = "k";
                } else if (isReflect) {
                    srcKey = "reflect";
                    kind = "k";
                }
                this.recordSourceAccum(vRow.takenSources, srcKey, kind, statDmg, dtype);
                this.dirty = true;
            }
            return;
        }
        if (attacker === undefined || attacker.IsNull() || attackerIdx <= 0) {
            return;
        }
        const attackerKey = this.resolveAllyStatKey(attackerIdx, attacker, attackerEntry);
        if (attackerKey === undefined) {
            return;
        }
        const aRow = this.statRows[attackerKey];
        if (aRow === undefined) {
            return;
        }
        if (dtype === DamageTypes.PURE) {
            aRow.dealtPure += statDmg;
        } else if (dtype === DamageTypes.MAGICAL) {
            aRow.dealtMag += statDmg;
        } else {
            aRow.dealtPhys += statDmg;
        }
        let srcKey = "attack";
        let kind: DamageSourceKind = "a";
        if (hasInflictor) {
            const [infName, infKind] = this.resolveInflictorInfo(infIdx, infEnt);
            srcKey = infName;
            kind = infKind;
        } else if (this.syntheticSourceKey !== "") {
            srcKey = this.syntheticSourceKey;
            kind = "k";
        } else if (
            matchesLuaPendingDmgBridge(attackerIdx, victimIdx) &&
            gLuaDmgBridge.__otLuaDmgSynthKey !== undefined &&
            gLuaDmgBridge.__otLuaDmgSynthKey !== ""
        ) {
            srcKey = gLuaDmgBridge.__otLuaDmgSynthKey;
            kind = "k";
        } else if (isReflect) {
            srcKey = "reflect";
            kind = "k";
        } else {
            const isPrimaryUnit =
                attackerIsCommander ||
                attackerEntry?.clampOneHp === true ||
                SoA.hasUnitFlag(attackerIdx, SoA.UnitFlag.PERSISTENT | SoA.UnitFlag.OMG_PROXY);
            srcKey = isPrimaryUnit ? "attack" : "summon";
            kind = "a";
        }
        this.recordSourceAccum(aRow.sources, srcKey, kind, statDmg, dtype);
        this.dirty = true;
    }
}
