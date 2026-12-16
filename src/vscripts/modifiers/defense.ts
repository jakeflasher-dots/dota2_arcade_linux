/**
 * Client+server-safe hidden permanent defense and attack-speed modifier.
 * Server delegates incoming attack damage percentage to the host runtime hook bridge;
 * client always returns 0 for incoming damage percentage and reads transmitted attack speed delta.
 */

import { installExtendInstanceCycleGuard } from "../core/reload_guard";
import { getLabRuntimeHooks, uEntIdx } from "../core/unit_state_soa";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import { SL_MODIFIER_NAMES } from "../shared/display_types";

installExtendInstanceCycleGuard();

const FILE = "modifiers/defense.lua";

interface DefenseTransmitterData {
    asd?: number;
}

@registerModifier(FILE, SL_MODIFIER_NAMES.defense)
export class modifier_sl_defense extends BaseModifier {
    private attackSpeedDelta = 0;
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
            this.attackSpeedDelta = hooks.getUnitAttackSpeedDelta(uEntIdx(this.GetParent()));
        }
    }

    OnRefresh(): void {
        if (!IsServer()) {
            return;
        }
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            this.attackSpeedDelta = hooks.getUnitAttackSpeedDelta(uEntIdx(this.GetParent()));
        }
        if (!this.transmitterEnabled) {
            this.transmitterEnabled = true;
            this.SetHasCustomTransmitterData(true);
        }
        if (!this.IsNull()) {
            this.SendBuffRefreshToClients();
        }
    }

    public setAttackSpeedDelta(delta: number): void {
        if (!IsServer()) {
            return;
        }
        if (this.attackSpeedDelta === delta && this.transmitterEnabled) {
            return;
        }
        this.attackSpeedDelta = delta;
        if (!this.transmitterEnabled) {
            this.transmitterEnabled = true;
            this.SetHasCustomTransmitterData(true);
        }
        if (!this.IsNull()) {
            this.SendBuffRefreshToClients();
        }
    }

    public syncAttackSpeed(): void {
        if (!IsServer()) {
            return;
        }
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            this.setAttackSpeedDelta(hooks.getUnitAttackSpeedDelta(uEntIdx(this.GetParent())));
        }
    }

    AddCustomTransmitterData(): DefenseTransmitterData {
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            this.attackSpeedDelta = hooks.getUnitAttackSpeedDelta(uEntIdx(this.GetParent()));
        }
        return { asd: this.attackSpeedDelta };
    }

    HandleCustomTransmitterData(data: DefenseTransmitterData): void {
        if (data === undefined) {
            return;
        }
        this.attackSpeedDelta = data.asd ?? 0;
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE, ModifierFunction.ATTACKSPEED_BONUS_CONSTANT];
    }

    GetModifierAttackSpeedBonus_Constant(): number {
        if (IsServer()) {
            const hooks = getLabRuntimeHooks();
            if (hooks !== undefined) {
                return hooks.getUnitAttackSpeedDelta(uEntIdx(this.GetParent()));
            }
        }
        return this.attackSpeedDelta;
    }

    GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent): number {
        if (!IsServer() || event === undefined) {
            return 0;
        }
        const defender = this.GetParent();
        if (defender.IsNull()) {
            return 0;
        }
        const attacker = event.attacker;
        if (attacker === undefined || attacker.IsNull()) {
            return 0;
        }
        const hooks = getLabRuntimeHooks();
        if (hooks === undefined) {
            return 0;
        }
        return hooks.onDefenderIncomingDamagePct(
            defender,
            attacker,
            event.record ?? -1,
            event.damage_category ?? -1,
            event.damage ?? 0,
            event.original_damage ?? 0,
            event.damage_flags ?? 0,
        );
    }
}
