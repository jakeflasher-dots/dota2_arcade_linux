import { HealCredit } from "../shared/health_credit";
import { registerModifier } from "../lib/dota_ts_adapter";
import { UnitStateSoA as S, uEntIdx } from "../core/unit_state_soa";
import type { ActBossRecoverySpec } from "../data/encounter_types";
import { OtHiddenModifier, destroyAndClearParticle } from "./ot_client_modifiers";

/** Tank only. Each telegraph consumes an attempt, including a failed heal. */
@registerModifier("modifiers/ot_boss_recovery.lua")
export class modifier_ot_boss_recovery extends OtHiddenModifier {
    private spec!: ActBossRecoverySpec;
    private healAmount?: number;
    private readonly healing = new HealCredit(this);
    private recoveryFx?: ParticleID;

    Start(spec: ActBossRecoverySpec): void {
        if (!IsServer()) return;
        this.spec = spec;
    }

    // configureBoss installs this modifier before equipment and relics.
    // Arm the recovery only at its post-equipment rebind.
    rebindHubSubscriptions(): void {
        if (!IsServer() || this.healAmount !== undefined || !this.spec) return;
        this.healAmount = this.GetParent().GetMaxHealth() * this.spec.healPct * 0.01;
        this.StartIntervalThink(this.spec.intervalSec);
    }

    OnIntervalThink(): void {
        if (!IsServer()) return;
        const boss = this.GetParent();
        const i = uEntIdx(boss);
        if (i < 0 || !boss.IsAlive()) {
            this.Destroy();
            return;
        }
        const spec = this.spec;
        const growth = spec.radius > 0;
        const pos = boss.GetAbsOrigin();
        const elapsed = this.GetElapsedTime();
        if (this.recoveryFx === undefined) {
            this.SetStackCount(this.GetStackCount() + 1);
            S.bossRecoveryX[i] = pos.x;
            S.bossRecoveryY[i] = pos.y;
            if (growth) {
                // Anchor both the healing field and its source where Treant started growing.
                const field = ParticleManager.CreateParticle(
                    "particles/units/heroes/hero_witchdoctor/witchdoctor_voodoo_restoration.vpcf",
                    ParticleAttachment.WORLDORIGIN,
                    undefined,
                );
                ParticleManager.SetParticleControl(field, 0, pos);
                ParticleManager.SetParticleControl(field, 1, Vector(spec.radius, spec.radius, spec.radius));
                ParticleManager.SetParticleControl(field, 2, pos);
                this.recoveryFx = field;
            } else {
                this.recoveryFx = ParticleManager.CreateParticle(
                    "particles/units/heroes/hero_rattletrap/clock_overclock_buff.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    boss,
                );
            }
            this.StartIntervalThink(0.1);
        }

        // Clockwerk can move during repair, but control cancels it. Treant must stay in the fixed area.
        const interrupted = !growth && (boss.IsStunned() || boss.IsSilenced() || boss.IsHexed());
        const nextAt = spec.intervalSec * this.GetStackCount();
        if (!interrupted && elapsed < nextAt + spec.delaySec) return;
        this.recoveryFx = destroyAndClearParticle(this.recoveryFx);
        const dx = pos.x - S.bossRecoveryX[i];
        const dy = pos.y - S.bossRecoveryY[i];
        const inside = !growth || dx * dx + dy * dy <= spec.radius * spec.radius;
        if (!interrupted && inside && !boss.IsOutOfGame()) {
            this.healing.heal(boss, this.healAmount!, undefined);
        }
        if (this.GetStackCount() >= spec.uses) {
            this.Destroy();
        } else {
            this.StartIntervalThink(math.max(0.1, nextAt + spec.intervalSec - elapsed));
        }
    }

    OnDestroy(): void {
        if (IsServer()) this.recoveryFx = destroyAndClearParticle(this.recoveryFx);
    }
}

export function startBossRecovery(boss: CDOTA_BaseNPC, spec: ActBossRecoverySpec | undefined): void {
    if (!IsServer() || !spec) return;
    const mod = boss.AddNewModifier(boss, undefined, modifier_ot_boss_recovery.name, {}) as
        modifier_ot_boss_recovery | undefined;
    if (mod && !mod.IsNull()) mod.Start(spec);
}
