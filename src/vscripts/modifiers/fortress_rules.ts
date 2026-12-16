/**
 * Client+server-safe modifiers for Stage 2 · Twin-Heart Last-Hit Fortress.
 * Registered in both Server (`addon_game_mode.ts`) and Client (`addon_game_mode_client.ts`) VMs
 * so `SPECIALLY_DENIABLE` (100%-HP allied denies) and Heart/Tower wards evaluate natively client-side.
 */

import { installExtendInstanceCycleGuard } from "../core/reload_guard";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";

installExtendInstanceCycleGuard();

const FILE = "modifiers/fortress_rules.lua";

export const FORTRESS_MODIFIER_NAMES = {
    allyDeniable: "modifier_sl_ally_deniable",
    heartWard: "modifier_sl_heart_ward",
    towerWard: "modifier_sl_tower_ward",
    spawnHaste: "modifier_sl_spawn_haste",
} as const;

@registerModifier(FILE, FORTRESS_MODIFIER_NAMES.allyDeniable)
export class modifier_sl_ally_deniable extends BaseModifier {
    IsHidden(): boolean {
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

    CheckState(): Partial<Record<ModifierState, boolean>> {
        return {
            [ModifierState.SPECIALLY_DENIABLE]: true,
        };
    }
}

@registerModifier(FILE, FORTRESS_MODIFIER_NAMES.heartWard)
export class modifier_sl_heart_ward extends BaseModifier {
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
            [ModifierState.ATTACK_IMMUNE]: true,
            [ModifierState.MAGIC_IMMUNE]: true,
            [ModifierState.LOW_ATTACK_PRIORITY]: true,
        };
    }
}

@registerModifier(FILE, FORTRESS_MODIFIER_NAMES.towerWard)
export class modifier_sl_tower_ward extends BaseModifier {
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
        };
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.ON_ATTACK_START];
    }

    OnAttackStart(event: ModifierAttackEvent): void {
        if (!IsServer() || event === undefined || event.attacker !== this.GetParent()) {
            return;
        }
        const parent = this.GetParent();
        if (!parent.IsNull()) {
            parent.StartGesture(GameActivity.DOTA_CUSTOM_TOWER_ATTACK);
        }
    }
}

@registerModifier(FILE, FORTRESS_MODIFIER_NAMES.spawnHaste)
export class modifier_sl_spawn_haste extends BaseModifier {
    IsHidden(): boolean {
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

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.MOVESPEED_ABSOLUTE];
    }

    GetModifierMoveSpeed_Absolute(): number {
        const stacks = this.GetStackCount();
        return stacks > 0 ? stacks : 480;
    }
}
