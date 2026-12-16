import type { UnitNpcWargameSpec } from "units/data/roster_specs";
import { getRuntimeHost } from "../core/combat_runtime_host";
import * as SoA from "../core/unit_state_soa";
import { getSafeBehaviorBits } from "../shared/ability_behavior";
import { registerWearableSocketResolver, resolvePfxAttachment } from "../modifiers/particle_bindings";
import * as VfxRules from "./data/unit_vfx_rules";
import { LS_BACK, LS_RAGE_BACK, SVEN_SWORD, WEARABLE_IDLE_SEQUENCE } from "./data/wearable_idle_sequences";
import { getServerUnitRosterSpecsModule, UnitEventHub, type UnitCastAtkRuntimeSpec } from "./combat_event_hub";
import { type UnitNightPredatorRuntimeSpec, NS_FALLBACK_WEARABLE_MAP } from "./abilities/unit_shared_modifiers";
import "./abilities/unit_abilities_entry";

/**
 * Data-Oriented Commander/Captain/Creature rig & wearable dresser, creature ability initializer,
 * and `nodraw_lease` visibility synchronizer (`units/unit_dresser.ts`).
 *
 * - `IsServer()`-gated `DresserSoA` pre-sized `0..16382` (`asize = 16384, hmask = 0`, `0` Client VM cost,
 *   `0` sparse hash growth, `0` `__ot*` entity monkey-patching, persisted across `script_reload`).
 * - `1:1` `propSlots` wearable slot array for `O(1)` `sp.wi` particle attachment (`0` `FirstMoveChild`/`GetModelName` FFI).
 * - Pre-baked `flags` bitmask + `am` activity modifiers + pre-merged `rbg`/`wbg` bodygroups (`0` string scans).
 */

const EF_NODRAW_FLAG = 32 as EntityEffects;
// Matches `NODRAW_BIT_SKIN_WAIT (2) | NODRAW_BIT_POST_SPAWN_HERO (4)` in `core/nodraw_lease.ts`:
const PENDING_HERO_SPAWN_NODRAW_MASK = 6;

const enum DresserConst {
    PARKED_PULSE_CASTER_X = 0,
    PARKED_PULSE_CASTER_Y = -4864,
    PARKED_PULSE_CASTER_Z = 128,

    // Pre-baked `UnitRosterEntry.flags` & `UnitExtraCapSpec.flags` bitmask constants:
    FLAG_TINY_RIG = 1,
    FLAG_TINY_DEFAULT_TREE = 2,
    FLAG_TINY_PRESTIGE = 4,
    FLAG_TINY_PALM = 8,
    FLAG_NS_NIGHT_SWAP = 32,
    FLAG_WISP_ZERO_MESH = 64,
    FLAG_IO_TI7_IDLE_SEQ = 128,
    FLAG_TROLL_MELEE = 256,
}

const DRESSER_CFG = {
    EMPTY_INVISIBLE_PROP: "models/development/invisiblebox.vmdl",
    DEFAULT_TINY_TREE_MDL: "models/heroes/tiny/tiny_tree/tiny_tree.vmdl",
    KV_FREE_PATH_MOD: "mod_ot_u_kv_free_path",
    FOREIGN_SWEEP_TIMES: [0.03, 0.10, 0.30, 1.00, 2.50] as readonly number[],
    SHAPESHIFT_HIDE_MODS: VfxRules.SHAPESHIFT_HIDE_MODS,
    TRANSFORM_WATCH_ABILITIES: VfxRules.TRANSFORM_WATCH_ABILITIES,
    SHAPESHIFT_CAPABLE_HERO_NPCS: VfxRules.SHAPESHIFT_CAPABLE_HERO_NPCS,
    SKIP_CREATURE_ABILITY_LEVELING: {
        generic_hidden: true,
        ability_capture: true,
        neutral_upgrade: true,
        abyssal_underlord_portal_warp: true,
        twin_gate_portal_warp: true,
        ot_u_intrinsic_air_hover0: true,
        ot_u_intrinsic_air_z110: true,
        ot_u_intrinsic_air_z130: true,
        ot_u_phase_pulse_applier: true,
        ot_omg_empty_basic: true,
        ot_omg_empty_ult: true,
        ot_omg_slot_placeholder: true,
    } as Readonly<Record<string, boolean>>,
} as const;

interface UnitVpcfCpDriverRuntime {
    readonly cp: number;
    readonly pa: number;
    readonly att: string;
    readonly self: number;
    readonly vec?: readonly [number, number, number];
}

interface UnitVpcfDriverRuntime {
    readonly pa: number;
    readonly rootSelf: number;
    readonly cps: readonly UnitVpcfCpDriverRuntime[];
}

interface UnitAmbientVfxRuntimeItem {
    readonly fx: string;
    readonly wi: number;
    readonly mdl: string;
    readonly cps?: readonly (readonly [number, number, number, number])[];
}

interface UnitCaptainLikeSpec {
    readonly id_dbg?: string;
    readonly cap: string;
    readonly mg: string;
    readonly rbg: Readonly<Record<string, number>>;
    readonly wbg: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly wmg: Readonly<Record<string, string>>;
    readonly hnpc: string;
    readonly rig: string;
    readonly afx?: string;
    readonly scale: number;
    readonly hull: number;
    readonly w: readonly string[];
    readonly am: readonly string[];
    readonly flags: number;
    readonly rk?: string;
    readonly night_rig?: string;
    readonly night_w?: readonly string[];
}

interface UnitRosterEntryRuntime extends UnitCaptainLikeSpec {
    readonly cat: "BOSS" | "CREEP" | "CMD" | string;
    readonly afx: string;
    readonly npcs: readonly string[];
    readonly uid?: string;
    readonly tier?: number;
}

interface UnitRosterDataFull {
    readonly UNIT_CAST_ATK_SPECS: Readonly<Record<string, UnitCastAtkRuntimeSpec>>;
    readonly UNIT_ENTRIES: Readonly<Record<string, UnitRosterEntryRuntime>>;
    readonly UNIT_ALIAS_TO_UID: Readonly<Record<string, string>>;
    readonly UNIT_CMD_BY_HERO: Readonly<Record<string, string>>;
    readonly UNIT_NPC_AMBIENT_VFX: Readonly<Record<string, readonly UnitAmbientVfxRuntimeItem[]>>;
    readonly UNIT_NPC_WARGAME_SPECS: Readonly<Record<string, UnitNpcWargameSpec>>;
    readonly UNIT_VPCF_DRIVERS: Readonly<Record<string, UnitVpcfDriverRuntime>>;
}

interface UnitAbilitySpecsDataPartial {
    readonly UNIT_LOADOUTS?: Readonly<Record<string, readonly string[]>>;
}

interface UnitParticleRestoreRecipe {
    vfxKeys: string[];
    afx?: string;
}

const TROLL_AXES = "models/items/troll_warlord/troll_warlord_ti7_immortal_weapon/troll_warlord_ti7_immortal_weapon.vmdl";
const TROLL_SHOULDERS = "models/items/troll_warlord/troll_ti10_immortal_shoulder/troll_ti10_immortal_shoulder.vmdl";
const LS_BACK_FX = "particles/econ/items/lifestealer/lifestealer_immortal_backbone_gold/lifestealer_immortal_backbone_gold_ambient.vpcf";
const LS_RAGE_FX = "particles/econ/items/lifestealer/lifestealer_immortal_backbone_gold/lifestealer_immortal_backbone_rage_ambient_gold.vpcf";
const STYLE_MODIFIERS: Readonly<Record<string, string | undefined>> = {
    CM014: "modifier_sven_gods_strength",
    CM047: "modifier_life_stealer_rage",
    CM104: "modifier_troll_warlord_melee",
    CM113: "modifier_slardar_sprint",
};

interface WearableStyle {
    uid: string;
    modifier: string;
    active: boolean;
    props: Record<string, CBaseAnimatingActivity>;
    particles: Record<string, ParticleID | undefined>;
}

interface UnitExtendedNightSpec extends UnitNightPredatorRuntimeSpec {
    wbg?: Readonly<Record<string, Readonly<Record<string, number>>>>;
    wmg?: Readonly<Record<string, string>>;
    mg?: string;
}

/**
 * Dense `entindex`-indexed Server SoA state (`0..16382` pre-sized on Server VM; `0` Client VM allocations; persisted across `script_reload`).
 */
interface DresserSoAState {
    readonly dressedOnce: Record<number, boolean | undefined>;
    readonly suppressNative: Record<number, boolean | undefined>;
    readonly attachedProps: Record<number, CBaseEntity[] | undefined>;
    readonly propSlots: Record<number, (CBaseEntity | undefined)[] | undefined>;
    readonly attachedParticles: Record<number, ParticleID[] | undefined>;
    readonly particlesSuspended: Record<number, boolean | undefined>;
    readonly particleSuspendMask: Record<number, number | undefined>;
    readonly particleRecipe: Record<number, UnitParticleRestoreRecipe | undefined>;
    wearableStyle: Record<number, WearableStyle | undefined>;
    readonly nightSpec: Record<number, UnitExtendedNightSpec | undefined>;
    readonly customRig: Record<number, string | undefined>;
    readonly baseModel: Record<number, string | undefined>;
    readonly customEntryUid: Record<number, string | undefined>;
    readonly wargameKey: Record<number, string | undefined>;
    readonly isCommanderSkin: Record<number, boolean | undefined>;
    readonly rosterTint: Record<number, readonly [number, number, number] | undefined>;
    readonly dressedBaseScale: Record<number, number | undefined>;
    readonly currentTargetScale: Record<number, number | undefined>;
    readonly targetEffHull: Record<number, number | undefined>;
    readonly targetSetHull: Record<number, number | undefined>;
}

type EngineAnimBindableNpc = CDOTA_BaseNPC & {
    ManageModelChanges?: () => void;
    ForcePlayActivityOnce?: (activity: GameActivity_t) => void;
};

/**
 * Pre-allocates `t->array` to `asize = 16384, hmask = 0` on Server LuaJIT by filling `1..16382, 0`
 * before resetting slots to `nil` in place (`0` runtime `lj_tab_newkey` / hash growth across `0..16382`).
 */
function createPreSizedSoATable<T>(): Record<number, T | undefined> {
    const tbl: Record<number, unknown> = {};
    if (typeof IsServer === "function" && IsServer()) {
        for (let i = 1; i <= SoA.MAX_UNIT_SOA_SLOT; i++) {
            tbl[i] = false;
        }
        tbl[0] = false;
        for (let i = 0; i <= SoA.MAX_UNIT_SOA_SLOT; i++) {
            tbl[i] = undefined;
        }
    }
    return tbl as Record<number, T | undefined>;
}

function createPreSizedIntTable(defaultVal: number): Record<number, number> {
    const tbl: Record<number, number> = {};
    if (typeof IsServer === "function" && IsServer()) {
        for (let i = 1; i <= SoA.MAX_UNIT_SOA_SLOT; i++) {
            tbl[i] = defaultVal;
        }
        tbl[0] = defaultVal;
    }
    return tbl;
}

function createEmptyDresserSoA(): DresserSoAState {
    return {
        dressedOnce: createPreSizedSoATable<boolean>(),
        suppressNative: createPreSizedSoATable<boolean>(),
        attachedProps: createPreSizedSoATable<CBaseEntity[]>(),
        propSlots: createPreSizedSoATable<(CBaseEntity | undefined)[]>(),
        attachedParticles: createPreSizedSoATable<ParticleID[]>(),
        particlesSuspended: createPreSizedSoATable<boolean>(),
        particleSuspendMask: createPreSizedSoATable<number>(),
        particleRecipe: createPreSizedSoATable<UnitParticleRestoreRecipe>(),
        wearableStyle: createPreSizedSoATable<WearableStyle>(),
        nightSpec: createPreSizedSoATable<UnitExtendedNightSpec>(),
        customRig: createPreSizedSoATable<string>(),
        baseModel: createPreSizedSoATable<string>(),
        customEntryUid: createPreSizedSoATable<string>(),
        wargameKey: createPreSizedSoATable<string>(),
        isCommanderSkin: createPreSizedSoATable<boolean>(),
        rosterTint: createPreSizedSoATable<readonly [number, number, number]>(),
        dressedBaseScale: createPreSizedSoATable<number>(),
        currentTargetScale: createPreSizedSoATable<number>(),
        targetEffHull: createPreSizedSoATable<number>(),
        targetSetHull: createPreSizedSoATable<number>(),
    };
}

function getOrInitServerDresserSoA(): DresserSoAState | undefined {
    if (!IsServer()) {
        return undefined;
    }
    const g = globalThis as unknown as {
        __otDresserSoA?: DresserSoAState & {
            dressedOnce?: Record<number, boolean | undefined>;
            wargameKey?: Record<number, string | undefined>;
            particleSuspendMask?: Record<number, number | undefined>;
        };
    };
    if (g.__otDresserSoA === undefined) {
        g.__otDresserSoA = createEmptyDresserSoA();
    } else {
        g.__otDresserSoA.wearableStyle ??= createPreSizedSoATable<WearableStyle>();
        if (g.__otDresserSoA.rosterTint === undefined) {
            (g.__otDresserSoA as { rosterTint: DresserSoAState["rosterTint"] }).rosterTint =
                createPreSizedSoATable<readonly [number, number, number]>();
        }
        if (g.__otDresserSoA.dressedOnce === undefined) {
            (g.__otDresserSoA as { dressedOnce: Record<number, boolean | undefined> }).dressedOnce =
                createPreSizedSoATable<boolean>();
        }
        if (g.__otDresserSoA.wargameKey === undefined) {
            (g.__otDresserSoA as { wargameKey: Record<number, string | undefined> }).wargameKey =
                createPreSizedSoATable<string>();
        }
        if (g.__otDresserSoA.particleSuspendMask === undefined) {
            (g.__otDresserSoA as { particleSuspendMask: Record<number, number | undefined> }).particleSuspendMask =
                createPreSizedSoATable<number>();
        }
    }
    return g.__otDresserSoA;
}

function getOrInitNsPropHiddenMask(): Record<number, number> | undefined {
    if (!IsServer()) {
        return undefined;
    }
    const g = globalThis as unknown as { __otNsPropHiddenMask?: Record<number, number> };
    if (g.__otNsPropHiddenMask === undefined) {
        g.__otNsPropHiddenMask = createPreSizedIntTable(0);
    }
    return g.__otNsPropHiddenMask;
}

/** Packed module state (`1` LuaJIT upvalue across all dresser functions). */
const S = {
    soa: getOrInitServerDresserSoA(),
    nsPropHiddenMask: getOrInitNsPropHiddenMask(),
    cachedRosterFull: undefined as UnitRosterDataFull | undefined,
    cachedUnitLoadouts: undefined as Readonly<Record<string, readonly string[]>> | undefined,
    cachedInvalidateHullFn: undefined as ((entIdx: number) => void) | undefined,
    phasePulseCaster: undefined as CDOTA_BaseNPC | undefined,
    phasePulseAbility: undefined as CDOTA_Ability_DataDriven | undefined,
    ownPropsScratch: {} as Record<number, true | undefined>,
    removedPropsScratch: {} as Record<number, true | undefined>,
    spawnPropTableScratch: { model: "", origin: undefined as unknown as Vector },
    hullReadOutA: 0,
    hullReadOutB: 0,
    itemAmbientBridge: undefined as ItemAmbientVfxBridge | undefined,
};

export interface ItemAmbientVfxBridge {
    onSuspendChanged(entIdx: number, unit: CBaseEntity | undefined, suspended: boolean, immediate: boolean): void;
    onRedressed(entIdx: number, unit: CDOTA_BaseNPC): void;
    onDestroyed(entIdx: number, clearDesired: boolean): void;
}

export function registerItemAmbientVfxBridge(bridge: ItemAmbientVfxBridge): void {
    if (IsServer()) S.itemAmbientBridge = bridge;
}

export function isUnitParticleSuspended(entIdx: number): boolean {
    if (!IsServer() || S.soa === undefined || entIdx < 0) return false;
    return (S.soa.particleSuspendMask[entIdx] ?? 0) !== 0 || isUnitNoDrawActive(entIdx);
}

function clearBoolScratch(tbl: Record<number, true | undefined>): void {
    for (const k in tbl) {
        tbl[k] = undefined;
    }
}

/** Static `this: void` pcall trampolines (`0` runtime `FNEW` closures across `400x` `200v200` spawns & teardowns). */
const FFI = {
    setHullRadius(this: void, unit: CDOTA_BaseNPC, r: number): void {
        unit.SetHullRadius(r);
    },
    readHullAndPadded(this: void, unit: CDOTA_BaseNPC): void {
        S.hullReadOutA = unit.GetHullRadius();
        S.hullReadOutB = unit.GetPaddedCollisionRadius();
    },
    createPhaseCaster(this: void, casterNpc: string, pos: Vector): CDOTA_BaseNPC {
        return CreateUnitByName(casterNpc, pos, false, undefined, undefined, DotaTeam.NEUTRALS);
    },
    addNoDraw(this: void, unit: CDOTA_BaseNPC): void {
        unit.AddNoDraw();
    },
    addNoDrawEffect(this: void, ent: CBaseEntity): void {
        ent.AddEffects(EF_NODRAW_FLAG);
    },
    removeNoDrawEffect(this: void, ent: CBaseEntity): void {
        ent.RemoveEffects(EF_NODRAW_FLAG);
    },
    addInvulnMod(this: void, unit: CDOTA_BaseNPC): void {
        unit.AddNewModifier(unit, undefined, "modifier_invulnerable", {});
    },
    addAbility(this: void, unit: CDOTA_BaseNPC, name: string): CDOTABaseAbility {
        return unit.AddAbility(name);
    },
    applyRigSync(this: void, unit: CDOTA_BaseNPC, rig: string, changed: boolean): void {
        const eng = unit as EngineAnimBindableNpc;
        unit.SetOriginalModel(rig);
        if (changed && typeof eng.ManageModelChanges === "function") {
            eng.ManageModelChanges();
        }
        if ((unit.GetModelName() ?? "") !== rig) {
            unit.SetModel(rig);
        }
    },
    setOrigAndModel(this: void, unit: CDOTA_BaseNPC, rig: string): void {
        unit.SetOriginalModel(rig);
        unit.SetModel(rig);
    },
    forcePlayIdle(this: void, hero: CDOTA_BaseNPC): void {
        (hero as EngineAnimBindableNpc).ForcePlayActivityOnce?.(GameActivity.DOTA_IDLE);
    },
    setMaterialGroup(this: void, animEnt: CBaseAnimatingActivity, mg: string): void {
        animEnt.SetMaterialGroup(mg);
    },
    setBodygroup(this: void, animEnt: CBaseAnimatingActivity, bgName: string, bgVal: number): void {
        animEnt.SetBodygroupByName(bgName, bgVal);
    },
    setRenderColor(this: void, ent: CBaseAnimatingActivity, r: number, g: number, b: number): void {
        ent.SetRenderColor(r, g, b);
    },
    spawnPropDynamic(this: void, mdl: string, origin: Vector): CBaseEntity {
        const tbl = S.spawnPropTableScratch;
        tbl.model = mdl;
        tbl.origin = origin;
        return SpawnEntityFromTableSynchronous("prop_dynamic", tbl);
    },
    setOwnerAndFollow(this: void, prop: CBaseEntity, parent: CDOTA_BaseNPC): void {
        prop.SetOwner(parent);
        prop.FollowEntity(parent, true);
    },
    startWearableIdle(this: void, prop: CBaseEntity, seqName: string): void {
        (prop as CBaseAnimatingActivity).ResetSequence(seqName);
    },
    clearActivityMods(this: void, unit: CDOTA_BaseNPC): void {
        unit.ClearActivityModifiers();
    },
    addActivityMod(this: void, unit: CDOTA_BaseNPC, mod: string): void {
        unit.AddActivityModifier(mod);
    },
    createParticle(this: void, fx: string, pa: ParticleAttachment, ent: CBaseAnimatingActivity): ParticleID {
        return ParticleManager.CreateParticle(fx, pa, ent);
    },
    setParticleCpVec(this: void, p: ParticleID, cp: number, x: number, y: number, z: number): void {
        ParticleManager.SetParticleControl(p, cp, Vector(x, y, z));
    },
    setParticleControlEnt(
        this: void,
        p: ParticleID,
        cp: number,
        ent: CBaseAnimatingActivity,
        pa: ParticleAttachment,
        att: string,
        org: Vector,
    ): void {
        ParticleManager.SetParticleControlEnt(p, cp, ent, pa, att, org, true);
    },
    hideForeignModel(this: void, ch: CBaseEntity): void {
        (ch as CBaseModelEntity).SetModel(DRESSER_CFG.EMPTY_INVISIBLE_PROP);
        ch.AddEffects(EF_NODRAW_FLAG);
    },
    utilRemove(this: void, ent: CBaseEntity): void {
        UTIL_Remove(ent);
    },
    addNativeMod(this: void, unit: CDOTA_BaseNPC, modName: string): void {
        unit.AddNewModifier(unit, undefined, modName, {});
    },
    setRangedProj(this: void, unit: CDOTA_BaseNPC, projName: string): void {
        unit.SetRangedProjectileName(projName);
    },
    takeItem(this: void, npc: CDOTA_BaseNPC, it: CDOTA_Item): void {
        npc.TakeItem(it);
    },
};

function clearDresserSoASlot(entIdx: number): void {
    const soa = S.soa;
    if (soa === undefined || entIdx < 0 || entIdx > SoA.MAX_UNIT_SOA_SLOT) {
        return;
    }
    soa.dressedOnce[entIdx] = undefined;
    soa.suppressNative[entIdx] = undefined;
    soa.attachedProps[entIdx] = undefined;
    soa.propSlots[entIdx] = undefined;
    soa.wearableStyle[entIdx] = undefined;
    soa.attachedParticles[entIdx] = undefined;
    soa.particlesSuspended[entIdx] = undefined;
    soa.particleSuspendMask[entIdx] = undefined;
    soa.particleRecipe[entIdx] = undefined;
    soa.nightSpec[entIdx] = undefined;
    soa.customRig[entIdx] = undefined;
    soa.baseModel[entIdx] = undefined;
    soa.customEntryUid[entIdx] = undefined;
    soa.wargameKey[entIdx] = undefined;
    soa.isCommanderSkin[entIdx] = undefined;
    soa.rosterTint[entIdx] = undefined;
    soa.dressedBaseScale[entIdx] = undefined;
    soa.currentTargetScale[entIdx] = undefined;
    soa.targetEffHull[entIdx] = undefined;
    soa.targetSetHull[entIdx] = undefined;
}

export function getDressedUnitCustomRig(unit: CBaseEntity | undefined): string {
    if (!IsServer() || S.soa === undefined) {
        return "";
    }
    const entIdx = SoA.uEntIdx(unit);
    if (entIdx < 0) {
        return "";
    }
    const rig = S.soa.customRig[entIdx];
    if (rig !== undefined && rig !== "") {
        return rig;
    }
    return S.soa.baseModel[entIdx] ?? "";
}

export function getDressedUnitSkinKey(unit: CBaseEntity | undefined): string {
    if (!IsServer() || S.soa === undefined || unit === undefined || unit.IsNull()) {
        return "";
    }
    const entIdx = SoA.uEntIdx(unit);
    if (entIdx < 0) {
        return "";
    }
    const uid = S.soa.customEntryUid[entIdx] ?? "";
    const rig = S.soa.customRig[entIdx] ?? S.soa.baseModel[entIdx] ?? "";
    const scale = S.soa.currentTargetScale[entIdx] ?? S.soa.dressedBaseScale[entIdx] ?? 1;
    return `${uid}|${rig}|${scale}`;
}

export function setDressedUnitTargetScale(unit: CDOTA_BaseNPC | undefined, scale: number): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || scale <= 0) {
        return;
    }
    const entIdx = SoA.uEntIdx(unit);
    if (entIdx >= 0 && S.soa !== undefined) {
        S.soa.currentTargetScale[entIdx] = scale;
    }
    unit.SetModelScale(scale);
}

function isOmgProxyUnit(entIdx: number): boolean {
    return (
        (globalThis as { __otInOmgProxySpawn?: boolean }).__otInOmgProxySpawn === true ||
        (entIdx >= 0 && SoA.hasUnitFlag(entIdx, SoA.UnitFlag.OMG_PROXY))
    );
}

type RenderAlphaEntity = CBaseAnimatingActivity & {
    SetRenderMode?: (mode: number) => void;
    SetRenderAlpha?: (alpha: number) => void;
};

function setPhantomPropRenderSafe(this: void, prop: CBaseEntity): void {
    const anim = prop as RenderAlphaEntity;
    anim.SetRenderMode?.(1);
    anim.SetRenderAlpha?.(140);
    anim.SetRenderColor(145, 170, 210);
}

function setPhantomRootRenderSafe(this: void, unit: CDOTA_BaseNPC): void {
    unit.SetRenderColor(145, 170, 210);
}

function setCustomPhantomRenderSafe(
    this: void,
    ent: CBaseEntity,
    r: number,
    g: number,
    b: number,
    alpha: number,
): void {
    const anim = ent as RenderAlphaEntity;
    anim.SetRenderMode?.(1);
    anim.SetRenderAlpha?.(alpha);
    anim.SetRenderColor(r, g, b);
}

export function applyCustomPhantomRender(
    npc: CDOTA_BaseNPC | undefined,
    r: number,
    g: number,
    b: number,
    alpha: number,
): void {
    if (!IsServer() || npc === undefined || npc.IsNull()) {
        return;
    }
    pcall(setCustomPhantomRenderSafe, npc, r, g, b, alpha);
    const entIdx = SoA.uEntIdx(npc);
    const props = S.soa !== undefined && entIdx >= 0 ? S.soa.attachedProps[entIdx] : undefined;
    if (props === undefined) {
        return;
    }
    for (let i = 0; i < props.length; i++) {
        const p = props[i];
        if (p !== undefined && !p.IsNull()) {
            pcall(setCustomPhantomRenderSafe, p, r, g, b, alpha);
        }
    }
}

function applyOmgPhantomWearableRender(unit: CDOTA_BaseNPC, entIdx: number): void {
    if (!unit.IsNull()) {
        pcall(setPhantomRootRenderSafe, unit);
    }
    const props = S.soa !== undefined && entIdx >= 0 ? S.soa.attachedProps[entIdx] : undefined;
    if (props === undefined) {
        return;
    }
    for (let i = 0; i < props.length; i++) {
        const p = props[i];
        if (p !== undefined && !p.IsNull()) {
            pcall(setPhantomPropRenderSafe, p);
        }
    }
}

export function syncOmgPhantomShapeshift(
    phantom: CDOTA_BaseNPC | undefined,
    targetMdl: string,
    transformed: boolean,
    targetScale?: number,
): void {
    if (!IsServer() || phantom === undefined || phantom.IsNull() || S.soa === undefined) {
        return;
    }
    const entIdx = SoA.uEntIdx(phantom);
    if (entIdx < 0) {
        return;
    }
    const props = S.soa.attachedProps[entIdx];
    if (transformed) {
        setUnitTransformVfxSuspended(phantom, true);
        if (targetMdl !== "" && !isPlaceholderHeroModelName(targetMdl)) {
            applyRigModelWithEngineSync(phantom, targetMdl);
        }
        pcall(setPhantomRootRenderSafe, phantom);
        if (targetScale !== undefined && targetScale > 0 && math.abs(phantom.GetModelScale() - targetScale) > 0.005) {
            phantom.SetModelScale(targetScale);
        }
        if (props !== undefined) {
            for (let i = 0; i < props.length; i++) {
                const p = props[i];
                if (p !== undefined && !p.IsNull()) {
                    const pIdx = SoA.uEntIdx(p);
                    if (pIdx >= 0) {
                        SoA.setUnitFlag(pIdx, SoA.UnitFlag.TRANSFORM_HIDDEN);
                    }
                    pcall(FFI.addNoDrawEffect, p);
                }
            }
        }
        return;
    }
    const unitHidden = isUnitNoDrawActive(entIdx);
    if (props !== undefined) {
        for (let i = 0; i < props.length; i++) {
            const p = props[i];
            if (p !== undefined && !p.IsNull()) {
                const pIdx = SoA.uEntIdx(p);
                if (pIdx >= 0) {
                    SoA.clearUnitFlag(pIdx, SoA.UnitFlag.TRANSFORM_HIDDEN);
                }
                if (!unitHidden && !shouldKeepChildPermanentlyHidden(p)) {
                    pcall(FFI.removeNoDrawEffect, p);
                }
            }
        }
    }
    reassertDressedHeroVisuals(phantom, targetScale);
    applyOmgPhantomWearableRender(phantom, entIdx);
    setUnitTransformVfxSuspended(phantom, false);
}

function isUnitNoDrawActive(entIdx: number): boolean {
    return entIdx >= 0 && (SoA.UnitStateSoA.noDrawMask[entIdx] ?? 0) !== 0;
}

function hasPendingSpawnNoDraw(entIdx: number): boolean {
    return entIdx >= 0 && ((SoA.UnitStateSoA.noDrawMask[entIdx] ?? 0) & PENDING_HERO_SPAWN_NODRAW_MASK) !== 0;
}

function isSuppressNativeWearables(_unit: CBaseEntity, entIdx: number): boolean {
    if (entIdx < 0) {
        return false;
    }
    if (S.soa !== undefined && S.soa.suppressNative[entIdx] === true) {
        return true;
    }
    return SoA.hasUnitFlag(entIdx, SoA.UnitFlag.SUPPRESS_NATIVE_WEARABLES);
}

function getServerRosterFull(): UnitRosterDataFull | undefined {
    if (!IsServer()) {
        return undefined;
    }
    if (S.cachedRosterFull === undefined) {
        const mod = require("units/data/roster_specs") as unknown as UnitRosterDataFull | undefined;
        if (mod === undefined || mod.UNIT_ENTRIES === undefined) {
            error("[UNIT_DRESSER] Missing UNIT_ENTRIES in units/data/roster_specs");
        }
        S.cachedRosterFull = mod;
    }
    return S.cachedRosterFull;
}

function getServerUnitLoadouts(): Readonly<Record<string, readonly string[]>> | undefined {
    if (!IsServer()) {
        return undefined;
    }
    if (S.cachedUnitLoadouts === undefined) {
        const mod = require("units/data/ability_specs") as UnitAbilitySpecsDataPartial | undefined;
        S.cachedUnitLoadouts = mod?.UNIT_LOADOUTS ?? {};
    }
    return S.cachedUnitLoadouts;
}

function resolveCmdUidByHero(roster: UnitRosterDataFull, heroNpc: string): string | undefined {
    if (heroNpc === "") {
        return undefined;
    }
    return (
        roster.UNIT_CMD_BY_HERO[heroNpc] ??
        (string.sub(heroNpc, 1, 14) !== "npc_dota_hero_"
            ? roster.UNIT_CMD_BY_HERO["npc_dota_hero_" + heroNpc]
            : undefined)
    );
}

/**
 * `O(1)` canonical uppercase `UID` resolver via `UNIT_ENTRIES` + `UNIT_ALIAS_TO_UID`.
 */
function resolveRosterUid(roster: UnitRosterDataFull, idOrNpc: string, unitName?: string): string | undefined {
    if (idOrNpc !== "") {
        if (roster.UNIT_ENTRIES[idOrNpc] !== undefined) {
            return idOrNpc;
        }
        const aliasHit = roster.UNIT_ALIAS_TO_UID[idOrNpc] ?? roster.UNIT_ALIAS_TO_UID[string.lower(idOrNpc)];
        if (aliasHit !== undefined && roster.UNIT_ENTRIES[aliasHit] !== undefined) {
            return aliasHit;
        }
    }
    if (unitName !== undefined && unitName !== "") {
        if (roster.UNIT_ENTRIES[unitName] !== undefined) {
            return unitName;
        }
        const unitHit = roster.UNIT_ALIAS_TO_UID[unitName] ?? roster.UNIT_ALIAS_TO_UID[string.lower(unitName)];
        if (unitHit !== undefined && roster.UNIT_ENTRIES[unitHit] !== undefined) {
            return unitHit;
        }
    }
    return undefined;
}

function srvRequire<T>(modName: string): T {
    return require(modName) as T;
}

function safeInvalidateCachedUnitHull(unit: CDOTA_BaseNPC | undefined): void {
    if (unit === undefined || unit.IsNull() || typeof unit.entindex !== "function") {
        return;
    }
    if (S.cachedInvalidateHullFn === undefined) {
        S.cachedInvalidateHullFn = srvRequire<{
            invalidateCachedUnitHull?: (entIdx: number) => void;
        }>("units.ai.iaus_core").invalidateCachedUnitHull;
    }
    if (S.cachedInvalidateHullFn !== undefined) {
        S.cachedInvalidateHullFn(unit.entindex() as number);
    }
}

function resolveCustomFallbackHull(npcName: string): number {
    if (string.sub(npcName, 1, 11) === "npc_ot_u_eb") return 54;
    if (npcName === "npc_dota_hero_target_dummy") return 36;
    return 24;
}

function resolveSetHull(npcName: string, rawHull: number | undefined, fallback: number): number {
    const roster = getServerRosterFull();
    const wg = npcName !== "" && roster !== undefined ? roster.UNIT_NPC_WARGAME_SPECS[npcName] : undefined;
    if (
        wg !== undefined &&
        wg.set_hull !== undefined &&
        (wg.set_hull > 0 || (wg.set_hull === 0 && wg.loco === "AIR"))
    ) {
        return wg.set_hull;
    }
    if (rawHull !== undefined && rawHull > 0) {
        return rawHull;
    }
    const customFb = resolveCustomFallbackHull(npcName);
    if (customFb > 0) {
        return customFb;
    }
    return fallback;
}

function resolvePadHull(npcName: string, setHull: number): number {
    const roster = getServerRosterFull();
    const wg = npcName !== "" && roster !== undefined ? roster.UNIT_NPC_WARGAME_SPECS[npcName] : undefined;
    if (wg !== undefined && wg.pad_hull !== undefined && wg.pad_hull >= 0) {
        return wg.pad_hull;
    }
    if (
        npcName === "npc_dota_hero_target_dummy" ||
        string.sub(npcName, 1, 9) === "npc_ot_u_"
    ) {
        return setHull;
    }
    if (string.sub(npcName, 1, 14) === "npc_dota_hero_") {
        return setHull + 3;
    }
    return setHull + 3;
}

/**
 * Applies `targetEffPadHull` onto `unit` while compensating live `GetPaddedCollisionRadius() - GetHullRadius()`
 * (`pad = 0.0` on `DOTA_HULL_SIZE_HUGE`, `pad = 3.0` on native `npc_dota_hero_*`, `20/24` on `REGULAR/SIEGE`).
 */
export function applyExactPaddedHull(
    unit: CDOTA_BaseNPC | undefined,
    targetEffPadHull: number,
    fallbackSetHull: number,
): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) {
        return;
    }
    const baseSet = math.max(0, fallbackSetHull >= 0 ? fallbackSetHull : 24);
    let finalSetHull = baseSet;
    let resolvedPad = 0;
    pcall(FFI.setHullRadius, unit, baseSet);
    if (
        typeof unit.GetPaddedCollisionRadius === "function" &&
        typeof unit.GetHullRadius === "function"
    ) {
        const [okRead] = pcall(FFI.readHullAndPadded, unit);
        if (okRead) {
            const liveHull = S.hullReadOutA;
            const livePadded = S.hullReadOutB;
            const livePad = livePadded - liveHull;
            if (livePad >= 0 && livePad <= 32) {
                resolvedPad = livePad;
                if (targetEffPadHull >= 0) {
                    finalSetHull = math.max(0, targetEffPadHull - livePad);
                    if (math.abs(finalSetHull - liveHull) > 0.01) {
                        pcall(FFI.setHullRadius, unit, finalSetHull);
                    }
                }
            }
        }
    }
    const entIdx = unit.entindex() as number;
    if (entIdx >= 0) {
        S.soa.targetEffHull[entIdx] = targetEffPadHull >= 0 ? targetEffPadHull : finalSetHull + resolvedPad;
        S.soa.targetSetHull[entIdx] = finalSetHull;
    }
    safeInvalidateCachedUnitHull(unit);
}

/** Reasserts a unit's exact wargame collision hull after `RespawnHero(false, false)` or `SetModel` swaps. */
export function reassertUnitCollisionHull(unit: CDOTA_BaseNPC | undefined): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) {
        return;
    }
    const entIdx = SoA.uEntIdx(unit);
    const savedEff = entIdx >= 0 ? S.soa.targetEffHull[entIdx] : undefined;
    if (savedEff !== undefined && savedEff >= 0) {
        const savedSet = S.soa.targetSetHull[entIdx];
        if (
            savedSet !== undefined &&
            typeof unit.GetHullRadius === "function" &&
            typeof unit.GetPaddedCollisionRadius === "function"
        ) {
            const [okRead] = pcall(FFI.readHullAndPadded, unit);
            if (
                okRead &&
                math.abs(S.hullReadOutA - savedSet) <= 0.01 &&
                math.abs(S.hullReadOutB - savedEff) <= 0.05
            ) {
                return;
            }
        }
        applyExactPaddedHull(unit, savedEff, savedSet ?? 24);
        return;
    }
    const wgKey = entIdx >= 0 ? (S.soa.wargameKey[entIdx] ?? "") : "";
    if (wgKey !== "") {
        const setH = resolveSetHull(wgKey, undefined, 24);
        const padH = resolvePadHull(wgKey, setH);
        applyExactPaddedHull(unit, padH, setH);
        return;
    }
    const roster = getServerRosterFull();
    const unitName = unit.GetUnitName();
    if (roster !== undefined) {
        const entryUid =
            (entIdx >= 0 ? S.soa.customEntryUid[entIdx] : undefined) ??
            resolveCmdUidByHero(roster, unitName) ??
            resolveRosterUid(roster, unitName);
        const spec = entryUid !== undefined ? roster.UNIT_ENTRIES[entryUid] : undefined;
        if (spec !== undefined) {
            const resolvedWgKey = spec.cap !== "" ? spec.cap : (spec.npcs[0] ?? unitName);
            if (entIdx >= 0) {
                S.soa.wargameKey[entIdx] = resolvedWgKey;
            }
            const setH = resolveSetHull(resolvedWgKey, spec.hull, 24);
            const padH = resolvePadHull(resolvedWgKey, setH);
            applyExactPaddedHull(unit, padH, setH);
            return;
        }
    }
    const customFb = resolveCustomFallbackHull(unitName);
    if (customFb > 0) {
        applyExactPaddedHull(unit, resolvePadHull(unitName, customFb), customFb);
        return;
    }
    safeInvalidateCachedUnitHull(unit);
}

function ensureUnitPhasePulseAbility(): CDOTA_Ability_DataDriven | undefined {
    if (
        S.phasePulseCaster !== undefined &&
        !S.phasePulseCaster.IsNull() &&
        S.phasePulseCaster.IsAlive() &&
        S.phasePulseAbility !== undefined &&
        !S.phasePulseAbility.IsNull()
    ) {
        if (S.phasePulseAbility.GetLevel() < 1) {
            S.phasePulseAbility.SetLevel(1);
        }
        return S.phasePulseAbility;
    }

    const casterNpc =
        typeof GetUnitKeyValuesByName === "function" && GetUnitKeyValuesByName("npc_ot_u_cam_anchor") !== undefined
            ? "npc_ot_u_cam_anchor"
            : "npc_dota_thinker";
    const parkedPos = Vector(
        DresserConst.PARKED_PULSE_CASTER_X,
        DresserConst.PARKED_PULSE_CASTER_Y,
        DresserConst.PARKED_PULSE_CASTER_Z,
    );
    const [okSpawn, spawned] = pcall(FFI.createPhaseCaster, casterNpc, parkedPos);
    if (!okSpawn || spawned === undefined || spawned.IsNull()) {
        return undefined;
    }
    S.phasePulseCaster = spawned;
    SoA.setEntFlag(spawned, SoA.UnitFlag.PERSISTENT | SoA.UnitFlag.COSMETIC_PROP, true);
    pcall(FFI.addNoDraw, spawned);
    pcall(FFI.addNoDrawEffect, spawned);
    pcall(FFI.addInvulnMod, spawned);

    let ab = spawned.FindAbilityByName("ot_u_phase_pulse_applier");
    if (ab === undefined || ab.IsNull()) {
        const [okAb, addedAb] = pcall(FFI.addAbility, spawned, "ot_u_phase_pulse_applier");
        if (okAb) {
            ab = addedAb;
        }
    }
    if (ab === undefined || ab.IsNull()) {
        return undefined;
    }
    if (ab.GetLevel() < 1) {
        ab.SetLevel(1);
    }
    const ddAb = ab as CDOTA_Ability_DataDriven;
    if (typeof (ddAb as Partial<CDOTA_Ability_DataDriven>).ApplyDataDrivenModifier !== "function") {
        return undefined;
    }
    S.phasePulseAbility = ddAb;
    return S.phasePulseAbility;
}

export function isAirPathingUnit(unit: CDOTA_BaseNPC | undefined): boolean {
    if (unit === undefined || unit.IsNull()) {
        return false;
    }
    return unit.HasFlyMovementCapability();
}

export function applyUnitCombatFreePath(unit: CDOTA_BaseNPC | undefined, enableFreeFightAcquire = false): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || !unit.IsAlive()) {
        return;
    }
    const eIdx = SoA.uEntIdx(unit);
    if (eIdx < 0) {
        return;
    }
    if (!SoA.hasUnitFlag2(eIdx, SoA.UnitFlag2.COMBAT_FREE_PATH_STAMPED)) {
        const ab = ensureUnitPhasePulseAbility();
        if (ab !== undefined && S.phasePulseCaster !== undefined && !S.phasePulseCaster.IsNull()) {
            ab.ApplyDataDrivenModifier(unit, unit, DRESSER_CFG.KV_FREE_PATH_MOD, {});
            SoA.setUnitFlag2(eIdx, SoA.UnitFlag2.COMBAT_FREE_PATH_STAMPED);
        }
        if (enableFreeFightAcquire) {
            unit.SetIdleAcquire(true);
            unit.SetAcquisitionRange(3200);
        }
    }
}

export function removeUnitCombatFreePath(unit: CDOTA_BaseNPC | undefined): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) {
        return;
    }
    const eIdx = SoA.uEntIdx(unit);
    if (eIdx >= 0) {
        SoA.clearUnitFlag2(eIdx, SoA.UnitFlag2.COMBAT_FREE_PATH_STAMPED);
    }
    unit.RemoveModifierByName(DRESSER_CFG.KV_FREE_PATH_MOD);
}

export function isPlaceholderHeroModelName(mdl: string): boolean {
    if (mdl === "") {
        return false;
    }
    const low = string.lower(mdl);
    return (
        string.find(low, "error.vmdl", 1, true)[0] !== undefined ||
        string.find(low, "invisiblebox.vmdl", 1, true)[0] !== undefined ||
        string.find(low, "dummy_large.vmdl", 1, true)[0] !== undefined
    );
}

function applyRigModelWithEngineSync(unit: CDOTA_BaseNPC, rig: string): boolean {
    if (unit === undefined || unit.IsNull() || rig === "") {
        return false;
    }
    const prev = unit.GetModelName() ?? "";
    const changed = prev !== rig;
    pcall(FFI.applyRigSync, unit, rig, changed);
    return changed;
}

function syncHeroIdleActivityAfterDress(hero: CDOTA_BaseNPC): void {
    if (
        hero === undefined ||
        hero.IsNull() ||
        !hero.IsAlive() ||
        hero.IsChanneling() ||
        hero.IsAttacking() ||
        SoA.hasEntFlag(hero, SoA.UnitFlag.OMG_PROXY)
    ) {
        return;
    }
    if (
        hero.HasModifier("modifier_monkey_king_fur_army_soldier_hidden") ||
        hero.HasModifier("modifier_monkey_king_fur_army_soldier_inactive") ||
        hero.HasModifier("modifier_monkey_king_fur_army_soldier_in_position") ||
        hero.HasModifier("modifier_monkey_king_fur_army_soldier")
    ) {
        pcall(FFI.forcePlayIdle, hero);
        return;
    }
    if (!hero.IsMoving()) {
        pcall(FFI.forcePlayIdle, hero);
    }
}

function recordPropOnUnit(entIdx: number, prop: CBaseEntity): void {
    const soa = S.soa;
    if (soa === undefined || entIdx < 0 || entIdx > SoA.MAX_UNIT_SOA_SLOT) {
        return;
    }
    let arr = soa.attachedProps[entIdx];
    if (arr === undefined) {
        arr = [];
        soa.attachedProps[entIdx] = arr;
    }
    arr.push(prop);
}

function recordParticleOnUnit(entIdx: number, p: ParticleID): void {
    const soa = S.soa;
    if (soa === undefined || entIdx < 0) {
        return;
    }
    let arr = soa.attachedParticles[entIdx];
    if (arr === undefined) {
        arr = [];
        soa.attachedParticles[entIdx] = arr;
    }
    arr.push(p);
}

/**
 * Single-pass visual override applier (`rbg` and `wbg` already pre-merge default meshgroups + per-unit styles).
 */
export function applyVisualOverridesToEntity(
    ent: CBaseEntity | undefined,
    _mdl: string | undefined,
    bgsOverride: Readonly<Record<string, number>> | undefined,
    mgOverride: string | undefined,
    tint: readonly [number, number, number] | undefined,
): void {
    if (!IsServer() || ent === undefined || ent.IsNull()) {
        return;
    }
    const animEnt = ent as CBaseAnimatingActivity;
    if (mgOverride !== undefined && mgOverride !== "") {
        pcall(FFI.setMaterialGroup, animEnt, tostring(mgOverride));
    }
    if (bgsOverride !== undefined) {
        for (const bgName in bgsOverride) {
            const bgVal = bgsOverride[bgName];
            pcall(FFI.setBodygroup, animEnt, bgName, bgVal);
        }
    }
    if (tint !== undefined) {
        pcall(FFI.setRenderColor, animEnt, tint[0], tint[1], tint[2]);
    }
}

function spawnWearableEntity(
    parent: CDOTA_BaseNPC,
    mdl: string,
    bgsOverride: Readonly<Record<string, number>> | undefined,
    mgOverride: string | undefined,
    tint: readonly [number, number, number] | undefined,
    _markCmdCustomProp = false,
    checkIoTi7IdleSeq = false,
): CBaseEntity | undefined {
    if (parent === undefined || parent.IsNull() || mdl === "") {
        return undefined;
    }
    const [okSpawn, prop] = pcall(FFI.spawnPropDynamic, mdl, parent.GetAbsOrigin());
    if (okSpawn && prop !== undefined && !prop.IsNull()) {
        SoA.setEntFlag(prop, SoA.UnitFlag.COSMETIC_PROP, true);
        pcall(FFI.setOwnerAndFollow, prop, parent);
        applyVisualOverridesToEntity(prop, mdl, bgsOverride, mgOverride, tint);
        // Bonemerge follows shared bones. Start the wearable's own loop once for its extra joints.
        let idle = WEARABLE_IDLE_SEQUENCE[mdl];
        if (idle === undefined && checkIoTi7IdleSeq) {
            if (string.find(mdl, "io_ti7", 1, true)[0] !== undefined) {
                idle = "ti7_io_idle";
            } else if (string.find(mdl, "dark_carnival_io", 1, true)[0] !== undefined) {
                idle = "idle";
            } else if (string.find(mdl, "io_calavera", 1, true)[0] !== undefined) {
                idle = "io_calavera_idle_machine";
            }
        }
        if (idle !== undefined) {
            pcall(FFI.startWearableIdle, prop, idle);
        }
        return prop;
    }
    return undefined;
}

function applyPrebakedActivityModifiers(unit: CDOTA_BaseNPC, am: readonly string[], flags: number): void {
    pcall(FFI.clearActivityMods, unit);
    const style = S.soa?.wearableStyle[SoA.uEntIdx(unit)];
    const checkTrollStance = (flags & DresserConst.FLAG_TROLL_MELEE) !== 0;
    const isMeleeNow = checkTrollStance ? unit.GetAttackCapability() === UnitAttackCapability.MELEE_ATTACK : true;
    for (let i = 0; i < am.length; i++) {
        const mod = am[i];
        if (checkTrollStance && mod === "melee" && !isMeleeNow) {
            continue;
        }
        if (style?.uid === "CM014" && style.active && mod === "ti7") continue;
        const restingBack = style?.uid === "CM047" && !style.active && mod === "rage";
        pcall(FFI.addActivityMod, unit, restingBack ? "back" : mod);
    }
    if ((flags & DresserConst.FLAG_TINY_RIG) !== 0) {
        pcall(FFI.addActivityMod, unit, "tree");
        if ((flags & DresserConst.FLAG_TINY_PALM) !== 0) {
            pcall(FFI.addActivityMod, unit, "palm");
        }
    }
}

function applyTinyTreeStanceFromFlags(
    entIdx: number,
    unit: CDOTA_BaseNPC,
    flags: number,
    tint: readonly [number, number, number] | undefined,
    cosmeticHeroMode: boolean,
): CBaseEntity | undefined {
    let spawnedTree: CBaseEntity | undefined;
    if ((flags & DresserConst.FLAG_TINY_DEFAULT_TREE) !== 0) {
        const treeProp = spawnWearableEntity(
            unit,
            DRESSER_CFG.DEFAULT_TINY_TREE_MDL,
            undefined,
            undefined,
            tint,
            cosmeticHeroMode,
            false,
        );
        if (treeProp !== undefined && !treeProp.IsNull()) {
            recordPropOnUnit(entIdx, treeProp);
            spawnedTree = treeProp;
        }
    }
    const modName = cosmeticHeroMode ? "modifier_ot_cmd_tiny_tree" : "mod_ot_u_tiny_tree_grab";
    unit.AddNewModifier(unit, undefined, modName, {
        prestige: (flags & DresserConst.FLAG_TINY_PRESTIGE) !== 0 ? 1 : 0,
        palm: (flags & DresserConst.FLAG_TINY_PALM) !== 0 ? 1 : 0,
    });
    return spawnedTree;
}

/**
 * Applies a persistent RGB render tint onto a dressed hero/creature and all its bonemerged
 * `prop_dynamic` wearables, recording `soa.rosterTint[entIdx]` so `reassertDressedHeroVisuals`
 * preserves the tint across model swaps or refreshes.
 */
export function applyTintedHeroAndAttachments(
    unit: CDOTA_BaseNPC | undefined,
    r: number,
    g: number,
    b: number,
): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) {
        return;
    }
    const entIdx = SoA.uEntIdx(unit);
    const soa = S.soa;
    if (soa !== undefined && entIdx >= 0) {
        soa.rosterTint[entIdx] = [r, g, b];
    }
    pcall(FFI.setRenderColor, unit as CBaseAnimatingActivity, r, g, b);
    const props = soa !== undefined && entIdx >= 0 ? soa.attachedProps[entIdx] : undefined;
    if (props !== undefined) {
        for (let i = 0; i < props.length; i++) {
            const p = props[i];
            if (p !== undefined && !p.IsNull()) {
                pcall(FFI.setRenderColor, p as CBaseAnimatingActivity, r, g, b);
            }
        }
    }
}

/**
 * Applies Mirage astral-violet render tint (`[155, 120, 255]`) and persistent scale multiplier onto
 * the Mirage Commander and all its bonemerged `prop_dynamic` wearables, recording
 * both into `DresserSoA` so `reassertDressedHeroVisuals` preserves the tint and scale.
 */
export function applyMirageVioletTintAndScale(unit: CDOTA_BaseNPC | undefined, scaleMult: number): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) {
        return;
    }
    const entIdx = SoA.uEntIdx(unit);
    const soa = S.soa;
    const tint: readonly [number, number, number] = [155, 120, 255];
    if (soa !== undefined && entIdx >= 0) {
        soa.rosterTint[entIdx] = tint;
    }
    if (scaleMult > 0) {
        const baseScale =
            (soa !== undefined && entIdx >= 0
                ? (soa.currentTargetScale[entIdx] ?? soa.dressedBaseScale[entIdx])
                : undefined) ?? unit.GetModelScale();
        const nextScale = baseScale * scaleMult;
        if (soa !== undefined && entIdx >= 0) {
            soa.currentTargetScale[entIdx] = nextScale;
        }
        if (scaleMult !== 1.0 || math.abs(unit.GetModelScale() - nextScale) > 0.005) {
            unit.SetModelScale(nextScale);
        }
    }
    pcall(FFI.setRenderColor, unit as CBaseAnimatingActivity, tint[0], tint[1], tint[2]);
    const props = soa !== undefined && entIdx >= 0 ? soa.attachedProps[entIdx] : undefined;
    if (props !== undefined) {
        for (let i = 0; i < props.length; i++) {
            const p = props[i];
            if (p !== undefined && !p.IsNull()) {
                pcall(FFI.setRenderColor, p as CBaseAnimatingActivity, tint[0], tint[1], tint[2]);
            }
        }
    }
}

function applyAmbientUnitFX(entIdx: number, unit: CDOTA_BaseNPC, afx: string | undefined): void {
    if (afx === undefined || afx === "") {
        return;
    }
    const pAng = ParticleManager.CreateParticle(afx, ParticleAttachment.ABSORIGIN_FOLLOW, unit);
    pcall(
        FFI.setParticleControlEnt,
        pAng,
        5,
        unit,
        ParticleAttachment.POINT_FOLLOW,
        "attach_hitloc",
        unit.GetAbsOrigin(),
    );
    recordParticleOnUnit(entIdx, pAng);
}

function toFollowParticleAttachment(pa: number): ParticleAttachment {
    if (pa === 0 || pa === 8) {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    if (pa === 2) {
        return ParticleAttachment.CUSTOMORIGIN_FOLLOW;
    }
    if (pa === 4) {
        return ParticleAttachment.POINT_FOLLOW;
    }
    return pa as ParticleAttachment;
}

function buildTrackedPropsByModelMap(trackedProps: readonly CBaseEntity[] | undefined): Record<string, CBaseAnimatingActivity | undefined> {
    const map: Record<string, CBaseAnimatingActivity | undefined> = {};
    if (trackedProps === undefined) {
        return map;
    }
    for (let i = 0; i < trackedProps.length; i++) {
        const tp = trackedProps[i];
        if (tp !== undefined && !tp.IsNull()) {
            const animTp = tp as CBaseAnimatingActivity;
            const tm = string.lower(animTp.GetModelName() ?? "");
            if (tm !== "" && map[tm] === undefined) {
                map[tm] = animTp;
            }
        }
    }
    return map;
}

function entityAttachmentName(ent: CBaseAnimatingActivity | undefined, att: string): string {
    if (ent === undefined || ent.IsNull() || att === "") {
        return "";
    }
    const [ok, res] = pcall(resolvePfxAttachment, ent, att);
    return ok ? res : "";
}

export function findDressedAttachment(unit: CDOTA_BaseNPC, name: string): CBaseAnimatingActivity | undefined {
    if (entityAttachmentName(unit, name) !== "") return unit;
    return findWearableAttachment(unit, name);
}

function findWearableAttachment(unit: CBaseAnimatingActivity, name: string): CBaseAnimatingActivity | undefined {
    const props = S.soa?.attachedProps[SoA.uEntIdx(unit)];
    if (props !== undefined) {
        for (const prop of props) {
            const model = prop as CBaseAnimatingActivity;
            if (entityAttachmentName(model, name) !== "") return model;
        }
    }
    return undefined;
}

registerWearableSocketResolver(findWearableAttachment);

function isWearableStyleActive(unit: CDOTA_BaseNPC, modifier: string): boolean {
    if (!unit.IsAlive()) return false;
    if (modifier === "modifier_troll_warlord_melee") {
        return unit.HasModifier(modifier) || unit.GetAttackCapability() === UnitAttackCapability.MELEE_ATTACK;
    }
    return unit.HasModifier(modifier);
}

function playWearableActivation(prop: CBaseAnimatingActivity | undefined, clip: string, frames: number, idle: string): void {
    if (prop === undefined || prop.IsNull()) return;
    prop.ResetSequence(clip);
    prop.SetContextThink("OtWearableIdle", () => {
        if (!prop.IsNull()) prop.ResetSequence(idle);
        return undefined;
    }, (frames - 1) / 30);
}

function applyWearablePose(style: WearableStyle, transition: boolean): void {
    const active = style.active;
    if (style.uid === "CM014") {
        const sword = style.props[SVEN_SWORD];
        if (sword !== undefined && !sword.IsNull()) {
            if (transition && active) {
                playWearableActivation(sword, "ti7_gods_strength_alt", 51, "ti7_gods_strength_open_idle_alt");
            } else {
                sword.SetContextThink("OtWearableIdle", undefined, 0);
                sword.ResetSequence(active ? "ti7_gods_strength_open_idle_alt" : "sven_ti7_default_idle");
            }
        }
    } else if (style.uid === "CM047" && transition) {
        const back = style.props[LS_RAGE_BACK];
        if (back !== undefined && !back.IsNull()) {
            const model = active ? LS_RAGE_BACK : LS_BACK;
            back.SetModel(model);
            if (active) {
                playWearableActivation(back, "rage_cast1_rage", 21, WEARABLE_IDLE_SEQUENCE[model]!);
            } else {
                back.SetContextThink("OtWearableIdle", undefined, 0);
                back.ResetSequence(WEARABLE_IDLE_SEQUENCE[model]!);
            }
        }
    } else if (style.uid === "CM104") {
        const axes = style.props[TROLL_AXES];
        if (axes !== undefined && !axes.IsNull()) {
            axes.SetMaterialGroup(active ? "1" : "0");
        }
        const shoulders = style.props[TROLL_SHOULDERS];
        if (shoulders !== undefined && !shoulders.IsNull()) {
            shoulders.SetMaterialGroup(active ? "1" : "default");
        }
    }
}

function tintStyledAmbient(style: WearableStyle, fx: string, id: ParticleID): void {
    const active = style.active;
    const enabled = active ? 1 : 0;
    if (style.uid === "CM014") {
        const helm = fx === "particles/econ/items/sven/sven_ti10_helmet/sven_ti10_head_ambient.vpcf";
        const shield = fx === "particles/econ/items/sven/sven_warcry_ti5/sven_shield_ambient_ti_5.vpcf";
        const color = !active ? Vector(58, 118, 255) : shield ? Vector(255, 90, 20) : Vector(255, 50, 10);
        ParticleManager.SetParticleControl(id, helm ? 16 : 1, color);
        ParticleManager.SetParticleControl(id, helm ? 15 : 2, Vector(enabled, 0, 0));
    } else if (style.uid === "CM104") {
        ParticleManager.SetParticleControl(id, 1, active ? Vector(239, 56, 15) : Vector(14, 123, 239));
    } else if (fx === "particles/econ/items/slardar/slardar_ti10_head/slardar_ti10_gold.vpcf") {
        ParticleManager.SetParticleControl(id, 15, Vector(enabled, 0, 0));
    }
}

function createBackboneAmbient(style: WearableStyle): ParticleID | undefined {
    const back = style.props[LS_RAGE_BACK];
    if (back === undefined || back.IsNull()) return undefined;
    const fx = style.active ? LS_RAGE_FX : LS_BACK_FX;
    const p = ParticleManager.CreateParticle(fx, ParticleAttachment.ABSORIGIN_FOLLOW, back);
    if (!style.active) {
        ParticleManager.SetParticleControlEnt(
            p, 1, back, ParticleAttachment.POINT_FOLLOW, "attach_heart", back.GetAbsOrigin(), true,
        );
    }
    style.particles[LS_RAGE_FX] = p;
    return p;
}

/** Called from the existing transform watcher. Keep other slots and suspended recipes intact. */
export function syncWearableStyle(unit: CDOTA_BaseNPC): boolean {
    if (!IsServer()) return false;
    const idx = SoA.uEntIdx(unit);
    const style = S.soa!.wearableStyle[idx];
    if (style === undefined) return false;
    const active = isWearableStyleActive(unit, style.modifier);
    // Berserker's Rage is a toggle and can change without an ability-fully-cast event.
    const watch = active || style.uid === "CM104";
    if (active === style.active) return watch;
    style.active = active;
    const particles = S.soa!.attachedParticles[idx];
    const backFx = style.particles[LS_RAGE_FX];
    if (style.uid === "CM047" && backFx !== undefined && particles !== undefined) {
        ParticleManager.DestroyParticle(backFx, true);
        ParticleManager.ReleaseParticleIndex(backFx);
    }
    applyWearablePose(style, true);
    if (style.uid === "CM047" || style.uid === "CM014") {
        const spec = getServerRosterFull()!.UNIT_ENTRIES[style.uid];
        applyPrebakedActivityModifiers(unit, spec.am, spec.flags);
    }
    if (particles !== undefined && particles.length > 0) {
        if (style.uid === "CM047" && backFx !== undefined) {
            const fx = createBackboneAmbient(style);
            if (fx !== undefined) {
                const pIdx = particles.indexOf(backFx);
                if (pIdx >= 0) particles[pIdx] = fx;
                else particles.push(fx);
            }
        } else {
            for (const path in style.particles) tintStyledAmbient(style, path, style.particles[path]!);
        }
    }
    return watch;
}

function attachCosmeticAmbientVFX(
    entIdx: number,
    unit: CDOTA_BaseNPC,
    vfxKey: string,
    propSlots?: readonly (CBaseEntity | undefined)[],
): boolean {
    if (unit === undefined || unit.IsNull() || vfxKey === "") {
        return false;
    }
    const roster = getServerRosterFull();
    if (roster === undefined) {
        return false;
    }
    const specs = roster.UNIT_NPC_AMBIENT_VFX[vfxKey];
    if (specs === undefined || specs.length === 0) {
        return false;
    }

    const trackedProps = S.soa !== undefined && entIdx >= 0 ? S.soa.attachedProps[entIdx] : undefined;
    let lazyChildByMdl: Record<string, CBaseAnimatingActivity | undefined> | undefined;

    const org = unit.GetAbsOrigin();
    let attachedAny = false;
    const style = S.soa!.wearableStyle[entIdx];
    for (let i = 0; i < specs.length; i++) {
        const sp = specs[i];
        if (style !== undefined && sp.fx === LS_RAGE_FX) {
            const backPfx = createBackboneAmbient(style);
            if (backPfx !== undefined) {
                recordParticleOnUnit(entIdx, backPfx);
                attachedAny = true;
            }
            continue;
        }
        const drv = roster.UNIT_VPCF_DRIVERS[sp.fx];
        let selfEnt: CBaseAnimatingActivity = unit;
        if (sp.wi !== undefined && sp.wi >= 0 && propSlots !== undefined) {
            const slotEnt = propSlots[sp.wi];
            if (slotEnt !== undefined && !slotEnt.IsNull()) {
                selfEnt = slotEnt as CBaseAnimatingActivity;
            }
        }
        if (selfEnt === unit && sp.mdl !== "") {
            if (lazyChildByMdl === undefined) {
                lazyChildByMdl = buildTrackedPropsByModelMap(trackedProps);
            }
            const fallbackProp = lazyChildByMdl[string.lower(sp.mdl)];
            if (fallbackProp !== undefined && !fallbackProp.IsNull()) {
                selfEnt = fallbackProp;
            }
        }
        const rootPa = toFollowParticleAttachment(drv !== undefined ? drv.pa : 1);

        const owner = drv !== undefined && drv.rootSelf === 0 ? unit : selfEnt;
        const [okPfx, p] = pcall(FFI.createParticle, sp.fx, rootPa, owner);
        if (!okPfx || p === undefined) {
            continue;
        }
        attachedAny = true;

        if (drv !== undefined) {
            for (let k = 0; k < drv.cps.length; k++) {
                const c = drv.cps[k];
                if (c.pa === 8 && c.cp > 0) {
                    // WORLDORIGIN entries also reserve snapshot inputs, e.g. Sven's Vigil Triumph CP7.
                    if (c.vec !== undefined) {
                        pcall(FFI.setParticleCpVec, p, c.cp, c.vec[0], c.vec[1], c.vec[2]);
                    }
                } else if (c.att !== "") {
                    const preferSelf = c.self === 1;
                    const primary = preferSelf ? selfEnt : unit;
                    const secondary = preferSelf ? unit : selfEnt;
                    let targetEnt = primary;
                    let attachment = entityAttachmentName(primary, c.att);
                    if (attachment === "" && secondary !== primary) {
                        targetEnt = secondary;
                        attachment = entityAttachmentName(secondary, c.att);
                    }
                    if (attachment === "" && trackedProps !== undefined) {
                        for (let m = 0; m < trackedProps.length; m++) {
                            const cand = trackedProps[m];
                            if (cand === selfEnt) continue;
                            targetEnt = cand as CBaseAnimatingActivity;
                            attachment = entityAttachmentName(targetEnt, c.att);
                            if (attachment !== "") break;
                        }
                    }
                    if (attachment !== "") {
                        pcall(
                            FFI.setParticleControlEnt,
                            p,
                            c.cp,
                            targetEnt,
                            ParticleAttachment.POINT_FOLLOW,
                            attachment,
                            org,
                        );
                    } else {
                        const fbEnt = preferSelf ? selfEnt : unit;
                        const fbTarget = entityAttachmentName(fbEnt, "attach_hitloc") !== ""
                            ? fbEnt
                            : fbEnt !== unit && entityAttachmentName(unit, "attach_hitloc") !== ""
                              ? unit
                              : undefined;
                        const effEnt = fbTarget !== undefined ? fbTarget : fbEnt;
                        const attachType =
                            fbTarget !== undefined
                                ? ParticleAttachment.POINT_FOLLOW
                                : ParticleAttachment.ABSORIGIN_FOLLOW;
                        const attachName = fbTarget !== undefined ? "attach_hitloc" : "";
                        pcall(FFI.setParticleControlEnt, p, c.cp, effEnt, attachType, attachName, org);
                    }
                } else {
                    const entNoAtt = c.self === 1 ? selfEnt : unit;
                    const paCode = toFollowParticleAttachment(c.pa);
                    pcall(FFI.setParticleControlEnt, p, c.cp, entNoAtt, paCode, "", org);
                }
            }
        }

        if (sp.cps !== undefined) {
            for (let cIdx = 0; cIdx < sp.cps.length; cIdx++) {
                const cpSpec = sp.cps[cIdx];
                pcall(FFI.setParticleCpVec, p, cpSpec[0], cpSpec[1], cpSpec[2], cpSpec[3]);
            }
        }

        if (style !== undefined && sp.cps !== undefined) {
            style.particles[sp.fx] = p;
            tintStyledAmbient(style, sp.fx, p);
        }
        recordParticleOnUnit(entIdx, p);
    }
    return attachedAny;
}

function configureAmbientEffects(
    entIdx: number,
    unit: CDOTA_BaseNPC,
    roster: UnitRosterDataFull,
    uid: string,
    spec: UnitRosterEntryRuntime,
    skipHeavy: boolean,
    crowded = false,
    fallbackKey = "",
): void {
    const soa = S.soa!;
    const leader = spec.cat !== "CREEP" && spec.cat !== "BASE_CREEP";
    // A meshless Io uses its particles as the body, even on a lightweight copy.
    const needsBody = (spec.flags & DresserConst.FLAG_WISP_ZERO_MESH) !== 0;
    let key = "";
    if (needsBody || (!skipHeavy && (leader || !crowded))) {
        const catalog = roster.UNIT_NPC_AMBIENT_VFX;
        if (catalog[uid] !== undefined) key = uid;
        else if (spec.cap !== "" && catalog[spec.cap] !== undefined) key = spec.cap;
        else if (fallbackKey !== "" && catalog[fallbackKey] !== undefined) key = fallbackKey;
    }
    const afx = !skipHeavy && (leader || !crowded) && spec.afx !== "" ? spec.afx : undefined;
    if (key === "" && afx === undefined) {
        soa.particleRecipe[entIdx] = undefined;
        return;
    }
    const recipe = { vfxKeys: key === "" ? [] : [key], afx };
    soa.particleRecipe[entIdx] = recipe;
    const hidden = (soa.particleSuspendMask[entIdx] ?? 0) !== 0 || isUnitNoDrawActive(entIdx);
    soa.particlesSuspended[entIdx] = hidden;
    if (!hidden) emitParticleRecipe(entIdx, unit, recipe);
}

function emitParticleRecipe(entIdx: number, unit: CDOTA_BaseNPC, recipe: UnitParticleRestoreRecipe): void {
    const propSlots = S.soa !== undefined && entIdx >= 0 ? S.soa.propSlots[entIdx] : undefined;
    for (let i = 0; i < recipe.vfxKeys.length; i++) {
        attachCosmeticAmbientVFX(entIdx, unit, recipe.vfxKeys[i], propSlots);
    }
    if (recipe.afx !== undefined && recipe.afx !== "") {
        applyAmbientUnitFX(entIdx, unit, recipe.afx);
    }
}

function recordNightStalkerSpec(
    entIdx: number,
    unit: CDOTA_BaseNPC,
    dayRig: string,
    cSpec: UnitCaptainLikeSpec,
    tint: readonly [number, number, number] | undefined,
    attachDarknessToggleMod: boolean,
): void {
    if (S.soa === undefined || entIdx < 0) {
        return;
    }
    const resolvedDayRig =
        dayRig !== "" ? dayRig : (unit.GetModelName() ?? "models/heroes/nightstalker/nightstalker.vmdl");
    let nightRig =
        cSpec.night_rig !== undefined && cSpec.night_rig !== ""
            ? cSpec.night_rig
            : "models/heroes/nightstalker/nightstalker_night.vmdl";
    const dayWearableMdls = cSpec.w;
    const nightW: string[] = [];
    if (cSpec.night_w !== undefined && cSpec.night_w.length > 0) {
        for (let i = 0; i < cSpec.night_w.length; i++) {
            nightW.push(cSpec.night_w[i]);
        }
    } else if (dayWearableMdls.length > 0) {
        let allMapped = true;
        for (let i = 0; i < dayWearableMdls.length; i++) {
            if (NS_FALLBACK_WEARABLE_MAP[dayWearableMdls[i]] === undefined) {
                allMapped = false;
                break;
            }
        }
        if (allMapped) {
            for (let i = 0; i < dayWearableMdls.length; i++) {
                nightW.push(NS_FALLBACK_WEARABLE_MAP[dayWearableMdls[i]]!);
            }
        } else {
            if (cSpec.night_rig === undefined || cSpec.night_rig === "") {
                nightRig = resolvedDayRig;
            }
            for (let i = 0; i < dayWearableMdls.length; i++) {
                nightW.push(dayWearableMdls[i]);
            }
        }
    }
    const attached = S.soa.attachedProps[entIdx];
    const nightSpec: UnitExtendedNightSpec = {
        dayRig: resolvedDayRig,
        dayProps: attached !== undefined ? [...attached] : [],
        nightRig,
        nightW,
        tint,
        wbg: cSpec.wbg,
        wmg: cSpec.wmg,
        mg: cSpec.mg,
    };
    S.soa.nightSpec[entIdx] = nightSpec;
    S.soa.suppressNative[entIdx] = true;
    SoA.setUnitFlag(entIdx, SoA.UnitFlag.SUPPRESS_NATIVE_WEARABLES);
    if (attachDarknessToggleMod && nightRig !== resolvedDayRig) {
        if (!unit.HasModifier("modifier_ot_cmd_ns_night")) {
            unit.AddNewModifier(unit, undefined, "modifier_ot_cmd_ns_night", {});
        }
    }
}

function isUnitInActiveModelTransform(unit: CDOTA_BaseNPC, entIdx: number): boolean {
    for (let i = 0; i < DRESSER_CFG.SHAPESHIFT_HIDE_MODS.length; i++) {
        if (unit.HasModifier(DRESSER_CFG.SHAPESHIFT_HIDE_MODS[i])) {
            return true;
        }
    }
    const nsSpec = S.soa !== undefined && entIdx >= 0 ? S.soa.nightSpec[entIdx] : undefined;
    if (
        (unit.HasModifier("modifier_night_stalker_darkness") ||
            unit.HasModifier("modifier_ot_oh_ns_eclipse_dome")) &&
        nsSpec !== undefined &&
        nsSpec.nightRig !== "" &&
        nsSpec.nightRig !== nsSpec.dayRig
    ) {
        return true;
    }
    return false;
}

function isShapeshiftHeroOrEntry(unit: CDOTA_BaseNPC, entIdx: number): boolean {
    const unitName = unit.GetUnitName();
    if (DRESSER_CFG.SHAPESHIFT_CAPABLE_HERO_NPCS[unitName] === true || VfxRules.isShapeshiftCapableUnitNpc(unitName)) {
        return true;
    }
    if (S.soa !== undefined && entIdx >= 0) {
        const uid = S.soa.customEntryUid[entIdx];
        const hnpc = uid !== undefined ? getServerRosterFull()?.UNIT_ENTRIES[uid]?.hnpc : undefined;
        if (
            hnpc !== undefined &&
            hnpc !== "" &&
            (DRESSER_CFG.SHAPESHIFT_CAPABLE_HERO_NPCS[hnpc] === true || VfxRules.isShapeshiftCapableUnitNpc(hnpc))
        ) {
            return true;
        }
    }
    return false;
}

export function ensureUnitTransformModifiers(unit: CDOTA_BaseNPC | undefined): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) {
        return;
    }
    const entIdx = SoA.uEntIdx(unit);
    if (isOmgProxyUnit(entIdx)) {
        if (unit.HasModifier("modifier_ot_transform_cosmetic_sync")) {
            unit.RemoveModifierByName("modifier_ot_transform_cosmetic_sync");
        }
        return;
    }
    let needsShapeshiftSync =
        (entIdx >= 0 && (S.soa.isCommanderSkin[entIdx] === true || S.soa.wearableStyle[entIdx] !== undefined)) ||
        SoA.hasUnitFlag(entIdx, SoA.UnitFlag.IS_COMMANDER | SoA.UnitFlag.SHAPESHIFT_CAPABLE) ||
        isShapeshiftHeroOrEntry(unit, entIdx);
    if (!needsShapeshiftSync) {
        for (let i = 0; i < DRESSER_CFG.TRANSFORM_WATCH_ABILITIES.length; i++) {
            const ab = unit.FindAbilityByName(DRESSER_CFG.TRANSFORM_WATCH_ABILITIES[i]);
            if (ab !== undefined && !ab.IsNull()) {
                needsShapeshiftSync = true;
                break;
            }
        }
    }
    if (needsShapeshiftSync) {
        if (entIdx >= 0) {
            SoA.setUnitFlag(entIdx, SoA.UnitFlag.SHAPESHIFT_CAPABLE);
            if (S.soa.suppressNative[entIdx] === true) {
                SoA.setUnitFlag(entIdx, SoA.UnitFlag.SUPPRESS_NATIVE_WEARABLES);
            }
        }
        if (!unit.HasModifier("modifier_ot_transform_cosmetic_sync")) {
            unit.AddNewModifier(unit, undefined, "modifier_ot_transform_cosmetic_sync", {});
        }
    } else if (unit.HasModifier("modifier_ot_transform_cosmetic_sync")) {
        unit.RemoveModifierByName("modifier_ot_transform_cosmetic_sync");
    }
    const nsSpec = entIdx >= 0 ? S.soa.nightSpec[entIdx] : undefined;
    if (nsSpec !== undefined && nsSpec.nightRig !== nsSpec.dayRig) {
        if (
            (unit.FindAbilityByName("night_stalker_darkness") !== undefined ||
                unit.FindAbilityByName("ot_night_stalker_darkness") !== undefined) &&
            !unit.HasModifier("modifier_ot_cmd_ns_night")
        ) {
            unit.AddNewModifier(unit, undefined, "modifier_ot_cmd_ns_night", {});
        }
    }
    const effRig =
        (entIdx >= 0 ? (S.soa.customRig[entIdx] ?? S.soa.baseModel[entIdx]) : undefined) ??
        (unit.GetModelName() ?? "");
    if (effRig === "models/items/razor/razor_arcana/razor_arcana.vmdl") {
        if (!unit.HasModifier("modifier_razor_arcana")) {
            pcall(FFI.addNativeMod, unit, "modifier_razor_arcana");
        }
        if (!unit.HasModifier("modifier_razor_arcana")) {
            pcall(FFI.addActivityMod, unit, "arcana_ranged");
        }
        const entryUid = entIdx >= 0 ? S.soa.customEntryUid[entIdx] : undefined;
        const entrySpec = entryUid !== undefined ? getServerRosterFull()?.UNIT_ENTRIES[entryUid] : undefined;
        const isStyle2 = entrySpec === undefined || entrySpec.mg === "2" || entrySpec.mg === "3";
        const arcanaProj = isStyle2
            ? "particles/econ/items/razor/razor_arcana/razor_arcana_v2_base_attack.vpcf"
            : "particles/econ/items/razor/razor_arcana/razor_arcana_base_attack.vpcf";
        pcall(FFI.setRangedProj, unit, arcanaProj);
    } else if (effRig === "models/items/queenofpain/queenofpain_arcana/queenofpain_arcana.vmdl") {
        if (!unit.HasModifier("modifier_queenofpain_arcana")) {
            pcall(FFI.addNativeMod, unit, "modifier_queenofpain_arcana");
        }
    } else if (effRig === "models/items/drow/drow_arcana/drow_arcana.vmdl") {
        if (!unit.HasModifier("modifier_drow_ranger_arcana")) {
            pcall(FFI.addNativeMod, unit, "modifier_drow_ranger_arcana");
        }
    } else if (
        effRig === "models/items/io/dark_carnival_io/dark_carnival_io.vmdl" ||
        unit.GetUnitName() === "npc_dota_hero_wisp"
    ) {
        if (unit.HasModifier("modifier_wisp_tentacles")) {
            unit.RemoveModifierByName("modifier_wisp_tentacles");
        }
    }
}

function collectOwnCosmeticPropMap(
    entIdx: number,
    extraOwnProps?: LuaSet<CBaseEntity>,
): Record<number, true | undefined> {
    const out = S.ownPropsScratch;
    clearBoolScratch(out);
    if (extraOwnProps !== undefined) {
        for (const p of extraOwnProps) {
            const pIdx = SoA.uEntIdx(p);
            if (pIdx >= 0) {
                out[pIdx] = true;
            }
        }
    }
    const soaProps = S.soa !== undefined && entIdx >= 0 ? S.soa.attachedProps[entIdx] : undefined;
    if (soaProps !== undefined) {
        for (let i = 0; i < soaProps.length; i++) {
            const pIdx = SoA.uEntIdx(soaProps[i]);
            if (pIdx >= 0) {
                out[pIdx] = true;
            }
        }
    }
    return out;
}

function neutralizeAndRemoveForeignChild(ch: CBaseEntity): void {
    const chIdx = SoA.uEntIdx(ch);
    if (chIdx >= 0) {
        SoA.setUnitFlag(chIdx, SoA.UnitFlag.FOREIGN_HIDDEN);
    }
    pcall(FFI.hideForeignModel, ch);
    if (chIdx >= 0) {
        if (S.nsPropHiddenMask !== undefined) {
            S.nsPropHiddenMask[chIdx] = 0;
        }
        SoA.resetUnitSlot(chIdx);
    }
    pcall(FFI.utilRemove, ch);
}

function shouldKeepChildPermanentlyHidden(ent: CBaseEntity): boolean {
    const eIdx = SoA.uEntIdx(ent);
    if (eIdx < 0) {
        return false;
    }
    if (
        SoA.hasUnitFlag(
            eIdx,
            SoA.UnitFlag.FOREIGN_HIDDEN | SoA.UnitFlag.HIDDEN_ERROR_WEARABLE | SoA.UnitFlag.TRANSFORM_HIDDEN,
        )
    ) {
        return true;
    }
    return S.nsPropHiddenMask !== undefined && ((S.nsPropHiddenMask[eIdx] ?? 0) & 3) !== 0;
}

function bindUnitWearableSlots(
    entIdx: number,
    hero: CDOTA_BaseNPC,
    spec: UnitCaptainLikeSpec,
    tint: readonly [number, number, number] | undefined,
    markCmdCustomProp: boolean,
    checkIoTi7: boolean,
): (CBaseEntity | undefined)[] | undefined {
    if (spec.w.length === 0) {
        return undefined;
    }
    const uid = S.soa!.customEntryUid[entIdx]!;
    const modifier = STYLE_MODIFIERS[uid];
    const style: WearableStyle | undefined = modifier === undefined
        ? undefined
        : { uid, modifier, active: isWearableStyleActive(hero, modifier), props: {}, particles: {} };
    S.soa!.wearableStyle[entIdx] = style;
    const propSlots: (CBaseEntity | undefined)[] = [];
    for (let w = 0; w < spec.w.length; w++) {
        const wm = spec.w[w];
        const model = wm === LS_RAGE_BACK && !style?.active ? LS_BACK : wm;
        const prop =
            wm !== ""
                ? spawnWearableEntity(hero, model, spec.wbg[model], spec.wmg[model], tint, markCmdCustomProp, checkIoTi7)
                : undefined;
        propSlots[w] = prop;
        if (prop !== undefined && !prop.IsNull()) {
            recordPropOnUnit(entIdx, prop);
            if (style !== undefined) style.props[wm] = prop as CBaseAnimatingActivity;
        }
    }
    if (style !== undefined) applyWearablePose(style, false);
    return propSlots;
}

export function purgeForeignWearables(unit: CDOTA_BaseNPC | undefined, ownProps?: LuaSet<CBaseEntity>): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || typeof unit.FirstMoveChild !== "function") {
        return;
    }
    const entIdx = SoA.uEntIdx(unit);
    const unitHidden = isUnitNoDrawActive(entIdx);
    const effOwnMap = collectOwnCosmeticPropMap(entIdx, ownProps);
    let ch = unit.FirstMoveChild();
    while (ch !== undefined) {
        const nxt = ch.NextMovePeer();
        if (!ch.IsNull()) {
            const chIdx = SoA.uEntIdx(ch);
            const isOwn = (chIdx >= 0 && effOwnMap[chIdx] === true) || SoA.hasUnitFlag(chIdx, SoA.UnitFlag.COSMETIC_PROP);
            if (!isOwn) {
                const cls = string.lower(ch.GetClassname() ?? "");
                if (string.find(cls, "wearable", 1, true)[0] !== undefined || cls === "prop_dynamic") {
                    neutralizeAndRemoveForeignChild(ch);
                }
            } else if (unitHidden || shouldKeepChildPermanentlyHidden(ch)) {
                pcall(FFI.addNoDrawEffect, ch);
            } else {
                pcall(FFI.removeNoDrawEffect, ch);
            }
        }
        ch = nxt;
    }
    clearBoolScratch(effOwnMap);
}

export function scheduleForeignWearableSweeps(unit: CDOTA_BaseNPC | undefined, ownProps?: LuaSet<CBaseEntity>): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) {
        return;
    }
    if (typeof unit.IsHero !== "function" || !unit.IsHero()) {
        return;
    }
    purgeForeignWearables(unit, ownProps);
    const entIdx = SoA.uEntIdx(unit);
    if (isOmgProxyUnit(entIdx)) {
        return;
    }
    const times = DRESSER_CFG.FOREIGN_SWEEP_TIMES;
    let step = 0;
    unit.SetContextThink(
        "OtPurgeForeignWearables",
        () => {
            if (unit.IsNull() || !isSuppressNativeWearables(unit, unit.entindex() as number)) {
                return undefined;
            }
            purgeForeignWearables(unit);
            const curT = times[step] ?? 2.5;
            step += 1;
            const nextT = times[step];
            return nextT !== undefined ? math.max(0.03, nextT - curT) : undefined;
        },
        times[0],
    );
}

function getTargetNativeAbilityLevel(ab: CDOTABaseAbility, rankTier?: string): number {
    const maxLv = math.max(1, ab.GetMaxLevel());
    if (rankTier === undefined || rankTier === "" || rankTier === "NORMAL") {
        return 1;
    }
    const isUlt = ab.GetAbilityType() === AbilityTypes.ULTIMATE;
    if (rankTier === "ELITE") {
        return math.min(2, maxLv);
    }
    return math.min(isUlt ? 3 : 4, maxLv);
}

function tryHandleIntrinsicOrUnitAbility(ab: CDOTABaseAbility): boolean {
    const nm = ab.GetAbilityName();
    if (string.sub(nm, 1, 15) === "ot_u_intrinsic_") {
        if (ab.GetLevel() < 1) {
            ab.SetLevel(1);
        }
        return true;
    }
    if (
        nm === "" ||
        DRESSER_CFG.SKIP_CREATURE_ABILITY_LEVELING[nm] === true ||
        string.sub(nm, 1, 14) === "special_bonus_"
    ) {
        return true;
    }
    if (string.sub(nm, 1, 5) === "ot_u_") {
        if (ab.GetLevel() < 1) {
            ab.SetLevel(1);
        }
        return true;
    }
    return false;
}

export function initUnitAbilitiesAndAnim(unit: CDOTA_BaseNPC, rankTier?: string, bossRank?: number): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) {
        return;
    }
    UnitEventHub.ensureInstalled();
    const unm = unit.GetUnitName();
    const roster = getServerRosterFull();
    const unitLoadouts = getServerUnitLoadouts();

    const loadout = unitLoadouts !== undefined ? unitLoadouts[unm] : undefined;
    if (loadout !== undefined) {
        for (let i = 0; i < loadout.length; i++) {
            const abId = loadout[i];
            let ab = unit.FindAbilityByName(abId);
            if (ab === undefined || ab.IsNull()) {
                const [okAb, addedAb] = pcall(FFI.addAbility, unit, abId);
                if (okAb) {
                    ab = addedAb;
                }
            }
            if (ab !== undefined && !ab.IsNull() && ab.GetLevel() < 1) {
                ab.SetLevel(1);
            }
        }
    }

    const cnt = math.min(24, unit.GetAbilityCount());
    for (let idx = 0; idx < cnt; idx++) {
        const ab = unit.GetAbilityByIndex(idx);
        if (ab === undefined || ab.IsNull() || tryHandleIntrinsicOrUnitAbility(ab)) {
            continue;
        }
        const maxLv = ab.GetMaxLevel();
        if (maxLv <= 0) {
            continue;
        }
        if (ab.IsHidden()) {
            if (ab.GetLevel() < 1) {
                ab.SetLevel(1);
            }
            continue;
        }
        const beh = getSafeBehaviorBits(ab);
        if (
            (beh & AbilityBehavior.NOT_LEARNABLE) === 0 ||
            (ab as CDOTABaseAbility & { IsInnateAbility?: () => boolean }).IsInnateAbility?.() === true ||
            (ab.GetLevel() === 0 && maxLv === 1)
        ) {
            const targetLv = bossRank === undefined ? getTargetNativeAbilityLevel(ab, rankTier)
                : math.min(maxLv, bossRank);
            if (ab.GetLevel() !== targetLv) {
                ab.SetLevel(targetLv);
            }
        }
    }

    const airIdx = SoA.uEntIdx(unit);
    const savedWgKey = S.soa !== undefined && airIdx >= 0 ? S.soa.wargameKey[airIdx] : undefined;
    const wgAirKey = savedWgKey !== undefined && savedWgKey !== "" ? savedWgKey : unm;
    if (unit.GetMaxMana() > 0) {
        unit.SetMana(unit.GetMaxMana());
    }

    if (roster !== undefined && roster.UNIT_CAST_ATK_SPECS[unm] !== undefined && !unit.HasModifier("mod_ot_u_cast_atk")) {
        unit.AddNewModifier(unit, undefined, "mod_ot_u_cast_atk", {});
    }
    const turretSpecs = getServerUnitRosterSpecsModule()?.UNIT_TURRET_SPECS;
    if (turretSpecs !== undefined && turretSpecs[unm] !== undefined && !unit.HasModifier("mod_ot_u_turret_anim")) {
        unit.AddNewModifier(unit, undefined, "mod_ot_u_turret_anim", {});
    }
    UnitEventHub.rebindUnitPassives(unit);
}

export function dressCommanderHero(
    hero: CDOTA_BaseNPC,
    skipHeavyVfx = false,
    sourceHero?: CDOTA_BaseNPC_Hero,
): void {
    if (!IsServer() || hero === undefined || hero.IsNull() || S.soa === undefined) {
        return;
    }
    const roster = getServerRosterFull();
    if (roster === undefined) {
        return;
    }
    const srcHero = sourceHero !== undefined && !sourceHero.IsNull() ? sourceHero : undefined;
    const srcIdx = srcHero !== undefined ? SoA.uEntIdx(srcHero) : -1;
    const lookupUnitName = srcHero !== undefined ? srcHero.GetUnitName() : hero.GetUnitName();
    const rtHost = getRuntimeHost();
    const hostCmd = rtHost?.getCommander();
    const hostSelUid = rtHost?.getSelectedCommanderUid() ?? "";
    const srcRecordedCmdUid =
        srcIdx >= 0 && S.soa.isCommanderSkin[srcIdx] === true ? S.soa.customEntryUid[srcIdx] : undefined;
    const explicitCmdUid =
        srcRecordedCmdUid !== undefined && srcRecordedCmdUid !== ""
            ? srcRecordedCmdUid
            : hostSelUid !== "" &&
                (srcHero === hostCmd ||
                    hero === hostCmd ||
                    hostCmd === undefined ||
                    (!hostCmd.IsNull() &&
                        lookupUnitName === hostCmd.GetUnitName() &&
                        (hero.IsIllusion() || hero.IsTempestDouble?.() === true || isOmgProxyUnit(SoA.uEntIdx(hero)))))
              ? hostSelUid
              : undefined;
    const cmdUid =
        explicitCmdUid !== undefined && roster.UNIT_ENTRIES[explicitCmdUid] !== undefined
            ? explicitCmdUid
            : resolveCmdUidByHero(roster, lookupUnitName);
    if (cmdUid === undefined || cmdUid === "") {
        return;
    }
    const spec = roster.UNIT_ENTRIES[cmdUid];
    if (spec === undefined) {
        return;
    }

    cleanupUnitAttachments(hero, false);

    const entIdx = SoA.uEntIdx(hero);
    if (entIdx < 0) {
        return;
    }
    const isProxy = isOmgProxyUnit(entIdx);
    if (isProxy) {
        SoA.setUnitFlag(entIdx, SoA.UnitFlag.OMG_PROXY | SoA.UnitFlag.COSMETIC_PROP);
    }
    const effSkipHeavyVfx = skipHeavyVfx || isProxy;
    const soa = S.soa;
    const srcSavedBase =
        srcIdx >= 0
            ? soa.customRig[srcIdx] !== undefined && soa.customRig[srcIdx] !== ""
                ? soa.customRig[srcIdx]
                : soa.baseModel[srcIdx]
            : undefined;
    const srcLiveMdl = srcHero !== undefined ? (srcHero.GetModelName() ?? "") : "";
    const curHeroMdl =
        srcSavedBase !== undefined && srcSavedBase !== "" && !isPlaceholderHeroModelName(srcSavedBase)
            ? srcSavedBase
            : srcLiveMdl !== "" && !isPlaceholderHeroModelName(srcLiveMdl)
              ? srcLiveMdl
              : (hero.GetModelName() ?? "");
    const specRig = spec.rig !== "" && !isPlaceholderHeroModelName(spec.rig) ? spec.rig : "";
    const baseMdl = specRig !== "" ? specRig : !isPlaceholderHeroModelName(curHeroMdl) ? curHeroMdl : "";
    const targetRig = specRig !== "" ? specRig : !hero.IsHero() && baseMdl !== "" ? baseMdl : "";
    const outScale = spec.scale !== undefined && spec.scale > 0 ? spec.scale : 1.0;

    soa.dressedOnce[entIdx] = true;
    soa.suppressNative[entIdx] = true;
    soa.customRig[entIdx] = targetRig;
    soa.baseModel[entIdx] = baseMdl;
    soa.customEntryUid[entIdx] = cmdUid;
    soa.isCommanderSkin[entIdx] = true;
    soa.rosterTint[entIdx] = undefined;
    soa.dressedBaseScale[entIdx] = outScale;
    soa.currentTargetScale[entIdx] = outScale;

    SoA.setUnitFlag(entIdx, SoA.UnitFlag.SUPPRESS_NATIVE_WEARABLES | (targetRig !== "" ? SoA.UnitFlag.CUSTOM_RIG : 0));

    if (targetRig !== "") {
        applyRigModelWithEngineSync(hero, targetRig);
    }

    purgeForeignWearables(hero);

    applyVisualOverridesToEntity(hero, targetRig !== "" ? targetRig : hero.GetModelName(), spec.rbg, spec.mg, undefined);
    hero.SetModelScale(outScale);
    const cmdWgKey =
        spec.cap !== "" ? spec.cap : (spec.npcs[0] ?? (spec.hnpc !== "" ? spec.hnpc : lookupUnitName));
    soa.wargameKey[entIdx] = cmdWgKey;
    const cmdHull = resolveSetHull(cmdWgKey, spec.hull, 24.0);
    const cmdPadHull = resolvePadHull(cmdWgKey, cmdHull);
    applyExactPaddedHull(hero, cmdPadHull, cmdHull);

    const checkIoTi7 = (spec.flags & DresserConst.FLAG_IO_TI7_IDLE_SEQ) !== 0;
    soa.propSlots[entIdx] = bindUnitWearableSlots(entIdx, hero, spec, undefined, true, checkIoTi7);

    applyPrebakedActivityModifiers(hero, spec.am, spec.flags);
    if (spec.flags !== 0) {
        if ((spec.flags & DresserConst.FLAG_TINY_RIG) !== 0) {
            applyTinyTreeStanceFromFlags(entIdx, hero, spec.flags, undefined, true);
        }
        if ((spec.flags & DresserConst.FLAG_NS_NIGHT_SWAP) !== 0) {
            recordNightStalkerSpec(entIdx, hero, targetRig, spec, undefined, !isProxy);
        }
    }
    if (isProxy) {
        applyOmgPhantomWearableRender(hero, entIdx);
    }
    syncHeroIdleActivityAfterDress(hero);
    ensureUnitTransformModifiers(hero);

    configureAmbientEffects(entIdx, hero, roster, cmdUid, spec, effSkipHeavyVfx);
    scheduleForeignWearableSweeps(hero);
    SoA.setUnitFlag(entIdx, SoA.UnitFlag.CMD_COSMETICS_APPLIED);

    if (isUnitNoDrawActive(entIdx)) {
        syncUnitVisibility(hero, true);
    }
    S.itemAmbientBridge?.onRedressed(entIdx, hero);
}

export function resolveHeroFallbackRig(heroNpc: string): string {
    if (!IsServer() || heroNpc === "") {
        return "";
    }
    const roster = getServerRosterFull();
    if (roster === undefined) {
        return "";
    }
    const cmdUid = resolveCmdUidByHero(roster, heroNpc);
    const spec = cmdUid !== undefined ? roster.UNIT_ENTRIES[cmdUid] : undefined;
    if (spec !== undefined && spec.rig !== "" && !isPlaceholderHeroModelName(spec.rig)) {
        return spec.rig;
    }
    return "";
}

interface DressedUnitSpecView {
    readonly spec?: UnitRosterEntryRuntime;
    readonly rig: string;
    readonly mg: string;
    readonly rbg?: Readonly<Record<string, number>>;
    readonly wbg?: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly wmg?: Readonly<Record<string, string>>;
    readonly wearables: readonly string[];
    readonly am: readonly string[];
    readonly flags: number;
    readonly tint?: readonly [number, number, number];
}

function resolveDressedUnitSpecView(
    unit: CDOTA_BaseNPC,
    entIdx: number,
    roster: UnitRosterDataFull,
): DressedUnitSpecView {
    const soa = S.soa;
    const savedRig = soa !== undefined && entIdx >= 0 ? soa.customRig[entIdx] : undefined;
    const savedTint = soa !== undefined && entIdx >= 0 ? soa.rosterTint[entIdx] : undefined;
    const unitName = unit.GetUnitName();
    const entryUid =
        (soa !== undefined && entIdx >= 0 ? soa.customEntryUid[entIdx] : undefined) ??
        resolveCmdUidByHero(roster, unitName) ??
        resolveRosterUid(roster, unitName);
    const spec = entryUid !== undefined ? roster.UNIT_ENTRIES[entryUid] : undefined;
    if (spec === undefined) {
        return {
            rig: savedRig ?? "",
            mg: "",
            wearables: [],
            am: [],
            flags: 0,
            tint: savedTint,
        };
    }
    return {
        spec,
        rig: savedRig ?? spec.rig,
        mg: spec.mg,
        rbg: spec.rbg,
        wbg: spec.wbg,
        wmg: spec.wmg,
        wearables: spec.w,
        am: spec.am,
        flags: spec.flags,
        tint: savedTint,
    };
}

export function reassertTinyCustomRig(hero: CDOTA_BaseNPC): void {
    if (!IsServer() || hero === undefined || hero.IsNull() || S.soa === undefined) {
        return;
    }
    const roster = getServerRosterFull();
    if (roster === undefined) {
        return;
    }
    const entIdx = SoA.uEntIdx(hero);
    if (hasPendingSpawnNoDraw(entIdx)) {
        purgeForeignWearables(hero);
        return;
    }
    const soa = S.soa;
    const view = resolveDressedUnitSpecView(hero, entIdx, roster);
    const rawTargetRig = view.rig !== "" ? view.rig : ((entIdx >= 0 ? soa.baseModel[entIdx] : undefined) ?? "");
    const targetRig = hero.IsHero() && isPlaceholderHeroModelName(rawTargetRig) ? "" : rawTargetRig;
    const isTinyRig = (view.flags & DresserConst.FLAG_TINY_RIG) !== 0;
    const hasTinyGrow = isTinyRig || hero.FindAbilityByName("tiny_grow") !== undefined;
    if (!isTinyRig && !hasTinyGrow) {
        return;
    }
    if (targetRig === "") {
        return;
    }

    const isPrestige = (view.flags & DresserConst.FLAG_TINY_PRESTIGE) !== 0 ? 1 : 0;
    const hasPalm = (view.flags & DresserConst.FLAG_TINY_PALM) !== 0 ? 1 : 0;

    const applyPass = (): void => {
        if (hero.IsNull()) {
            return;
        }
        const curIdx = SoA.uEntIdx(hero);
        if (hasPendingSpawnNoDraw(curIdx)) {
            purgeForeignWearables(hero);
            return;
        }
        if (!isUnitInActiveModelTransform(hero, curIdx)) {
            const rigChanged = applyRigModelWithEngineSync(hero, targetRig);
            applyVisualOverridesToEntity(hero, targetRig, view.rbg, view.mg, view.tint);
            if (view.am.length > 0 || view.flags !== 0) {
                applyPrebakedActivityModifiers(hero, view.am, view.flags);
            }
            if (rigChanged && hero.IsHero()) {
                syncHeroIdleActivityAfterDress(hero);
            }
        }
        reassertUnitCollisionHull(hero);
        purgeForeignWearables(hero);

        if (isTinyRig) {
            const isCmdLike = (curIdx >= 0 && soa.isCommanderSkin[curIdx] === true) || hero.IsHero();
            const modName = isCmdLike ? "modifier_ot_cmd_tiny_tree" : "mod_ot_u_tiny_tree_grab";
            if (!hero.HasModifier(modName)) {
                hero.AddNewModifier(hero, undefined, modName, {
                    prestige: isPrestige,
                    palm: hasPalm,
                });
            }
        }
    };

    applyPass();
    if (isOmgProxyUnit(entIdx)) {
        applyOmgPhantomWearableRender(hero, entIdx);
        return;
    }
    hero.SetContextThink(
        "OtReassertTinyRig_NextFrame",
        () => {
            applyPass();
            return undefined;
        },
        0.03,
    );
    hero.SetContextThink(
        "OtReassertTinyRig_Settled",
        () => {
            applyPass();
            return undefined;
        },
        0.12,
    );
}

export function reassertDressedHeroVisuals(unit: CDOTA_BaseNPC | undefined, scaleOverride?: number): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) {
        return;
    }
    const entIdx = SoA.uEntIdx(unit);
    if (hasPendingSpawnNoDraw(entIdx)) {
        if (scaleOverride !== undefined && scaleOverride > 0 && entIdx >= 0 && isSuppressNativeWearables(unit, entIdx)) {
            S.soa.currentTargetScale[entIdx] = scaleOverride;
        }
        purgeForeignWearables(unit);
        return;
    }
    if (!isSuppressNativeWearables(unit, entIdx)) {
        return;
    }
    const roster = getServerRosterFull();
    if (roster === undefined) {
        purgeForeignWearables(unit);
        return;
    }

    const soa = S.soa;
    const view = resolveDressedUnitSpecView(unit, entIdx, roster);
    const rawTargetRig = view.rig !== "" ? view.rig : ((entIdx >= 0 ? soa.baseModel[entIdx] : undefined) ?? "");
    const targetRig = unit.IsHero() && isPlaceholderHeroModelName(rawTargetRig) ? "" : rawTargetRig;
    if (!isUnitInActiveModelTransform(unit, entIdx)) {
        const rigChanged = targetRig !== "" ? applyRigModelWithEngineSync(unit, targetRig) : false;
        const effMdl = targetRig !== "" ? targetRig : unit.GetModelName();
        applyVisualOverridesToEntity(unit, effMdl, view.rbg, view.mg, view.tint);
        if (view.am.length > 0 || view.flags !== 0) {
            applyPrebakedActivityModifiers(unit, view.am, view.flags);
        }
        if (rigChanged && unit.IsHero()) {
            syncHeroIdleActivityAfterDress(unit);
        }
        const propSlots = entIdx >= 0 ? soa.propSlots[entIdx] : undefined;
        const style = entIdx >= 0 ? soa.wearableStyle[entIdx] : undefined;
        if (propSlots !== undefined) {
            for (let w = 0; w < view.wearables.length; w++) {
                const p = propSlots[w];
                const wm = view.wearables[w];
                if (p !== undefined && !p.IsNull() && wm !== "") {
                    const model = wm === LS_RAGE_BACK && !style?.active ? LS_BACK : wm;
                    let mg = view.wmg?.[model];
                    if (style !== undefined && style.uid === "CM104") {
                        if (model === TROLL_AXES) mg = style.active ? "1" : "0";
                        else if (model === TROLL_SHOULDERS) mg = style.active ? "1" : "default";
                    }
                    applyVisualOverridesToEntity(p, model, view.wbg?.[model], mg, view.tint);
                }
            }
        }
        if (isOmgProxyUnit(entIdx)) {
            applyOmgPhantomWearableRender(unit, entIdx);
        } else if (view.tint !== undefined && entIdx >= 0) {
            const attachedProps = soa.attachedProps[entIdx];
            if (attachedProps !== undefined) {
                const slotLen = propSlots !== undefined ? view.wearables.length : 0;
                for (let i = 0; i < attachedProps.length; i++) {
                    const p = attachedProps[i];
                    if (p === undefined || p.IsNull()) continue;
                    let alreadyTinted = false;
                    if (propSlots !== undefined) {
                        for (let sIdx = 0; sIdx < slotLen; sIdx++) {
                            if (propSlots[sIdx] === p && view.wearables[sIdx] !== "") {
                                alreadyTinted = true;
                                break;
                            }
                        }
                    }
                    if (!alreadyTinted) {
                        pcall(FFI.setRenderColor, p as CBaseAnimatingActivity, view.tint[0], view.tint[1], view.tint[2]);
                    }
                }
            }
        }
    }

    if (scaleOverride !== undefined && scaleOverride > 0) {
        if (entIdx >= 0) {
            soa.currentTargetScale[entIdx] = scaleOverride;
        }
        unit.SetModelScale(scaleOverride);
    } else if (entIdx >= 0) {
        const wantScale = soa.currentTargetScale[entIdx] ?? soa.dressedBaseScale[entIdx];
        if (wantScale !== undefined && wantScale > 0 && math.abs(unit.GetModelScale() - wantScale) > 0.005) {
            unit.SetModelScale(wantScale);
        }
    }

    reassertUnitCollisionHull(unit);
    ensureUnitTransformModifiers(unit);

    if ((view.flags & DresserConst.FLAG_TINY_RIG) !== 0 || unit.FindAbilityByName("tiny_grow") !== undefined) {
        reassertTinyCustomRig(unit);
    }

    scheduleForeignWearableSweeps(unit);
    if (isUnitNoDrawActive(entIdx)) {
        syncUnitVisibility(unit, true);
    }
    if (entIdx >= 0) {
        S.itemAmbientBridge?.onRedressed(entIdx, unit);
    }
}

export function dressRosterHero(hero: CDOTA_BaseNPC_Hero, entryId: string, skipHeavyVfx = false): number {
    if (!IsServer() || hero === undefined || hero.IsNull() || S.soa === undefined) {
        return 1.0;
    }
    const roster = getServerRosterFull();
    if (roster === undefined) {
        return 1.0;
    }
    const resolvedUid = resolveRosterUid(roster, entryId, hero.GetUnitName());
    const spec = resolvedUid !== undefined ? roster.UNIT_ENTRIES[resolvedUid] : undefined;
    if (spec === undefined || resolvedUid === undefined) {
        const curScale = hero.GetModelScale();
        return curScale > 0 ? curScale : 1.0;
    }

    cleanupUnitAttachments(hero, false);

    const entIdx = SoA.uEntIdx(hero);
    if (entIdx < 0) {
        const curScale = hero.GetModelScale();
        return curScale > 0 ? curScale : 1.0;
    }
    const soa = S.soa;
    const wgKey = spec.cap !== "" ? spec.cap : (spec.npcs[0] ?? hero.GetUnitName());
    const outScale = spec.scale !== undefined && spec.scale > 0 ? spec.scale : 0.92;
    const curHeroMdl = hero.GetModelName() ?? "";
    const targetRig =
        spec.rig !== "" && !isPlaceholderHeroModelName(spec.rig)
            ? spec.rig
            : resolveHeroFallbackRig(hero.GetUnitName());
    const baseMdl = targetRig !== "" ? targetRig : (!isPlaceholderHeroModelName(curHeroMdl) ? curHeroMdl : "");

    soa.dressedOnce[entIdx] = true;
    soa.suppressNative[entIdx] = true;
    soa.customRig[entIdx] = targetRig;
    soa.baseModel[entIdx] = baseMdl;
    soa.customEntryUid[entIdx] = resolvedUid;
    soa.wargameKey[entIdx] = wgKey;
    soa.isCommanderSkin[entIdx] = false;
    soa.rosterTint[entIdx] = undefined;
    soa.dressedBaseScale[entIdx] = outScale;
    soa.currentTargetScale[entIdx] = outScale;

    SoA.setUnitFlag(entIdx, SoA.UnitFlag.SUPPRESS_NATIVE_WEARABLES | (targetRig !== "" ? SoA.UnitFlag.CUSTOM_RIG : 0));

    if (targetRig !== "") {
        applyRigModelWithEngineSync(hero, targetRig);
    }

    purgeForeignWearables(hero);

    applyVisualOverridesToEntity(
        hero,
        targetRig !== "" ? targetRig : hero.GetModelName(),
        spec.rbg,
        spec.mg,
        undefined,
    );

    hero.SetModelScale(outScale);
    const capHull = resolveSetHull(wgKey, spec.hull, 24.0);
    const capPadHull = resolvePadHull(wgKey, capHull);
    applyExactPaddedHull(hero, capPadHull, capHull);

    const checkIoTi7 = (spec.flags & DresserConst.FLAG_IO_TI7_IDLE_SEQ) !== 0;
    soa.propSlots[entIdx] = bindUnitWearableSlots(entIdx, hero, spec, undefined, true, checkIoTi7);

    applyPrebakedActivityModifiers(hero, spec.am, spec.flags);
    if (spec.flags !== 0) {
        if ((spec.flags & DresserConst.FLAG_TINY_RIG) !== 0) {
            applyTinyTreeStanceFromFlags(entIdx, hero, spec.flags, undefined, true);
        }
        if ((spec.flags & DresserConst.FLAG_NS_NIGHT_SWAP) !== 0) {
            recordNightStalkerSpec(entIdx, hero, targetRig, spec, undefined, true);
        }
    }
    syncHeroIdleActivityAfterDress(hero);
    ensureUnitTransformModifiers(hero);

    configureAmbientEffects(entIdx, hero, roster, resolvedUid, spec, skipHeavyVfx, false, wgKey);
    scheduleForeignWearableSweeps(hero);

    if (isUnitNoDrawActive(entIdx)) {
        syncUnitVisibility(hero, true);
    }
    S.itemAmbientBridge?.onRedressed(entIdx, hero);

    return outScale;
}

function resolveRankTierForCreature(spec: UnitRosterEntryRuntime): string | undefined {
    if (spec.rk !== undefined && spec.rk !== "") {
        return spec.rk;
    }
    if (spec.cat === "BOSS") {
        return "BOSS";
    }
    return undefined;
}

export function dressSpawnedCreature(
    unit: CDOTA_BaseNPC,
    entryId: string,
    _squadIdx?: number,
    skipHeavyVfx = false,
    skipWearableProps = false,
    bossRank?: number,
): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) {
        return;
    }
    const roster = getServerRosterFull();
    if (roster === undefined) {
        return;
    }

    cleanupUnitAttachments(unit, false);

    const unitName = unit.GetUnitName();
    const rootUid = resolveRosterUid(roster, entryId, unitName);
    const rootSpec = rootUid !== undefined ? roster.UNIT_ENTRIES[rootUid] : undefined;

    if (rootSpec === undefined || rootUid === undefined) {
        const fbIdx = SoA.uEntIdx(unit);
        if (fbIdx >= 0) {
            S.soa.dressedOnce[fbIdx] = true;
        }
        const fallbackHull = resolveSetHull(unitName, undefined, 24.0);
        const fallbackPadHull = resolvePadHull(unitName, fallbackHull);
        applyExactPaddedHull(unit, fallbackPadHull, fallbackHull);
        initUnitAbilitiesAndAnim(unit);
        return;
    }

    const entIdx = SoA.uEntIdx(unit);
    if (entIdx < 0) {
        return;
    }
    const soa = S.soa;
    const isCreep = rootSpec.cat === "CREEP" || rootSpec.cat === "BASE_CREEP";
    const wgKey = rootSpec.cap !== "" ? rootSpec.cap : unitName;
    const outScale = rootSpec.scale !== undefined && rootSpec.scale > 0 ? rootSpec.scale : (isCreep ? 1.0 : 0.92);
    const effRig =
        rootSpec.rig !== "" && !isPlaceholderHeroModelName(rootSpec.rig)
            ? rootSpec.rig
            : rootSpec.cap !== ""
              ? resolveHeroFallbackRig(rootSpec.cap)
              : "";
    const baseMdl = effRig !== "" ? effRig : (unit.GetModelName() ?? "");

    soa.dressedOnce[entIdx] = true;
    soa.suppressNative[entIdx] = true;
    soa.customRig[entIdx] = effRig;
    soa.baseModel[entIdx] = baseMdl;
    soa.customEntryUid[entIdx] = rootUid;
    soa.wargameKey[entIdx] = wgKey;
    soa.isCommanderSkin[entIdx] = false;
    soa.rosterTint[entIdx] = undefined;
    soa.dressedBaseScale[entIdx] = outScale;
    soa.currentTargetScale[entIdx] = outScale;

    SoA.setUnitFlag(entIdx, SoA.UnitFlag.SUPPRESS_NATIVE_WEARABLES | (effRig !== "" ? SoA.UnitFlag.CUSTOM_RIG : 0));

    unit.SetModelScale(outScale);

    if (effRig !== "") {
        pcall(FFI.setOrigAndModel, unit, effRig);
    }

    purgeForeignWearables(unit);

    applyVisualOverridesToEntity(
        unit,
        effRig !== "" ? effRig : unit.GetModelName(),
        effRig !== "" ? rootSpec.rbg : undefined,
        rootSpec.mg,
        undefined,
    );

    const chull = resolveSetHull(wgKey, rootSpec.hull, 24.0);
    const cPadHull = resolvePadHull(wgKey, chull);
    applyExactPaddedHull(unit, cPadHull, chull);

    const crowded = UnitEventHub.getSampledLiveCombatUnits() > 160;
    const checkIoTi7 = (rootSpec.flags & DresserConst.FLAG_IO_TI7_IDLE_SEQ) !== 0;
    const omitWearables =
        (skipWearableProps || crowded) && !checkIoTi7 && rootSpec.cat !== "BOSS" && rootSpec.cat !== "CMD";
    soa.propSlots[entIdx] = omitWearables
        ? undefined
        : bindUnitWearableSlots(entIdx, unit, rootSpec, undefined, false, checkIoTi7);

    const resolvedRank = resolveRankTierForCreature(rootSpec);
    initUnitAbilitiesAndAnim(unit, resolvedRank, bossRank);

    applyPrebakedActivityModifiers(unit, rootSpec.am, rootSpec.flags);
    if (rootSpec.flags !== 0) {
        if ((rootSpec.flags & DresserConst.FLAG_TINY_RIG) !== 0) {
            applyTinyTreeStanceFromFlags(entIdx, unit, rootSpec.flags, undefined, false);
        }
        if ((rootSpec.flags & DresserConst.FLAG_NS_NIGHT_SWAP) !== 0) {
            recordNightStalkerSpec(
                entIdx,
                unit,
                rootSpec.rig,
                rootSpec,
                undefined,
                unit.FindAbilityByName("night_stalker_darkness") !== undefined ||
                    unit.FindAbilityByName("ot_night_stalker_darkness") !== undefined,
            );
        }
    }
    ensureUnitTransformModifiers(unit);

    configureAmbientEffects(entIdx, unit, roster, rootUid, rootSpec, skipHeavyVfx, crowded || omitWearables);
    scheduleForeignWearableSweeps(unit);
    if (isUnitNoDrawActive(entIdx)) {
        syncUnitVisibility(unit, true);
    }
    if (entIdx >= 0) {
        S.itemAmbientBridge?.onRedressed(entIdx, unit);
    }
}

export function dressSpawnedIllusionOrClone(
    npc: CDOTA_BaseNPC | undefined,
    sourceUnit?: CDOTA_BaseNPC,
    commanderHero?: CDOTA_BaseNPC_Hero,
): void {
    if (!IsServer() || npc === undefined || npc.IsNull() || S.soa === undefined) {
        return;
    }
    const npcIdx = SoA.uEntIdx(npc);
    if (npcIdx < 0) {
        return;
    }
    const isProxy = isOmgProxyUnit(npcIdx);
    if (isProxy) {
        SoA.setUnitFlag(npcIdx, SoA.UnitFlag.OMG_PROXY | SoA.UnitFlag.COSMETIC_PROP);
    }
    const roster = getServerRosterFull();
    const isIllusion = npc.IsIllusion();
    const isTempest = npc.IsTempestDouble?.() === true;
    const isFurStatue =
        npc.HasModifier("modifier_monkey_king_fur_army_soldier") ||
        npc.HasModifier("modifier_monkey_king_fur_army_soldier_hidden") ||
        npc.HasModifier("modifier_monkey_king_fur_army_soldier_inactive") ||
        npc.HasModifier("modifier_monkey_king_fur_army_soldier_in_position");
    const skipHeavyVfx = isIllusion || isFurStatue || isProxy;

    const soa = S.soa;
    soa.dressedOnce[npcIdx] = true;
    soa.suppressNative[npcIdx] = true;
    SoA.setUnitFlag(npcIdx, SoA.UnitFlag.SUPPRESS_NATIVE_WEARABLES);
    purgeForeignWearables(npc);

    const src = sourceUnit !== undefined && !sourceUnit.IsNull() ? sourceUnit : undefined;
    const srcIdx = SoA.uEntIdx(src);
    const isCmdSource =
        (commanderHero !== undefined && !commanderHero.IsNull() && src === commanderHero) ||
        (srcIdx >= 0 && (soa.isCommanderSkin[srcIdx] === true || SoA.hasUnitFlag(srcIdx, SoA.UnitFlag.IS_COMMANDER)));
    const srcEntryUid = srcIdx >= 0 ? soa.customEntryUid[srcIdx] : undefined;

    const cmdSourceHero =
        src !== undefined && src.IsHero()
            ? (src as CDOTA_BaseNPC_Hero)
            : commanderHero !== undefined && !commanderHero.IsNull()
              ? commanderHero
              : undefined;

    let dressed = false;
    if (isCmdSource && (npc.IsHero() || isProxy)) {
        dressCommanderHero(npc, skipHeavyVfx, cmdSourceHero);
        dressed = true;
    } else if (srcEntryUid !== undefined && srcEntryUid !== "") {
        if (npc.IsHero()) {
            dressRosterHero(npc as CDOTA_BaseNPC_Hero, srcEntryUid, skipHeavyVfx);
        } else {
            dressSpawnedCreature(npc, srcEntryUid, -1, skipHeavyVfx);
            const srcTint = srcIdx >= 0 ? soa.rosterTint[srcIdx] : undefined;
            if (srcTint !== undefined && soa.rosterTint[npcIdx] === undefined) {
                soa.rosterTint[npcIdx] = srcTint;
                pcall(FFI.setRenderColor, npc, srcTint[0], srcTint[1], srcTint[2]);
                const clonedProps = soa.attachedProps[npcIdx];
                if (clonedProps !== undefined) {
                    for (let i = 0; i < clonedProps.length; i++) {
                        const cp = clonedProps[i];
                        if (cp !== undefined && !cp.IsNull()) {
                            pcall(FFI.setRenderColor, cp as CBaseAnimatingActivity, srcTint[0], srcTint[1], srcTint[2]);
                        }
                    }
                }
            }
        }
        dressed = true;
    } else if (roster !== undefined) {
        const unitName = npc.GetUnitName();
        const cmdUid = resolveCmdUidByHero(roster, unitName);
        if (npc.IsHero() && npc.GetPlayerOwnerID() >= 0 && cmdUid !== undefined) {
            dressCommanderHero(npc as CDOTA_BaseNPC_Hero, skipHeavyVfx);
            dressed = true;
        } else {
            const hitUid = resolveRosterUid(roster, unitName, unitName);
            if (hitUid !== undefined) {
                if (npc.IsHero()) {
                    dressRosterHero(npc as CDOTA_BaseNPC_Hero, hitUid, skipHeavyVfx);
                } else {
                    dressSpawnedCreature(npc, hitUid, -1, skipHeavyVfx);
                }
                dressed = true;
            } else if (npc.IsHero() && cmdUid !== undefined) {
                dressCommanderHero(npc as CDOTA_BaseNPC_Hero, skipHeavyVfx);
                dressed = true;
            }
        }
    }

    const srcTargetScale = srcIdx >= 0 ? soa.currentTargetScale[srcIdx] : undefined;
    if (dressed && srcTargetScale !== undefined && srcTargetScale > 0) {
        soa.currentTargetScale[npcIdx] = srcTargetScale;
        npc.SetModelScale(srcTargetScale);
    }

    if (npc.IsHero() || isProxy) {
        const curNpcMdl = npc.GetModelName() ?? "";
        if (!dressed || curNpcMdl === "" || isPlaceholderHeroModelName(curNpcMdl)) {
            let directRig = "";
            if (src !== undefined && (src.GetUnitName() === npc.GetUnitName() || isProxy)) {
                const candSrcRig =
                    (srcIdx >= 0 ? (soa.customRig[srcIdx] ?? soa.baseModel[srcIdx]) : undefined) ??
                    (src.GetModelName() ?? "");
                if (candSrcRig !== "" && !isPlaceholderHeroModelName(candSrcRig)) {
                    directRig = candSrcRig;
                }
            }
            if (directRig === "") {
                directRig = resolveHeroFallbackRig(src !== undefined ? src.GetUnitName() : npc.GetUnitName());
            }
            if (directRig !== "") {
                soa.customRig[npcIdx] = directRig;
                soa.baseModel[npcIdx] = directRig;
                SoA.setUnitFlag(npcIdx, SoA.UnitFlag.CUSTOM_RIG);
                applyRigModelWithEngineSync(npc, directRig);
                purgeForeignWearables(npc);
                syncHeroIdleActivityAfterDress(npc);
            }
        }
    }

    if (isProxy || isOmgProxyUnit(npcIdx)) {
        applyOmgPhantomWearableRender(npc, npcIdx);
        ensureUnitTransformModifiers(npc);
    }

    scheduleForeignWearableSweeps(npc);

    if ((isIllusion || isTempest) && !npc.HasModifier("modifier_ot_illusion_prop_cleanup")) {
        npc.AddNewModifier(npc, undefined, "modifier_ot_illusion_prop_cleanup", {});
    }
}

const PFX_SUSPEND_NODRAW = 1;
const PFX_SUSPEND_OFFSCREEN = 2;
const PFX_SUSPEND_TRANSFORM = 4;

function applyParticleSuspendBit(
    entIdx: number,
    unit: CBaseEntity | undefined,
    bit: number,
    active: boolean,
    immediateDestroy: boolean,
): void {
    const soa = S.soa;
    if (soa === undefined || entIdx < 0) return;
    const prevMask = soa.particleSuspendMask[entIdx] ?? 0;
    const nextMask = active ? prevMask | bit : prevMask & ~bit;
    soa.particleSuspendMask[entIdx] = nextMask !== 0 ? nextMask : undefined;

    const wantSuspended = nextMask !== 0 || isUnitNoDrawActive(entIdx);
    if (wantSuspended) {
        const particles = soa.attachedParticles[entIdx];
        if (particles !== undefined && particles.length > 0) {
            for (let i = 0; i < particles.length; i++) {
                ParticleManager.DestroyParticle(particles[i], immediateDestroy);
                ParticleManager.ReleaseParticleIndex(particles[i]);
            }
            soa.attachedParticles[entIdx] = [];
            const style = soa.wearableStyle[entIdx];
            if (style !== undefined) style.particles = {};
        }
        if (soa.particleRecipe[entIdx] !== undefined || (particles !== undefined && particles.length > 0)) {
            soa.particlesSuspended[entIdx] = true;
        }
    } else if (soa.particlesSuspended[entIdx] === true) {
        soa.particlesSuspended[entIdx] = false;
        const recipe = soa.particleRecipe[entIdx];
        if (
            recipe !== undefined &&
            unit !== undefined &&
            !unit.IsNull() &&
            typeof (unit as CDOTA_BaseNPC).GetAbsOrigin === "function"
        ) {
            emitParticleRecipe(entIdx, unit as CDOTA_BaseNPC, recipe);
        }
    }
    S.itemAmbientBridge?.onSuspendChanged(entIdx, unit, wantSuspended, immediateDestroy);
}

export function setUnitOffscreenVfxSuspended(unit: CBaseEntity | undefined, suspended: boolean): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) return;
    const entIdx = SoA.uEntIdx(unit);
    if (entIdx < 0) return;
    applyParticleSuspendBit(entIdx, unit, PFX_SUSPEND_OFFSCREEN, suspended, false);
}

export function setUnitTransformVfxSuspended(unit: CBaseEntity | undefined, suspended: boolean): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) return;
    const entIdx = SoA.uEntIdx(unit);
    if (entIdx < 0) return;
    applyParticleSuspendBit(entIdx, unit, PFX_SUSPEND_TRANSFORM, suspended, false);
}

export function syncUnitVisibility(unit: CBaseEntity | undefined, hidden: boolean): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) {
        return;
    }
    const soa = S.soa;
    const entIdx = SoA.uEntIdx(unit);
    const suppressNative = isSuppressNativeWearables(unit, entIdx);

    // The rolling visual shares visibility but never inherits the unit's cast yaw.
    const roll = SoA.UnitStateSoA.boggRoll[entIdx];
    if (roll?.body === unit && !roll.prop.IsNull()) {
        pcall(hidden || roll.nativeAppearance ? FFI.addNoDrawEffect : FFI.removeNoDrawEffect, roll.prop);
    }

    // A tracked prop can also appear in FirstMoveChild. Apply its visibility once,
    // including props that have not yet been parented by the engine.
    const tracked = soa.attachedProps[entIdx];
    const seen = S.ownPropsScratch;
    clearBoolScratch(seen);
    if (tracked !== undefined) {
        for (const prop of tracked) {
            const idx = SoA.uEntIdx(prop);
            if (idx < 0) continue;
            seen[idx] = true;
            if (hidden || shouldKeepChildPermanentlyHidden(prop)) pcall(FFI.addNoDrawEffect, prop);
            else pcall(FFI.removeNoDrawEffect, prop);
        }
    }

    const npc = unit as CDOTA_BaseNPC;
    if (typeof npc.FirstMoveChild === "function") {
        let ch = npc.FirstMoveChild();
        while (ch !== undefined) {
            const next = ch.NextMovePeer();
            const idx = SoA.uEntIdx(ch);
            if (idx >= 0 && !seen[idx]) {
                const cls = string.lower(ch.GetClassname() ?? "");
                if (cls === "prop_dynamic" || string.find(cls, "wearable", 1, true)[0] !== undefined) {
                    if (suppressNative && !SoA.hasUnitFlag(idx, SoA.UnitFlag.COSMETIC_PROP)) {
                        neutralizeAndRemoveForeignChild(ch);
                    } else if (hidden || shouldKeepChildPermanentlyHidden(ch)) {
                        pcall(FFI.addNoDrawEffect, ch);
                    } else {
                        pcall(FFI.removeNoDrawEffect, ch);
                    }
                }
            }
            ch = next;
        }
    }
    clearBoolScratch(seen);

    if (entIdx >= 0) {
        applyParticleSuspendBit(entIdx, unit, PFX_SUSPEND_NODRAW, hidden, true);
    }
}

export function destroyUnitParticles(unit: CBaseEntity | undefined, clearItemDesired = false): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) {
        return;
    }
    const entIdx = SoA.uEntIdx(unit);
    if (entIdx < 0) {
        return;
    }
    S.soa.particlesSuspended[entIdx] = false;
    S.soa.particleSuspendMask[entIdx] = undefined;
    const particles = S.soa.attachedParticles[entIdx];
    S.soa.attachedParticles[entIdx] = undefined;
    const style = S.soa.wearableStyle[entIdx];
    if (style !== undefined) style.particles = {};
    if (particles !== undefined) {
        for (let i = 0; i < particles.length; i++) {
            ParticleManager.DestroyParticle(particles[i], true);
            ParticleManager.ReleaseParticleIndex(particles[i]);
        }
    }
    S.itemAmbientBridge?.onDestroyed(entIdx, clearItemDesired);
}

function removeCosmeticPropAndResetSlot(this: void, p: CBaseEntity): void {
    const pIdx = SoA.uEntIdx(p);
    if (pIdx >= 0) {
        if (S.nsPropHiddenMask !== undefined) {
            S.nsPropHiddenMask[pIdx] = 0;
        }
        SoA.resetUnitSlot(pIdx);
    }
    if (!p.IsNull()) {
        pcall(FFI.utilRemove, p);
    }
}

export function cleanupUnitAttachments(unit: CBaseEntity | undefined, clearEventHub = true): void {
    if (!IsServer() || unit === undefined || unit.IsNull() || S.soa === undefined) {
        return;
    }
    const npc = unit as CDOTA_BaseNPC;
    const entIdx = SoA.uEntIdx(unit);
    const soa = S.soa;
    if (!clearEventHub && entIdx >= 0 && soa.dressedOnce[entIdx] !== true) {
        return;
    }
    if (entIdx >= 0) {
        soa.suppressNative[entIdx] = undefined;
        SoA.clearUnitFlag(
            entIdx,
            SoA.UnitFlag.SUPPRESS_NATIVE_WEARABLES |
                SoA.UnitFlag.CMD_COSMETICS_APPLIED |
                SoA.UnitFlag.CUSTOM_RIG |
                SoA.UnitFlag.SHAPESHIFT_CAPABLE,
        );
    }
    safeInvalidateCachedUnitHull(npc);

    if (typeof npc.HasModifier === "function") {
        if (npc.HasModifier("mod_ot_u_tiny_tree_grab")) {
            npc.RemoveModifierByName("mod_ot_u_tiny_tree_grab");
        }
        if (npc.HasModifier("modifier_razor_arcana")) {
            npc.RemoveModifierByName("modifier_razor_arcana");
        }
        if (npc.HasModifier("modifier_queenofpain_arcana")) {
            npc.RemoveModifierByName("modifier_queenofpain_arcana");
        }
        if (npc.HasModifier("modifier_drow_ranger_arcana")) {
            npc.RemoveModifierByName("modifier_drow_ranger_arcana");
        }
        if (npc.HasModifier("modifier_ot_cmd_tiny_tree")) {
            npc.RemoveModifierByName("modifier_ot_cmd_tiny_tree");
        }
        if (npc.HasModifier("modifier_ot_cmd_ns_night")) {
            npc.RemoveModifierByName("modifier_ot_cmd_ns_night");
        }
        if (npc.HasModifier("modifier_ot_transform_cosmetic_sync")) {
            npc.RemoveModifierByName("modifier_ot_transform_cosmetic_sync");
        }
    }
    if (typeof npc.ClearActivityModifiers === "function") {
        pcall(FFI.clearActivityMods, npc);
    }

    const preservedSuspendBits =
        !clearEventHub && entIdx >= 0
            ? (soa.particleSuspendMask[entIdx] ?? 0) & (PFX_SUSPEND_OFFSCREEN | PFX_SUSPEND_TRANSFORM)
            : 0;

    destroyUnitParticles(unit, clearEventHub);

    const removedProps = S.removedPropsScratch;
    clearBoolScratch(removedProps);
    const propsA = entIdx >= 0 ? soa.attachedProps[entIdx] : undefined;

    if (entIdx >= 0) {
        clearDresserSoASlot(entIdx);
        if (preservedSuspendBits !== 0) {
            soa.particleSuspendMask[entIdx] = preservedSuspendBits;
        }
    }

    if (propsA !== undefined) {
        for (let i = 0; i < propsA.length; i++) {
            const p = propsA[i];
            const pIdx = SoA.uEntIdx(p);
            if (p !== undefined && !p.IsNull() && pIdx >= 0 && removedProps[pIdx] !== true) {
                removedProps[pIdx] = true;
                pcall(removeCosmeticPropAndResetSlot, p);
            }
        }
    }
    if (typeof npc.FirstMoveChild === "function") {
        let ch = npc.FirstMoveChild();
        while (ch !== undefined) {
            const nxt = ch.NextMovePeer();
            const chIdx = SoA.uEntIdx(ch);
            if (!ch.IsNull() && chIdx >= 0 && removedProps[chIdx] !== true) {
                const cls = string.lower(ch.GetClassname() ?? "");
                if (SoA.hasUnitFlag(chIdx, SoA.UnitFlag.COSMETIC_PROP) || cls === "prop_dynamic") {
                    removedProps[chIdx] = true;
                    pcall(removeCosmeticPropAndResetSlot, ch);
                }
            }
            ch = nxt;
        }
    }
    clearBoolScratch(removedProps);

    if (
        clearEventHub &&
        !SoA.hasEntFlag(npc, SoA.UnitFlag.PERSISTENT | SoA.UnitFlag.IS_COMMANDER) &&
        typeof npc.HasInventory === "function" &&
        npc.HasInventory()
    ) {
        for (let s = 0; s <= 16; s++) {
            const it = npc.GetItemInSlot(s);
            if (it !== undefined && !it.IsNull()) {
                pcall(FFI.takeItem, npc, it);
                if (!it.IsNull()) {
                    SoA.safeRemoveManagedItem(it);
                }
            }
        }
    }

    if (clearEventHub && entIdx >= 0) {
        UnitEventHub.clearUnit(npc);
        if (S.nsPropHiddenMask !== undefined) {
            S.nsPropHiddenMask[entIdx] = 0;
        }
        SoA.resetUnitSlot(entIdx);
    }
}

if (IsServer()) {
    (
        globalThis as unknown as {
            __otDressSpawnedIllusionOrClone?: typeof dressSpawnedIllusionOrClone;
        }
    ).__otDressSpawnedIllusionOrClone = dressSpawnedIllusionOrClone;
}
