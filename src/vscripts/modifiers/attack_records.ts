/**
 * Client+server-safe hidden permanent modifier forwarding native attack record creation
 * and destruction events to the host runtime hook bridge.
 */

import { installExtendInstanceCycleGuard } from "../core/reload_guard";
import { getLabRuntimeHooks, resetUnitSoA, uEntIdx, UnitStateSoA } from "../core/unit_state_soa";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import { SL_MODIFIER_NAMES } from "../shared/display_types";

installExtendInstanceCycleGuard();

const FILE = "modifiers/attack_records.lua";

@registerModifier(FILE, SL_MODIFIER_NAMES.attackRecords)
export class modifier_sl_attack_records extends BaseModifier {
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

    DeclareFunctions(): ModifierFunction[] {
        return [
            ModifierFunction.ON_ATTACK_RECORD,
            ModifierFunction.ON_ATTACK,
            ModifierFunction.ON_ATTACK_FAIL,
            ModifierFunction.ON_ATTACK_CANCELLED,
            ModifierFunction.ON_ATTACK_RECORD_DESTROY,
        ];
    }

    OnAttackRecord(event: ModifierAttackEvent): void {
        if (!IsServer() || event === undefined || event.record === undefined || event.record < 0) {
            return;
        }
        const parent = this.GetParent();
        if (parent.IsNull() || event.attacker !== parent) {
            return;
        }
        const target = event.target;
        if (target === undefined || target.IsNull()) {
            return;
        }
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            hooks.onAttackRecord(parent, target, event.record, event.no_attack_cooldown === true);
        }
    }

    OnAttack(event: ModifierAttackEvent): void {
        if (!IsServer() || event === undefined || event.record === undefined || event.record < 0) {
            return;
        }
        const parent = this.GetParent();
        // A single target-side listener tracks only released ranged attacks.
        // An archer can die before the damage filter receives its final shot.
        if (event.target === parent) {
            const shots = UnitStateSoA.field[uEntIdx(event.attacker)]?.shots;
            if (shots) shots[event.record] = true;
            return;
        }
        if (parent.IsNull() || event.attacker !== parent) {
            return;
        }
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            hooks.onAttackReleased(parent, event.record);
        }
    }

    // These can precede the destroy event. Retirement is idempotent and removes
    // cancelled windups, including disjointed projectiles, from the live record pool.
    OnAttackFail(event: ModifierAttackEvent): void {
        this.OnAttackRecordDestroy(event);
    }

    OnAttackCancelled(event: ModifierAttackEvent): void {
        this.OnAttackRecordDestroy(event);
    }

    OnAttackRecordDestroy(event: ModifierAttackEvent): void {
        if (!IsServer() || event === undefined || event.record === undefined || event.record < 0) {
            return;
        }
        const parent = this.GetParent();
        if (parent.IsNull()) {
            return;
        }
        if (event.attacker !== parent) {
            if (UnitStateSoA.sideByEnt[parent.entindex()] !== "commander") return;
            const id = uEntIdx(event.attacker);
            const actor = UnitStateSoA.field[id];
            if (actor?.shots?.[event.record]) {
                actor.shots[event.record] = undefined;
                if (actor.dead && !actor.retainUntilCleanup && next(actor.shots)[0] === undefined) resetUnitSoA(id);
            }
            return;
        }
        const hooks = getLabRuntimeHooks();
        if (hooks !== undefined) {
            hooks.onAttackRecordDestroy(parent, event.record);
        }
    }
}
