import { BALANCE } from "../data/balance_generated";
import * as ItemAmbientVfx from "../items/item_ambient_vfx";
import * as Tw from "../items/ot_timewarped_common";
import { reloadable } from "../lib/tstl-utils";
import { CUSTOM_ITEM_POTENCY_CFG_GEN } from "../shared/item_potency_specials_shared";
import { getRuntimeHost, isCombatActive } from "./combat_runtime_host";
import { clearUnitDamageCarry, uEntIdx } from "./unit_state_soa";

const TUNING = BALANCE.combat.aegis;
const PASSIVE = "modifier_ot_commander_aegis";
const PROTECTION = "modifier_ot_commander_rebirth";

function protectionDuration(hero: CDOTA_BaseNPC_Hero, charges: number): number {
    const [equip, stats] = Tw.resolveStrongIllusionPotencyFracs(hero, hero);
    const enabled = CUSTOM_ITEM_POTENCY_CFG_GEN.enabled;
    const durationScale = enabled ? 1 + equip + TUNING.protectionAttrShare * stats : 1;
    const bonusScale = enabled ? math.min(1 + equip, TUNING.protectionBonusMultiplierCap) : 1;
    const base = math.min(TUNING.protectionSecondsCap, TUNING.protectionSeconds * durationScale);
    const bonus = math.min(TUNING.protectionCapPct, TUNING.protectionPerChargePct * charges);
    return base * (1 + bonus * bonusScale * 0.01);
}

/** Run progress belongs to the player. The permanent modifier only displays
 * the count, so replacing the hero or refreshing equipment cannot mint lives. */
@reloadable
export class CommanderAegis {
    public charges = TUNING.startingCharges;
    public lastSettledRound = 0;
    public lastSpendRound = 0;
    public gameOver = false;
    private reviving = false;
    private stateDirtyMask = 1;

    public setStateDirtyMask(mask: number): void {
        this.stateDirtyMask = mask;
    }

    public reset(): void {
        this.charges = TUNING.startingCharges;
        this.lastSettledRound = 0;
        this.lastSpendRound = 0;
        this.gameOver = false;
        this.reviving = false;
    }

    public bind(heroOverride?: CDOTA_BaseNPC_Hero): void {
        const hero = heroOverride ?? getRuntimeHost()?.getCommander();
        if (!hero || hero.IsNull()) return;
        const display = hero.FindModifierByName(PASSIVE) ?? hero.AddNewModifier(hero, undefined, PASSIVE, {});
        if (display && !display.IsNull() && display.GetStackCount() !== this.charges) {
            display.SetStackCount(this.charges);
        }
    }

    public settle(cleared: boolean, roundOverride?: number): void {
        const host = getRuntimeHost();
        const round = roundOverride ?? host?.getRound() ?? 0;
        if (this.gameOver || round <= this.lastSettledRound) return;
        this.lastSettledRound = round;
        if (!cleared || this.lastSpendRound === round || TUNING.cleanRoundCharges === 0) return;
        this.charges += TUNING.cleanRoundCharges;
        this.bind();
        host?.markNetDirty(this.stateDirtyMask);
    }

    /** Called after native saves and Ash. A normal lethal packet is cancelled
     * in place. Direct engine deaths need the same charge and an actual respawn. */
    public tryRevive(victim: CDOTA_BaseNPC): boolean {
        const host = getRuntimeHost();
        const hero = host?.getCommander();
        if (!hero || hero !== victim || hero.IsNull() || this.gameOver || !isCombatActive()) return false;
        if (this.reviving || (hero.IsAlive() && hero.HasModifier(PROTECTION))) return true;
        if (this.charges <= 0) return false;

        this.reviving = true;
        const before = this.charges;
        this.charges--;
        this.lastSpendRound = host?.getRound() ?? 0;
        if (!hero.IsAlive()) {
            const origin = hero.GetAbsOrigin();
            hero.SetRespawnsDisabled(false);
            hero.RespawnHero(false, false);
            FindClearSpaceForUnit(hero, origin, true);
            ItemAmbientVfx.suspendUnitItemAmbientVfxOnDeath(uEntIdx(hero), hero, false, false);
            Tw.notifyUnitItemAmbientVfx(hero);
        }
        this.bind(hero);
        const duration = protectionDuration(hero, before);
        hero.Purge(false, true, false, true, true);
        if (duration > 0) hero.AddNewModifier(hero, undefined, PROTECTION, { duration });
        clearUnitDamageCarry(uEntIdx(hero));
        hero.SetHealth(hero.GetMaxHealth());
        hero.SetMana(hero.GetMaxMana());
        this.reviving = false;
        host?.markNetDirty(this.stateDirtyMask);
        Tw.emitItemSound("Aegis.Expire", hero);
        const fx = ParticleManager.CreateParticle(
            "particles/econ/items/wraith_king/wraith_king_arcana/wk_arc_reincarn.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            hero,
        );
        Tw.destroyTimedParticle(fx, duration + 0.5);
        return true;
    }

    /** Only an otherwise final death can end the run. A zero balance is playable. */
    public onUnsavedDeath(victim: CDOTA_BaseNPC): boolean {
        const host = getRuntimeHost();
        if (victim !== host?.getCommander() || !isCombatActive()) return false;
        if (this.tryRevive(victim)) return true;
        this.gameOver = true;
        host?.markNetDirty(this.stateDirtyMask);
        return false;
    }
}
