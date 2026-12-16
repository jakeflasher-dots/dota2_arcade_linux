/** Native swings drive presentation. This layer has no access to orders, RNG or defense outcomes. */
import { reloadable } from "../lib/tstl-utils";
import { SL_COMBAT, SL_PRESENTATION } from "../shared/tuning_generated";
import type { SlPresentationEngine } from "./presentation";

const foley = SL_PRESENTATION.budgets;

export interface ExchangeHost {
    readonly presentation: SlPresentationEngine;
    getSettings(): SlSettingsState;
}

@reloadable
export class BladeExchange {
    private generation = 0;
    private swing: Record<SlSide, number> = { commander: -1, enemy: -1 };

    constructor(private host: ExchangeHost) {}

    cancel(): void {
        this.generation++;
        this.swing.commander = this.swing.enemy = -1;
        const mode = GameRules.GetGameModeEntity();
        for (const key of ["SlCutcommander", "SlCutenemy"]) {
            mode.SetContextThink(key, undefined, -1);
        }
        this.host.presentation.stopCourt();
    }

    public start(commander: CDOTA_BaseNPC, enemy: CDOTA_BaseNPC): void {
        const settings = this.host.getSettings();
        this.host.presentation.startCourt(commander);
        if (settings.calibrationHold === 1) return;
        if (settings.commander.form === "melee") this.host.presentation.step(commander, enemy);
        if (settings.enemy.form === "melee") this.host.presentation.drawBlade(enemy, commander);
    }

    public open(side: SlSide, record: number, unit: CDOTA_BaseNPC, target: CDOTA_BaseNPC): void {
        const profile = this.host.getSettings()[side];
        const interval = profile.secondsPerAttack;
        // No scheduling at high speed. Per-impact cues use their own independent minimum gaps.
        if (profile.form !== "melee" || interval < foley.windupMinGapSec) return;
        const now = GameRules.GetGameTime();
        const windup = interval * (SL_COMBAT.units.attackAnimationPoint / SL_COMBAT.units.baseAttackTime);
        this.swing[side] = record;
        if (windup <= foley.swingLeadSec) {
            this.host.presentation.swing(side, unit, target, now);
            return;
        }
        const generation = this.generation;
        GameRules.GetGameModeEntity().SetContextThink("SlCut" + side, () => {
            if (this.generation === generation && this.swing[side] === record &&
                !unit.IsNull() && unit.IsAlive() && !unit.IsStunned() && !target.IsNull() && target.IsAlive()) {
                this.host.presentation.swing(side, unit, target, GameRules.GetGameTime());
            }
            return undefined;
        }, windup - foley.swingLeadSec);
    }

    public retire(side: SlSide, record: number): void {
        if (this.swing[side] === record) this.swing[side] = -1;
    }
}
