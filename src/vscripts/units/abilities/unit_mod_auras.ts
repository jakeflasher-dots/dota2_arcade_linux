import { BaseModifier, registerModifier } from "../../lib/dota_ts_adapter";
import type { UnitEventHub as UnitEventHubType } from "../combat_event_hub";
import {
    EMPTY_MODIFIER_STATE,
    UnitHiddenPassiveModifier,
    findUnitAllies,
    findUnitEnemies,
    getUnitAbilitySpec,
    isPeaceOrStandbyUnit,
    resolveModAbName,
    svMod,
} from "./unit_mod_common";

function srvRequire<T>(modName: string): T {
    return require(modName) as T;
}

const UnitEventHub = (
    typeof IsServer === "function" && IsServer()
        ? srvRequire<{ UnitEventHub: typeof UnitEventHubType }>("units.combat_event_hub").UnitEventHub
        : undefined
) as typeof UnitEventHubType;

/** Boss-active shield pulse, chrono freeze and orbiting sword array modifiers (`units/abilities/unit_mod_auras.ts`). */
const MOD_FILE = "units/abilities/unit_mod_auras.lua";

let swordArrayFuncs: ModifierFunction[] | undefined;
let chronoFreezeStates: Partial<Record<ModifierState, boolean>> | undefined;

@registerModifier(MOD_FILE, "mod_ot_u_guardian_bubble_aura")
export class mod_ot_u_guardian_bubble_aura extends UnitHiddenPassiveModifier {
    private cachedRadius = 750;
    private barrierHp = 0;
    private pulseSec = 5.0;
    private cached = false;

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.cachedRadius = svMod(this, "radius", 750);
        this.barrierHp = svMod(this, "barrier_hp");
        this.pulseSec = math.max(2.0, svMod(this, "pulse_sec", 5.0));
        this.cached = nm !== "";
    }

    OnCreated(): void {
        this.syncCache();
        if (IsServer()) {
            this.StartIntervalThink(this.pulseSec);
        }
    }
    OnRefresh(): void {
        this.syncCache();
        if (IsServer()) {
            this.StartIntervalThink(this.pulseSec);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const u = this.GetParent();
        const ab = this.GetAbility();
        if (u === undefined || u.IsNull() || !UnitEventHub.isUnitInActiveCombat(u) || ab === undefined || ab.IsNull()) {
            return;
        }
        const lv = !u.IsRealHero() ? u.GetLevel() : 1;
        const lvScale = lv > 1 ? 1.0 + 0.08 * (lv - 1) : 1.0;
        const scaledBarrier = this.barrierHp * lvScale;
        const allies = findUnitAllies(u, u.GetAbsOrigin(), this.cachedRadius);
        for (let i = 0; i < allies.length; i++) {
            const ally = allies[i];
            if (ally !== u && !isPeaceOrStandbyUnit(ally)) {
                UnitEventHub.addShield(ally, scaledBarrier, ab);
            }
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_chrono_freeze")
export class mod_ot_u_chrono_freeze extends BaseModifier {
    IsDebuff(): boolean {
        return true;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (chronoFreezeStates ??= {
            [ModifierState.STUNNED]: true,
            [ModifierState.FROZEN]: true,
        });
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_sword_array_buff")
export class mod_ot_u_sword_array_buff extends BaseModifier {
    abName?: string;
    private cached = false;
    private radius = 360;
    private tickDmg = 0;
    private injuryPerTick = 0;
    private drPct = 0;
    private cachedFx?: string;
    private cachedCp15?: readonly [number, number, number];

    private syncCache(): void {
        const nm = resolveModAbName(this);
        this.radius = svMod(this, "radius", 360);
        this.tickDmg = svMod(this, "tick_dmg");
        this.injuryPerTick = svMod(this, "injury_per_tick");
        this.drPct = svMod(this, "dr_pct", 0);
        const m = getUnitAbilitySpec(nm);
        this.cachedFx = m?.fx;
        this.cachedCp15 = m?.cp15;
        this.cached = nm !== "";
    }

    IsDebuff(): boolean {
        return false;
    }
    OnCreated(): void {
        this.syncCache();
        if (IsServer()) {
            this.StartIntervalThink(0.5);
        }
    }
    OnRefresh(): void {
        if (!this.cached) this.syncCache();
    }
    DeclareFunctions(): ModifierFunction[] {
        return (swordArrayFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
    }
    GetModifierIncomingDamage_Percentage(): number {
        if (!this.cached) this.syncCache();
        return -math.max(0, this.drPct);
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const u = this.GetParent();
        const ab = this.GetAbility();
        if (u === undefined || u.IsNull() || !UnitEventHub.isUnitInActiveCombat(u) || ab === undefined || ab.IsNull()) {
            return;
        }
        const rad = this.radius;
        const tdmg = this.tickDmg;
        const inj = this.injuryPerTick;
        const enemies = findUnitEnemies(u, u.GetAbsOrigin(), rad);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            UnitEventHub.dealSafeDamage(u, e, ab, tdmg, DamageTypes.MAGICAL);
            UnitEventHub.addInjury(u, e, inj, ab);
        }
        if (this.cachedFx !== undefined) {
            UnitEventHub.playTintedFX(
                this.cachedFx,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                u,
                u.GetAbsOrigin(),
                this.cachedCp15,
                rad,
            );
        }
    }
}
