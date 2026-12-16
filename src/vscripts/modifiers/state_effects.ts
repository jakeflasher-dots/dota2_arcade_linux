/**
 * Client+server-safe visible state buffs/debuffs, calibration defense modifier,
 * owner-filtered recovery state-change observer, and inert parking modifier.
 */

import { installExtendInstanceCycleGuard } from "../core/reload_guard";
import { getLabRuntimeHooks, uEntIdx } from "../core/unit_state_soa";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import { SL_MODIFIER_NAMES } from "../shared/display_types";
import { SL_COMBAT } from "../shared/tuning_generated";

installExtendInstanceCycleGuard();

const FILE = "modifiers/state_effects.lua";

@registerModifier(FILE, SL_MODIFIER_NAMES.momentum)
export class modifier_sl_momentum extends BaseModifier {
    IsHidden(): boolean {
        return false;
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
        return "juggernaut_blade_dance";
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.STATUS_RESISTANCE_STACKING];
    }

    GetModifierStatusResistanceStacking(): number {
        return this.GetStackCount() * SL_COMBAT.momentum.statusResistPctPerStack;
    }

    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const hooks = getLabRuntimeHooks();
        if (!parent.IsNull() && hooks !== undefined) {
            hooks.onMomentumRemoved(parent, this);
        }
    }
}

/** One refreshable percentage slow. No control state, attack cancellation or recovery interruption. */
@registerModifier(FILE, SL_MODIFIER_NAMES.deflectSlow)
export class modifier_sl_deflect_slow extends BaseModifier {
    IsHidden(): boolean { return false; }
    IsDebuff(): boolean { return true; }
    IsPurgable(): boolean { return true; }
    RemoveOnDeath(): boolean { return true; }
    GetTexture(): string { return "slardar_amplify_damage"; }

    DeclareFunctions(): ModifierFunction[] {
        return [
            ModifierFunction.ATTACKSPEED_PERCENTAGE,
            ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
            ModifierFunction.MOVESPEED_MIN_OVERRIDE,
        ];
    }

    GetModifierAttackSpeedPercentage(): number {
        return -SL_COMBAT.defense.deflectSlowPct;
    }

    GetModifierMoveSpeedBonus_Percentage(): number {
        return -SL_COMBAT.defense.deflectSlowPct;
    }

    GetModifierMoveSpeed_MinOverride(): number {
        // Allow this debuff's percentage to take the target below the native movement floor.
        return SL_COMBAT.units.moveSpeed * SL_COMBAT.defense.deflectSpeedMultiplier;
    }

    OnDestroy(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        const hooks = getLabRuntimeHooks();
        if (!parent.IsNull() && hooks) hooks.onDeflectSlowRemoved(parent, this);
    }
}

@registerModifier(FILE, SL_MODIFIER_NAMES.stun)
export class modifier_sl_stun extends BaseModifier {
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
        return true;
    }

    RemoveOnDeath(): boolean {
        return true;
    }

    GetTexture(): string {
        return "sven_storm_bolt";
    }

    CheckState(): Partial<Record<ModifierState, boolean>> {
        return {
            [ModifierState.STUNNED]: true,
        };
    }

    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const hooks = getLabRuntimeHooks();
        if (!parent.IsNull() && hooks !== undefined) {
            hooks.onControlApplied(parent, "hard", SL_MODIFIER_NAMES.stun);
        }
    }

    OnRefresh(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const hooks = getLabRuntimeHooks();
        if (!parent.IsNull() && hooks !== undefined) {
            hooks.onControlApplied(parent, "hard", SL_MODIFIER_NAMES.stun);
        }
    }

    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const hooks = getLabRuntimeHooks();
        if (!parent.IsNull() && hooks !== undefined) {
            hooks.onControlEnded(parent, "hard");
        }
    }
}

@registerModifier(FILE, SL_MODIFIER_NAMES.silence)
export class modifier_sl_silence extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }

    IsDebuff(): boolean {
        return true;
    }

    IsPurgable(): boolean {
        return true;
    }

    RemoveOnDeath(): boolean {
        return true;
    }

    GetTexture(): string {
        return "silencer_global_silence";
    }

    CheckState(): Partial<Record<ModifierState, boolean>> {
        return {
            [ModifierState.SILENCED]: true,
        };
    }

    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const hooks = getLabRuntimeHooks();
        if (!parent.IsNull() && hooks !== undefined) {
            hooks.onControlApplied(parent, "soft", SL_MODIFIER_NAMES.silence);
        }
    }

    OnRefresh(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const hooks = getLabRuntimeHooks();
        if (!parent.IsNull() && hooks !== undefined) {
            hooks.onControlApplied(parent, "soft", SL_MODIFIER_NAMES.silence);
        }
    }

    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        const hooks = getLabRuntimeHooks();
        if (!parent.IsNull() && hooks !== undefined) {
            hooks.onControlEnded(parent, "soft");
        }
    }
}

@registerModifier(FILE, SL_MODIFIER_NAMES.exposed)
export class modifier_sl_exposed extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }

    IsDebuff(): boolean {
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
        return "elder_titan_natural_order";
    }
}

@registerModifier(FILE, SL_MODIFIER_NAMES.recovery)
export class modifier_sl_recovery extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }

    IsDebuff(): boolean {
        return false;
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
        return "omniknight_purification";
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.ON_STATE_CHANGED];
    }

    OnStateChanged(event: ModifierUnitEvent): void {
        if (!IsServer() || event === undefined) {
            return;
        }
        const parent = this.GetParent();
        if (parent.IsNull() || event.unit !== parent) {
            return;
        }
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            hooks.onStateChanged(parent);
        }
    }
}

interface CalibrationDefenseWire {
    armor?: number;
    mr?: number;
}

@registerModifier(FILE, SL_MODIFIER_NAMES.calibrationDefenses)
export class modifier_sl_calibration_defenses extends BaseModifier {
    private calArmor = 0;
    private calMagicResistPct = 0;
    private transmitterEnabled = false;

    IsHidden(): boolean {
        return true;
    }

    IsPurgable(): boolean {
        return false;
    }

    IsPurgeException(): boolean {
        return false;
    }

    IsPermanent(): boolean {
        return true;
    }

    RemoveOnDeath(): boolean {
        return false;
    }

    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        this.transmitterEnabled = true;
        this.SetHasCustomTransmitterData(true);
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            const idx = uEntIdx(this.GetParent());
            this.calArmor = hooks.getUnitCalibrationArmor(idx);
            this.calMagicResistPct = hooks.getUnitCalibrationMagicResPct(idx);
        }
    }

    OnRefresh(): void {
        if (!IsServer()) {
            return;
        }
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            const idx = uEntIdx(this.GetParent());
            this.calArmor = hooks.getUnitCalibrationArmor(idx);
            this.calMagicResistPct = hooks.getUnitCalibrationMagicResPct(idx);
        }
        if (!this.transmitterEnabled) {
            this.transmitterEnabled = true;
            this.SetHasCustomTransmitterData(true);
        }
        if (!this.IsNull()) {
            this.SendBuffRefreshToClients();
        }
    }

    public setCalibrationDefenses(armor: number, magicResistPct: number): void {
        if (!IsServer()) {
            return;
        }
        if (this.calArmor === armor && this.calMagicResistPct === magicResistPct && this.transmitterEnabled) {
            return;
        }
        this.calArmor = armor;
        this.calMagicResistPct = magicResistPct;
        if (!this.transmitterEnabled) {
            this.transmitterEnabled = true;
            this.SetHasCustomTransmitterData(true);
        }
        if (!this.IsNull()) {
            this.SendBuffRefreshToClients();
        }
    }

    AddCustomTransmitterData(): CalibrationDefenseWire {
        return {
            armor: this.calArmor,
            mr: this.calMagicResistPct,
        };
    }

    HandleCustomTransmitterData(data: CalibrationDefenseWire): void {
        if (data === undefined) {
            return;
        }
        this.calArmor = data.armor ?? 0;
        this.calMagicResistPct = data.mr ?? 0;
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.PHYSICAL_ARMOR_BONUS, ModifierFunction.MAGICAL_RESISTANCE_BONUS];
    }

    GetModifierPhysicalArmorBonus(): number {
        return this.calArmor;
    }

    GetModifierMagicalResistanceBonus(): number {
        return this.calMagicResistPct;
    }
}

@registerModifier(FILE, SL_MODIFIER_NAMES.parkedInert)
export class modifier_sl_parked_inert extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }

    IsPurgable(): boolean {
        return false;
    }

    IsPurgeException(): boolean {
        return false;
    }

    IsPermanent(): boolean {
        return true;
    }

    RemoveOnDeath(): boolean {
        return false;
    }

    CheckState(): Partial<Record<ModifierState, boolean>> {
        return {
            [ModifierState.INVULNERABLE]: true,
            [ModifierState.OUT_OF_GAME]: true,
            [ModifierState.NO_UNIT_COLLISION]: true,
            [ModifierState.UNSELECTABLE]: true,
            [ModifierState.COMMAND_RESTRICTED]: true,
            [ModifierState.NO_HEALTH_BAR]: true,
            [ModifierState.NOT_ON_MINIMAP]: true,
            [ModifierState.DISARMED]: true,
            [ModifierState.SILENCED]: true,
            [ModifierState.MUTED]: true,
            [ModifierState.ATTACK_IMMUNE]: true,
            [ModifierState.MAGIC_IMMUNE]: true,
            [ModifierState.PASSIVES_DISABLED]: true,
        };
    }
}
