import { packTransmitterNumbers, unpackNumbers } from "../shared/number_wire";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import { scaledItemValue } from "../items/ot_timewarped_common";
import { ELITE_VFX_CLIENT_GEN } from "../data/edict_params_generated";
import {
    decUnitPeaceStandby,
    incUnitPeaceStandby,
} from "../core/unit_state_soa";

/**
 * Pure `@both` (Server + Client Modifier VM) visual shaders, scale, standby states,
 * and stat-tooltip modifiers (`modifiers/ot_client_modifiers.ts`).
 *
 * ZERO server-only module imports (`unit_state_soa` allocates `0` bytes on Client VM) so
 * Client Modifier VM loads instantaneously with `0` server catalog/AI/dresser dependencies.
 */

const MOD_FILE = "modifiers/ot_client_modifiers.lua";

export function lazyConst<T>(init: () => T): () => T {
    let v: T | undefined;
    return () => (v === undefined ? (v = init()) : v);
}

export class OtHiddenModifier extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
}

export class OtPermanentHiddenModifier extends OtHiddenModifier {
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
}

// Aegis is run progress. The server mirrors the count to the Commander's
// status bar. Neither this indicator nor the recovery window grants attributes.
@registerModifier(MOD_FILE, "modifier_ot_commander_aegis")
class modifier_ot_commander_aegis extends OtPermanentHiddenModifier {
    IsHidden(): boolean { return false; }
    AllowIllusionDuplicate(): boolean { return false; }
    GetTexture(): string { return "item_aegis"; }
}

const rebirthStates = lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
    [ModifierState.DEBUFF_IMMUNE]: true,
    [ModifierState.MAGIC_IMMUNE]: true,
}));
const rebirthFunctions = lazyConst<ModifierFunction[]>(() => [
    ModifierFunction.ABSOLUTE_NO_DAMAGE_PHYSICAL,
    ModifierFunction.ABSOLUTE_NO_DAMAGE_MAGICAL,
    ModifierFunction.ABSOLUTE_NO_DAMAGE_PURE,
]);

@registerModifier(MOD_FILE, "modifier_ot_commander_rebirth")
class modifier_ot_commander_rebirth extends BaseModifier {
    IsHidden(): boolean { return false; }
    IsPurgable(): boolean { return false; }
    AllowIllusionDuplicate(): boolean { return false; }
    GetTexture(): string { return "item_aegis"; }
    GetStatusEffectName(): string {
        return "particles/econ/items/juggernaut/jugg_arcana/status_effect_jugg_arcana_v2_omni.vpcf";
    }
    StatusEffectPriority(): ModifierPriority { return 22 as ModifierPriority; }
    CheckState(): Partial<Record<ModifierState, boolean>> { return rebirthStates(); }
    DeclareFunctions(): ModifierFunction[] { return rebirthFunctions(); }
    GetAbsoluteNoDamagePhysical(): 1 { return 1; }
    GetAbsoluteNoDamageMagical(): 1 { return 1; }
    GetAbsoluteNoDamagePure(): 1 { return 1; }
}

export function destroyAndClearParticle(pfx: ParticleID | undefined, immediate = true): undefined {
    if (pfx !== undefined) {
        ParticleManager.DestroyParticle(pfx, immediate);
        ParticleManager.ReleaseParticleIndex(pfx);
    }
    return undefined;
}

export function incPeaceStandbyCount(parent: CDOTA_BaseNPC | undefined): boolean {
    return incUnitPeaceStandby(parent);
}

export function decPeaceStandbyCount(parent: CDOTA_BaseNPC | undefined): void {
    decUnitPeaceStandby(parent);
}

const getPhasePulseStates = lazyConst<Partial<Record<ModifierState, boolean>>>(() => ({
    [ModifierState.NO_UNIT_COLLISION]: true,
}));

const getMoonShardBlessingFuncs = lazyConst<ModifierFunction[]>(() => [
    ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
    ModifierFunction.BONUS_NIGHT_VISION,
]);

/** Fallback Lua phase-pulse modifier (`NO_UNIT_COLLISION`, pierces invulnerability) when KV `mod_ot_u_kv_phase_pulse` is unavailable. */
@registerModifier(MOD_FILE)
export class modifier_ot_phase_pulse extends OtHiddenModifier {
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return getPhasePulseStates();
    }
}

/** `@both` Permanent `[F4]` Moon Shard Blessing (values read from the purchase data after consumption). */
@registerModifier(MOD_FILE)
export class modifier_ot_moon_shard_blessing extends BaseModifier {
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
        return false;
    }
    GetTexture(): string {
        return "item_moon_shard";
    }
    DeclareFunctions(): ModifierFunction[] {
        return getMoonShardBlessingFuncs();
    }
    // Dota may query a property before OnCreated or the first client packet.
    private bonuses?: { attackSpeed: number; nightVision: number };
    OnCreated(): void {
        if (!IsServer()) return;
        this.SetHasCustomTransmitterData(true);
        this.OnRefresh();
    }
    OnRefresh(): void {
        if (!IsServer()) return;
        const p = this.GetParent();
        const as = scaledItemValue(p, "item_moon_shard", "consumed_bonus");
        const night = scaledItemValue(p, "item_moon_shard", "consumed_bonus_night_vision");
        if (as === this.bonuses?.attackSpeed && night === this.bonuses?.nightVision) return;
        this.bonuses = { attackSpeed: as, nightVision: night };
        this.SendBuffRefreshToClients();
    }
    AddCustomTransmitterData(): { attackSpeed: number; nightVision: number } {
        return packTransmitterNumbers(this.bonuses ?? { attackSpeed: 0, nightVision: 0 });
    }
    HandleCustomTransmitterData(data: { attackSpeed: number; nightVision: number }): void {
        this.bonuses = unpackNumbers(data);
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        return this.bonuses?.attackSpeed ?? 0;
    }
    GetBonusNightVision(): number {
        return this.bonuses?.nightVision ?? 0;
    }
}

/** `@both` Color-preserving 4-layer Promoted Elite VFX (Fresnel rim + backlit shadow/flame aura + ground ring + overhead crown). */
@registerModifier(MOD_FILE)
export class modifier_ot_ec_elite_visual extends OtHiddenModifier {
    RemoveOnDeath(): boolean {
        return true;
    }
    GetStatusEffectName(): string {
        return ELITE_VFX_CLIENT_GEN.statusFx;
    }
    StatusEffectPriority(): ModifierPriority {
        return (ELITE_VFX_CLIENT_GEN.statusFx !== "" ? 4 : 0) as ModifierPriority;
    }
    OnCreated(params?: { ring_radius?: number; r?: number; g?: number; b?: number }): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull() || !parent.IsAlive()) return;
        const defRgb = ELITE_VFX_CLIENT_GEN.vfxRgb;
        const r = params?.r !== undefined ? params.r : defRgb[0];
        const g = params?.g !== undefined ? params.g : defRgb[1];
        const b = params?.b !== undefined ? params.b : defRgb[2];
        const rawRadius = params?.ring_radius ?? 60;
        const radius = math.max(36, math.min(180, rawRadius));
        const cp1 = Vector(radius, 1, 0);
        const cp15 = Vector(r, g, b);

        const shadowAuraFx = ELITE_VFX_CLIENT_GEN.shadowAuraFx;
        if (shadowAuraFx !== "") {
            // Preserve elite_shadow_aura.vpcf's native purple shadow palette; only ground ring & overhead crest use elite_vfx_rgb.
            const pfx = ParticleManager.CreateParticle(
                shadowAuraFx,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                parent,
            );
            this.AddParticle(pfx, true, false, -1, false, false);
        }

        const groundRingFx = ELITE_VFX_CLIENT_GEN.groundRingFx;
        if (groundRingFx !== "") {
            const pfx = ParticleManager.CreateParticle(
                groundRingFx,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                parent,
            );
            ParticleManager.SetParticleControl(pfx, 1, cp1);
            ParticleManager.SetParticleControl(pfx, 15, cp15);
            this.AddParticle(pfx, true, false, -1, false, false);
        }

        const overheadCrestFx = ELITE_VFX_CLIENT_GEN.overheadCrestFx;
        if (overheadCrestFx !== "") {
            const pfx = ParticleManager.CreateParticle(
                overheadCrestFx,
                ParticleAttachment.OVERHEAD_FOLLOW,
                parent,
            );
            ParticleManager.SetParticleControl(pfx, 15, cp15);
            this.AddParticle(pfx, true, false, -1, false, true);
        }
    }
}
