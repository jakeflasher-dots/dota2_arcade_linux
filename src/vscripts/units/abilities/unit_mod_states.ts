import { BaseModifier, registerModifier } from "../../lib/dota_ts_adapter";
import {
    UnitFlag,
    UnitStateSoA,
    hasUnitFlag,
    resetUnitSlot,
    safeRemoveManagedNpc,
    setEntFlag,
    uEntIdx,
} from "../../core/unit_state_soa";
import type {
    getServerUnitRosterSpecsModule as getServerUnitRosterSpecsModuleType,
    UnitCastAtkRuntimeSpec,
    UnitEventHub as UnitEventHubType,
    UnitRebindableIntrinsicModifier,
    UnitTurretRuntimeSpec,
} from "../combat_event_hub";
import * as VfxRules from "../data/unit_vfx_rules";
import {
    DEFAULT_NS_NIGHT_WEARABLES,
    EF_NODRAW_MOD,
    EMPTY_FUNCS,
    EMPTY_MODIFIER_STATE,
    UnitHiddenPassiveModifier,
    type UnitNightPredatorRuntimeSpec,
    spawnBonemergedTempProp,
} from "./unit_mod_common";

/**
 * Tier-1 air-elevation, break state, cast/turret animations,
 * and Night-Stalker / cosmetic transform sync (`units/abilities/unit_mod_states.ts`).
 */

const MOD_FILE = "units/abilities/unit_mod_states.lua";
const NS_DAY_HIDDEN_BIT = 1;
const NS_NIGHT_HIDDEN_BIT = 2;

function srvRequire<T>(modName: string): T {
    return require(modName) as T;
}

const serverHubMod =
    typeof IsServer === "function" && IsServer()
        ? srvRequire<{
              UnitEventHub: typeof UnitEventHubType;
              getServerUnitRosterSpecsModule: typeof getServerUnitRosterSpecsModuleType;
          }>("units.combat_event_hub")
        : undefined;
const UnitEventHub = (serverHubMod !== undefined ? serverHubMod.UnitEventHub : undefined) as typeof UnitEventHubType;
const getServerUnitRosterSpecsModule = serverHubMod?.getServerUnitRosterSpecsModule;

const M = {
    breakStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    castAtkFuncs: undefined as ModifierFunction[] | undefined,
    turretAnimFuncs: undefined as ModifierFunction[] | undefined,
    airElevationFuncs: undefined as ModifierFunction[] | undefined,
    airElevationStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
};

interface ServerUnitDresserBridge {
    syncWearableStyle: (unit: CDOTA_BaseNPC) => boolean;
    applyVisualOverridesToEntity?: (
        ent: CBaseEntity | undefined,
        mdl: string | undefined,
        bgsOverride: Readonly<Record<string, number>> | undefined,
        mgOverride: string | undefined,
        tint: readonly [number, number, number] | undefined,
    ) => void;
    purgeForeignWearables?: (unit: CDOTA_BaseNPC | undefined) => void;
    reassertDressedHeroVisuals?: (unit: CDOTA_BaseNPC | undefined) => void;
    setUnitTransformVfxSuspended?: (unit: CBaseEntity | undefined, suspended: boolean) => void;
    cleanupUnitAttachments?: (unit: CBaseEntity | undefined) => void;
}

interface ExtendedNightRuntimeSpec extends UnitNightPredatorRuntimeSpec {
    wbg?: Readonly<Record<string, Readonly<Record<string, number>>>>;
    wmg?: Readonly<Record<string, string>>;
    mg?: string;
}

interface DresserGlobalBridge {
    __otDresserSoA?: {
        suppressNative?: Record<number, boolean | undefined>;
        attachedProps?: Record<number, CBaseEntity[] | undefined>;
        nightSpec?: Record<number, ExtendedNightRuntimeSpec | undefined>;
        customEntryUid?: Record<number, string | undefined>;
        wargameKey?: Record<number, string | undefined>;
    };
    __otNsPropHiddenMask?: Record<number, number>;
}

const TRANSFORM_SYNC_CFG = {
    HIDE_MODS: VfxRules.SHAPESHIFT_HIDE_MODS,
    REVERT_ONLY_MODS: [
        "modifier_sven_gods_strength",
        "modifier_troll_warlord_berserkers_rage",
    ] as readonly string[],
    WATCH_CAST_ABILITIES: VfxRules.TRANSFORM_WATCH_CAST_ABILITIES,
} as const;

let cachedUnitDresser: ServerUnitDresserBridge | undefined;

function getDresserGlobal(): DresserGlobalBridge {
    return globalThis as unknown as DresserGlobalBridge;
}

function getServerUnitDresser(): ServerUnitDresserBridge | undefined {
    if (!IsServer()) {
        return undefined;
    }
    return (cachedUnitDresser ??= srvRequire<ServerUnitDresserBridge>("units.unit_dresser"));
}

function setNsPropHiddenBit(prop: CBaseEntity, bitMask: number, hidden: boolean): void {
    const eIdx = uEntIdx(prop);
    if (eIdx < 0) {
        return;
    }
    const g = getDresserGlobal();
    const tbl = (g.__otNsPropHiddenMask ??= {});
    const cur = tbl[eIdx] ?? 0;
    tbl[eIdx] = hidden ? cur | bitMask : cur & ~bitMask;
}

function clearNsPropHiddenBits(prop: CBaseEntity): void {
    const eIdx = uEntIdx(prop);
    const tbl = getDresserGlobal().__otNsPropHiddenMask;
    if (eIdx >= 0 && tbl !== undefined) {
        tbl[eIdx] = 0;
    }
}

function isUnitNoDrawHidden(unit: CBaseEntity | undefined): boolean {
    const eIdx = uEntIdx(unit);
    return eIdx >= 0 && (UnitStateSoA.noDrawMask[eIdx] ?? 0) > 0;
}

function isUnitSuppressingNativeWearables(unit: CBaseEntity | undefined): boolean {
    const eIdx = uEntIdx(unit);
    if (eIdx < 0) {
        return false;
    }
    return (
        hasUnitFlag(eIdx, UnitFlag.SUPPRESS_NATIVE_WEARABLES) ||
        getDresserGlobal().__otDresserSoA?.suppressNative?.[eIdx] === true
    );
}

function canShowCosmeticPropNow(prop: CBaseEntity, unitHidden: boolean): boolean {
    if (unitHidden) {
        return false;
    }
    const eIdx = uEntIdx(prop);
    if (eIdx < 0) {
        return false;
    }
    if (
        hasUnitFlag(
            eIdx,
            UnitFlag.FOREIGN_HIDDEN | UnitFlag.HIDDEN_ERROR_WEARABLE | UnitFlag.TRANSFORM_HIDDEN,
        )
    ) {
        return false;
    }
    const nsMask = getDresserGlobal().__otNsPropHiddenMask?.[eIdx] ?? 0;
    return (nsMask & (NS_DAY_HIDDEN_BIT | NS_NIGHT_HIDDEN_BIT)) === 0;
}

function setPropDrawVisible(prop: CBaseEntity, visible: boolean): void {
    if (visible) {
        prop.RemoveEffects(EF_NODRAW_MOD);
    } else {
        prop.AddEffects(EF_NODRAW_MOD);
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_air_elevation")
export class mod_ot_u_air_elevation extends BaseModifier {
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
        if (!IsServer()) {
            return 0 as ModifierAttribute;
        }
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    private applyElevationStacks(params?: { z?: number; fly_z?: number; band_z?: number }): void {
        const parent = this.GetParent();
        let baseZ = params !== undefined ? (params.z ?? params.fly_z) : undefined;
        if (baseZ === undefined && parent !== undefined && !parent.IsNull()) {
            const eIdx = uEntIdx(parent);
            const dSoa = getDresserGlobal().__otDresserSoA;
            const wgKey =
                (eIdx >= 0 ? (dSoa?.wargameKey?.[eIdx] ?? dSoa?.customEntryUid?.[eIdx]) : undefined) ??
                parent.GetUnitName();
            baseZ = getServerUnitRosterSpecsModule?.()?.UNIT_NPC_WARGAME_SPECS?.[wgKey]?.fly_z;
        }
        const stackZ = params?.band_z !== undefined ? params.band_z : 0;
        this.SetStackCount(math.max(0, math.floor((baseZ ?? 110) + stackZ)));
    }
    OnCreated(params?: { z?: number; fly_z?: number; band_z?: number }): void {
        if (!IsServer()) {
            return;
        }
        this.applyElevationStacks(params);
    }
    OnRefresh(params?: { z?: number; fly_z?: number; band_z?: number }): void {
        if (!IsServer()) {
            return;
        }
        this.applyElevationStacks(params);
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (M.airElevationStates ??= {
            [ModifierState.FLYING]: true,
            [ModifierState.NO_UNIT_COLLISION]: true,
        });
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.airElevationFuncs ??= [ModifierFunction.VISUAL_Z_DELTA]);
    }
    GetVisualZDelta(): number {
        return this.GetStackCount();
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_break_debuff")
export class mod_ot_u_break_debuff extends BaseModifier {
    IsDebuff(): boolean {
        return true;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (M.breakStates ??= { [ModifierState.PASSIVES_DISABLED]: true });
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_cast_atk")
export class mod_ot_u_cast_atk extends UnitHiddenPassiveModifier {
    spec?: UnitCastAtkRuntimeSpec;
    ambFx?: ParticleID;

    RemoveOnDeath(): boolean {
        return true;
    }
    GetAttributes(): ModifierAttribute {
        if (!IsServer()) {
            return 0 as ModifierAttribute;
        }
        return ModifierAttribute.IGNORE_INVULNERABLE;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) {
            return;
        }
        const spec = getServerUnitRosterSpecsModule?.()?.UNIT_CAST_ATK_SPECS?.[parent.GetUnitName()];
        this.spec = spec;
        this.ambFx = undefined;
        if (spec !== undefined && spec.ambient_fx !== "") {
            const p = ParticleManager.CreateParticle(spec.ambient_fx, ParticleAttachment.ABSORIGIN_FOLLOW, parent);
            const attNm = spec.muzzle_att !== "" ? spec.muzzle_att : "attach_attack1";
            const org = parent.GetAbsOrigin();
            ParticleManager.SetParticleControlEnt(p, 0, parent, ParticleAttachment.POINT_FOLLOW, attNm, org, true);
            ParticleManager.SetParticleControlEnt(p, 1, parent, ParticleAttachment.POINT_FOLLOW, attNm, org, true);
            this.ambFx = p;
        }
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        if (this.ambFx !== undefined) {
            ParticleManager.DestroyParticle(this.ambFx, true);
            ParticleManager.ReleaseParticleIndex(this.ambFx);
            this.ambFx = undefined;
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        if (!IsServer()) {
            return EMPTY_FUNCS;
        }
        return (M.castAtkFuncs ??= [ModifierFunction.ON_ATTACK_START, ModifierFunction.ON_ATTACK_CANCELLED]);
    }
    OnAttackStart(params: ModifierAttackEvent): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (params.attacker !== parent) {
            return;
        }
        const rawSpa = parent.GetSecondsPerAttack(false);
        const secPerAtk = math.max(0.35, rawSpa > 0 ? rawSpa : 1.35);
        const rate = math.max(0.85, math.min(2.2, 1.25 / secPerAtk));
        parent.RemoveGesture(GameActivity.DOTA_CAST_ABILITY_1);
        parent.StartGestureWithPlaybackRate(GameActivity.DOTA_CAST_ABILITY_1, rate);
    }
    OnAttackCancelled(params: ModifierAttackEvent): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (params.attacker !== parent) {
            return;
        }
        parent.FadeGesture(GameActivity.DOTA_CAST_ABILITY_1);
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_turret_anim")
export class mod_ot_u_turret_anim extends UnitHiddenPassiveModifier {
    spec?: UnitTurretRuntimeSpec;
    ambFx?: ParticleID;
    anticFx?: ParticleID;
    atkUntil = 0;

    RemoveOnDeath(): boolean {
        return true;
    }
    GetAttributes(): ModifierAttribute {
        if (!IsServer()) {
            return 0 as ModifierAttribute;
        }
        return ModifierAttribute.IGNORE_INVULNERABLE;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) {
            return;
        }
        const spec = getServerUnitRosterSpecsModule?.()?.UNIT_TURRET_SPECS?.[parent.GetUnitName()];
        this.spec = spec;
        this.ambFx = undefined;
        this.anticFx = undefined;
        this.atkUntil = 0;
        if (spec === undefined) {
            return;
        }
        if (spec.act_mod !== undefined && spec.act_mod !== "") {
            parent.AddActivityModifier(spec.act_mod);
        }
        if (spec.const_layer) {
            parent.StartGesture(GameActivity.DOTA_CONSTANT_LAYER);
        }
        if (spec.idle_seq !== undefined && spec.idle_seq !== "") {
            parent.ResetSequence(spec.idle_seq);
            this.StartIntervalThink(0.25);
        }
        if (spec.ambient_fx !== undefined && spec.ambient_fx !== "") {
            const p = ParticleManager.CreateParticle(spec.ambient_fx, ParticleAttachment.ABSORIGIN_FOLLOW, parent);
            const attNm = spec.muzzle_att !== undefined && spec.muzzle_att !== "" ? spec.muzzle_att : "attach_attack1";
            ParticleManager.SetParticleControlEnt(
                p,
                1,
                parent,
                ParticleAttachment.POINT_FOLLOW,
                attNm,
                parent.GetAbsOrigin(),
                true,
            );
            this.ambFx = p;
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const spec = this.spec;
        if (parent === undefined || parent.IsNull() || !parent.IsAlive() || spec === undefined) {
            return;
        }
        const now = GameRules.GetGameTime();
        if (this.atkUntil > 0 && now >= this.atkUntil) {
            this.atkUntil = 0;
        }
        const wantSeq =
            this.atkUntil > 0 && spec.atk_seq !== undefined && spec.atk_seq !== "" ? spec.atk_seq : spec.idle_seq;
        if (wantSeq !== undefined && wantSeq !== "" && parent.GetSequence() !== wantSeq) {
            parent.ResetSequence(wantSeq);
        }
    }
    private cleanAnticFX(): void {
        if (this.anticFx !== undefined) {
            ParticleManager.DestroyParticle(this.anticFx, false);
            ParticleManager.ReleaseParticleIndex(this.anticFx);
            this.anticFx = undefined;
        }
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        this.StartIntervalThink(-1);
        this.cleanAnticFX();
        if (this.ambFx !== undefined) {
            ParticleManager.DestroyParticle(this.ambFx, true);
            ParticleManager.ReleaseParticleIndex(this.ambFx);
            this.ambFx = undefined;
        }
        const parent = this.GetParent();
        const spec = this.spec;
        if (parent !== undefined && !parent.IsNull() && spec !== undefined) {
            if (spec.const_layer) {
                parent.RemoveGesture(GameActivity.DOTA_CONSTANT_LAYER);
            }
            if (spec.act_mod !== undefined && spec.act_mod !== "") {
                parent.ClearActivityModifiers();
            }
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        if (!IsServer()) {
            return EMPTY_FUNCS;
        }
        return (M.turretAnimFuncs ??= [
            ModifierFunction.DISABLE_TURNING,
            ModifierFunction.IGNORE_CAST_ANGLE,
            ModifierFunction.ON_ATTACK_START,
            ModifierFunction.ON_ATTACK,
            ModifierFunction.ON_ATTACK_CANCELLED,
            ModifierFunction.ON_ATTACK_FAIL,
            ModifierFunction.ON_DEATH,
        ]);
    }
    GetModifierDisableTurning(): 0 | 1 {
        return this.spec !== undefined && this.spec.has_aim ? 0 : 1;
    }
    GetModifierIgnoreCastAngle(): 0 | 1 {
        return 1;
    }
    OnAttackStart(params: ModifierAttackEvent): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const spec = this.spec;
        if (params.attacker !== parent || spec === undefined) {
            return;
        }
        if (spec.atk_seq !== undefined && spec.atk_seq !== "") {
            const rawSpa = parent.GetSecondsPerAttack(false);
            const secPerAtk = math.max(0.45, rawSpa > 0 ? rawSpa : 1.2);
            this.atkUntil = GameRules.GetGameTime() + math.min(1.1, secPerAtk * 0.88);
            if (spec.idle_seq !== undefined && spec.idle_seq !== "" && spec.idle_seq !== spec.atk_seq) {
                parent.SetSequence(spec.idle_seq);
            }
            parent.ResetSequence(spec.atk_seq);
            this.StartIntervalThink(0.25);
        }
        if (spec.antic_fx !== undefined && spec.antic_fx !== "") {
            this.cleanAnticFX();
            const p = ParticleManager.CreateParticle(spec.antic_fx, ParticleAttachment.CUSTOMORIGIN_FOLLOW, parent);
            const attNm = spec.muzzle_att !== undefined && spec.muzzle_att !== "" ? spec.muzzle_att : "attach_attack1";
            ParticleManager.SetParticleControlEnt(
                p,
                0,
                parent,
                ParticleAttachment.POINT_FOLLOW,
                attNm,
                parent.GetAbsOrigin(),
                true,
            );
            this.anticFx = p;
        }
    }
    OnAttack(params: ModifierAttackEvent): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const spec = this.spec;
        if (params.attacker !== parent || spec === undefined) {
            return;
        }
        this.cleanAnticFX();
        if (spec.atk_sound !== undefined && spec.atk_sound !== "") {
            UnitEventHub.emitCombatSound(spec.atk_sound, parent);
        }
    }
    OnAttackCancelled(params: ModifierAttackEvent): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const spec = this.spec;
        if (params.attacker !== parent || spec === undefined) {
            return;
        }
        this.cleanAnticFX();
        this.atkUntil = 0;
        if (spec.idle_seq !== undefined && spec.idle_seq !== "") {
            parent.ResetSequence(spec.idle_seq);
        }
    }
    OnAttackFail(params: ModifierAttackEvent): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const spec = this.spec;
        if (params.attacker === parent && spec !== undefined) {
            this.cleanAnticFX();
            this.atkUntil = 0;
            if (spec.idle_seq !== undefined && spec.idle_seq !== "" && parent.GetSequence() !== spec.idle_seq) {
                parent.ResetSequence(spec.idle_seq);
            }
        }
    }
    OnDeath(params: ModifierInstanceEvent): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const spec = this.spec;
        if (params.unit !== parent || spec === undefined) {
            return;
        }
        this.StartIntervalThink(-1);
        this.atkUntil = 0;
        this.cleanAnticFX();
        if (spec.custom_idle) {
            parent.RemoveGesture(GameActivity.DOTA_CUSTOM_TOWER_IDLE);
        }
        if (spec.custom_atk) {
            parent.StartGesture(GameActivity.DOTA_CUSTOM_TOWER_DIE);
        }
    }
}

@registerModifier(MOD_FILE, "modifier_ot_cmd_ns_night")
export class modifier_ot_cmd_ns_night extends BaseModifier implements UnitRebindableIntrinsicModifier {
    private isNightActive = false;
    private wakeUntil = 0;
    private nightProps: CBaseEntity[] = [];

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
        if (!IsServer()) {
            return 0 as ModifierAttribute;
        }
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    rebindHubSubscriptions(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (UnitEventHub !== undefined && parent !== undefined && !parent.IsNull()) {
            UnitEventHub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onNsSpellCast, true);
        }
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        this.isNightActive = false;
        this.wakeUntil = 0;
        this.nightProps = [];
        this.rebindHubSubscriptions();
        this.OnIntervalThink();
        if (this.isNightActive) {
            this.StartIntervalThink(0.25);
        }
    }
    public wakeForNight(graceSec = 0.60): void {
        if (!IsServer()) {
            return;
        }
        this.wakeUntil = math.max(this.wakeUntil, GameRules.GetGameTime() + graceSec);
        this.StartIntervalThink(0.25);
        this.OnIntervalThink();
        const parent = this.GetParent();
        if (parent !== undefined && !parent.IsNull()) {
            parent.SetContextThink(
                "OtNsDarknessSyncNextTick",
                () => {
                    if (!this.IsNull()) {
                        this.OnIntervalThink();
                    }
                    return undefined;
                },
                0.03,
            );
        }
    }
    private onNsSpellCast(params: ModifierAbilityEvent): void {
        const ab = params?.ability;
        if (
            ab !== undefined &&
            !ab.IsNull() &&
            (ab.GetAbilityName() === "night_stalker_darkness" || ab.GetAbilityName() === "ot_night_stalker_darkness")
        ) {
            this.wakeForNight(0.60);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) {
            this.StartIntervalThink(-1);
            return;
        }
        if (!parent.IsAlive() && !this.isNightActive) {
            if (GameRules.GetGameTime() >= this.wakeUntil) {
                this.StartIntervalThink(-1);
            }
            return;
        }
        const pIdx = uEntIdx(parent);
        const dSoa = getDresserGlobal().__otDresserSoA;
        const nsSpec = pIdx >= 0 ? dSoa?.nightSpec?.[pIdx] : undefined;
        if (nsSpec === undefined) {
            this.StartIntervalThink(-1);
            return;
        }
        const wantNight =
            parent.IsAlive() &&
            (parent.HasModifier("modifier_night_stalker_darkness") || parent.HasModifier("modifier_ot_oh_ns_eclipse_dome"));
        if (wantNight === this.isNightActive) {
            if (!this.isNightActive && GameRules.GetGameTime() >= this.wakeUntil) {
                this.StartIntervalThink(-1);
            }
            return;
        }
        this.isNightActive = wantNight;
        const unitHidden = isUnitNoDrawHidden(parent);
        const dresser = getServerUnitDresser();

        if (wantNight) {
            const nightRig =
                nsSpec.nightRig !== "" ? nsSpec.nightRig : "models/heroes/nightstalker/nightstalker_night.vmdl";
            parent.SetOriginalModel(nightRig);
            parent.SetModel(nightRig);
            dresser?.applyVisualOverridesToEntity?.(parent, nightRig, undefined, nsSpec.mg, nsSpec.tint);
            dresser?.purgeForeignWearables?.(parent);

            for (let i = 0; i < nsSpec.dayProps.length; i++) {
                const dp = nsSpec.dayProps[i];
                if (dp !== undefined && !dp.IsNull()) {
                    setNsPropHiddenBit(dp, NS_DAY_HIDDEN_BIT, true);
                    dp.AddEffects(EF_NODRAW_MOD);
                }
            }
            if (this.nightProps.length === 0) {
                const wantNightW = nsSpec.nightW.length > 0 ? nsSpec.nightW : DEFAULT_NS_NIGHT_WEARABLES;
                const attachedProps = pIdx >= 0 ? dSoa?.attachedProps?.[pIdx] : undefined;
                for (let i = 0; i < wantNightW.length; i++) {
                    const wm = wantNightW[i];
                    const np = spawnBonemergedTempProp(parent, wm, nsSpec.tint, true);
                    if (np !== undefined && !np.IsNull()) {
                        dresser?.applyVisualOverridesToEntity?.(
                            np,
                            wm,
                            nsSpec.wbg?.[wm],
                            nsSpec.wmg?.[wm],
                            nsSpec.tint,
                        );
                        this.nightProps.push(np);
                        if (attachedProps !== undefined) {
                            attachedProps.push(np);
                        }
                    }
                }
            }
            for (let i = 0; i < this.nightProps.length; i++) {
                const np = this.nightProps[i];
                if (np !== undefined && !np.IsNull()) {
                    setNsPropHiddenBit(np, NS_NIGHT_HIDDEN_BIT, false);
                    setPropDrawVisible(np, canShowCosmeticPropNow(np, unitHidden));
                }
            }
            this.StartIntervalThink(0.25);
        } else {
            for (let i = 0; i < this.nightProps.length; i++) {
                const np = this.nightProps[i];
                if (np !== undefined && !np.IsNull()) {
                    setNsPropHiddenBit(np, NS_NIGHT_HIDDEN_BIT, true);
                    np.AddEffects(EF_NODRAW_MOD);
                }
            }
            for (let i = 0; i < nsSpec.dayProps.length; i++) {
                const dp = nsSpec.dayProps[i];
                if (dp !== undefined && !dp.IsNull()) {
                    setNsPropHiddenBit(dp, NS_DAY_HIDDEN_BIT, false);
                    if (canShowCosmeticPropNow(dp, unitHidden)) {
                        dp.RemoveEffects(EF_NODRAW_MOD);
                    }
                }
            }
            if (nsSpec.dayRig !== "") {
                parent.SetOriginalModel(nsSpec.dayRig);
                parent.SetModel(nsSpec.dayRig);
            }
            dresser?.reassertDressedHeroVisuals?.(parent);
            if (GameRules.GetGameTime() >= this.wakeUntil) {
                this.StartIntervalThink(-1);
            }
        }
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (UnitEventHub !== undefined) {
            UnitEventHub.unsubscribeMod(parent, this);
        }
        const pIdx = uEntIdx(parent);
        const dSoa = getDresserGlobal().__otDresserSoA;
        const nsSpec = pIdx >= 0 ? dSoa?.nightSpec?.[pIdx] : undefined;
        const deadSet = new LuaSet<CBaseEntity>();
        for (let i = 0; i < this.nightProps.length; i++) {
            const np = this.nightProps[i];
            if (np !== undefined && !np.IsNull()) {
                deadSet.add(np);
                clearNsPropHiddenBits(np);
                const npIdx = uEntIdx(np);
                if (npIdx >= 0) {
                    resetUnitSlot(npIdx);
                }
                safeRemoveManagedNpc(np);
            }
        }
        const attachedArr = pIdx >= 0 ? dSoa?.attachedProps?.[pIdx] : undefined;
        if (attachedArr !== undefined) {
            for (let k = attachedArr.length - 1; k >= 0; k--) {
                const el = attachedArr[k];
                if (el === undefined || el.IsNull() || deadSet.has(el)) {
                    table.remove(attachedArr, k + 1);
                }
            }
        }
        this.nightProps = [];
        if (this.isNightActive && parent !== undefined && !parent.IsNull() && nsSpec !== undefined) {
            this.isNightActive = false;
            const unitHidden = isUnitNoDrawHidden(parent);
            for (let i = 0; i < nsSpec.dayProps.length; i++) {
                const dp = nsSpec.dayProps[i];
                if (dp !== undefined && !dp.IsNull()) {
                    setNsPropHiddenBit(dp, NS_DAY_HIDDEN_BIT, false);
                    if (canShowCosmeticPropNow(dp, unitHidden)) {
                        dp.RemoveEffects(EF_NODRAW_MOD);
                    }
                }
            }
            if (isUnitSuppressingNativeWearables(parent)) {
                getServerUnitDresser()?.reassertDressedHeroVisuals?.(parent);
            } else if (nsSpec.dayRig !== "") {
                parent.SetOriginalModel(nsSpec.dayRig);
                parent.SetModel(nsSpec.dayRig);
            }
        }
        this.isNightActive = false;
    }
}

@registerModifier(MOD_FILE, "modifier_ot_transform_cosmetic_sync")
export class modifier_ot_transform_cosmetic_sync extends BaseModifier implements UnitRebindableIntrinsicModifier {
    private isShapeshiftHidden = false;
    private wasRevertOnlyModActive = false;
    private watchStyle = false;
    private wakeUntil = 0;
    private inThink = false;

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
        if (!IsServer()) {
            return 0 as ModifierAttribute;
        }
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    rebindHubSubscriptions(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (UnitEventHub !== undefined && parent !== undefined && !parent.IsNull()) {
            UnitEventHub.subscribeSource(parent, "ON_ABILITY_FULLY_CAST", this, this.onWatchedTransformCast, true);
        }
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        this.isShapeshiftHidden = false;
        this.wasRevertOnlyModActive = false;
        this.wakeUntil = 0;
        this.rebindHubSubscriptions();
        this.OnIntervalThink();
        if (this.isShapeshiftHidden || this.wasRevertOnlyModActive || this.watchStyle) {
            this.StartIntervalThink(0.25);
        }
    }
    public wakeForTransform(graceSec = 0.60): void {
        if (!IsServer() || this.inThink) {
            return;
        }
        this.wakeUntil = math.max(this.wakeUntil, GameRules.GetGameTime() + graceSec);
        this.StartIntervalThink(0.25);
        this.OnIntervalThink();
        const parent = this.GetParent();
        if (parent !== undefined && !parent.IsNull()) {
            parent.SetContextThink(
                "OtTransformCosmeticSyncNextTick",
                () => {
                    if (!this.IsNull()) {
                        this.OnIntervalThink();
                    }
                    return undefined;
                },
                0.03,
            );
        }
    }
    private onWatchedTransformCast(params: ModifierAbilityEvent): void {
        const ab = params?.ability;
        if (ab === undefined || ab.IsNull()) {
            return;
        }
        if (TRANSFORM_SYNC_CFG.WATCH_CAST_ABILITIES[ab.GetAbilityName()] !== true) {
            return;
        }
        this.wakeForTransform(0.60);
    }
    private setUnitPropsTransformHidden(parent: CDOTA_BaseNPC, hide: boolean): void {
        const pIdx = uEntIdx(parent);
        if (pIdx < 0) {
            return;
        }
        const unitHidden = (UnitStateSoA.noDrawMask[pIdx] ?? 0) > 0;
        const arr = getDresserGlobal().__otDresserSoA?.attachedProps?.[pIdx];
        if (arr === undefined) {
            return;
        }
        for (let i = 0; i < arr.length; i++) {
            const p = arr[i];
            if (p === undefined || p.IsNull()) {
                continue;
            }
            setEntFlag(p, UnitFlag.TRANSFORM_HIDDEN, hide);
            setPropDrawVisible(p, !hide && canShowCosmeticPropNow(p, unitHidden));
        }
    }
    OnIntervalThink(): void {
        if (!IsServer() || this.inThink) {
            return;
        }
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) {
            this.StartIntervalThink(-1);
            return;
        }
        this.inThink = true;
        const alive = parent.IsAlive();
        this.watchStyle = getServerUnitDresser()?.syncWearableStyle(parent) === true;
        let wantHide = alive && parent.IsHexed();
        if (alive && !wantHide) {
            for (let i = 0; i < TRANSFORM_SYNC_CFG.HIDE_MODS.length; i++) {
                if (parent.HasModifier(TRANSFORM_SYNC_CFG.HIDE_MODS[i])) {
                    wantHide = true;
                    break;
                }
            }
        }
        let hasRevertMod = false;
        if (alive) {
            for (let i = 0; i < TRANSFORM_SYNC_CFG.REVERT_ONLY_MODS.length; i++) {
                if (parent.HasModifier(TRANSFORM_SYNC_CFG.REVERT_ONLY_MODS[i])) {
                    hasRevertMod = true;
                    break;
                }
            }
        }

        if (wantHide !== this.isShapeshiftHidden) {
            this.isShapeshiftHidden = wantHide;
            this.setUnitPropsTransformHidden(parent, wantHide);
            const dresser = getServerUnitDresser();
            if (wantHide) {
                dresser?.setUnitTransformVfxSuspended?.(parent, true);
                dresser?.purgeForeignWearables?.(parent);
            } else {
                dresser?.reassertDressedHeroVisuals?.(parent);
                dresser?.setUnitTransformVfxSuspended?.(parent, false);
            }
        } else if (hasRevertMod !== this.wasRevertOnlyModActive) {
            getServerUnitDresser()?.reassertDressedHeroVisuals?.(parent);
        }
        this.wasRevertOnlyModActive = hasRevertMod;
        this.inThink = false;
        if (!this.isShapeshiftHidden && !hasRevertMod && !this.watchStyle && GameRules.GetGameTime() >= this.wakeUntil) {
            this.StartIntervalThink(-1);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (UnitEventHub !== undefined) {
            UnitEventHub.unsubscribeMod(parent, this);
        }
        if (this.isShapeshiftHidden && parent !== undefined && !parent.IsNull()) {
            this.isShapeshiftHidden = false;
            this.setUnitPropsTransformHidden(parent, false);
            const dresser = getServerUnitDresser();
            if (isUnitSuppressingNativeWearables(parent)) {
                dresser?.reassertDressedHeroVisuals?.(parent);
            }
            dresser?.setUnitTransformVfxSuspended?.(parent, false);
        }
        this.wasRevertOnlyModActive = false;
    }
}

/**
 * Synchronously executes `modifier_ot_transform_cosmetic_sync` & `modifier_ot_cmd_ns_night` cosmetic restoration
 * on frame 0 (eliminates up to `250ms` naked-hero or Night Stalker night-rig flash after stripping combat modifiers).
 */
export function syncHeroTransformCosmeticsImmediate(unit: CDOTA_BaseNPC | undefined): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) {
        return;
    }
    const syncMod = unit.FindModifierByName("modifier_ot_transform_cosmetic_sync") as
        | modifier_ot_transform_cosmetic_sync
        | undefined;
    if (syncMod !== undefined && !syncMod.IsNull()) {
        syncMod.OnIntervalThink();
    }
    const nsMod = unit.FindModifierByName("modifier_ot_cmd_ns_night") as modifier_ot_cmd_ns_night | undefined;
    if (nsMod !== undefined && !nsMod.IsNull()) {
        nsMod.OnIntervalThink();
    }
}

@registerModifier(MOD_FILE, "modifier_ot_illusion_prop_cleanup")
export class modifier_ot_illusion_prop_cleanup extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetAttributes(): ModifierAttribute {
        if (!IsServer()) {
            return 0 as ModifierAttribute;
        }
        return ModifierAttribute.IGNORE_INVULNERABLE;
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        getServerUnitDresser()?.cleanupUnitAttachments?.(this.GetParent());
    }
}
