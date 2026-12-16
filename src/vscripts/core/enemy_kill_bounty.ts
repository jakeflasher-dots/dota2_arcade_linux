/**
 * Enemy Kill Gold Bounty Engine (`core/enemy_kill_bounty.ts`):
 *  - Explicit spawn-site tier stamping persisted on `globalThis.__otKillBountyStampState`
 *    so `script_reload` mid-combat preserves active stamps while blocking all summons/splits/clones.
 *  - One-shot handle-verified stamp consumption with defense-in-depth victim filters and strict
 *    `GOODGUYS` kill attribution (excluding `ForceKill(false)`, suicides, denies, and Mirage duels).
 *  - Direct whole vanilla gold credit via `CombatRuntimeHost`, Pirate Hat relic bonus hook, and
 *    3-tier VPK-verified gold overhead alerts, magnetic/Midas coin VFX, and combo SFX.
 */

import { BALANCE } from "../data/balance_generated";
import { reloadable } from "../lib/tstl-utils";
import { setPfxControlEntHitloc } from "../modifiers/particle_bindings";
import { UnitEventHub } from "../units/combat_event_hub";
import { getRuntimeHost } from "./combat_runtime_host";
import { showAmount } from "./overhead_amount";
import { SeededRng } from "./seeded_rng";
import {
    UnitFlag,
    UnitFlag2,
    UnitStateSoA,
    hasEntFlag,
    hasUnitFlag,
    hasUnitFlag2,
    isEngineManagedHelperUnit,
    uEntIdx,
} from "./unit_state_soa";

export const enum KillBountyTier {
    NONE = 0,
    CREEP = 1,
    HERO = 2,
    EB = 3,
}

interface KillBountyStampState {
    tierByIdx: Record<number, number | undefined>;
    entByIdx: Record<number, CDOTA_BaseNPC | undefined>;
    customGoldByIdx: Record<number, number | undefined>;
    creepGoldPaidThisRound: number;
    pirateCreeps: number;
    pirateLeader: boolean;
}

const FX_LASTHIT_COINS = "particles/generic_gameplay/lasthit_coins.vpcf";
const FX_LASTHIT_COINS_LOCAL = "particles/generic_gameplay/lasthit_coins_local.vpcf";
const FX_ELITE_BOUNCE_COINS =
    "particles/econ/items/alchemist/alchemist_midas_knuckles/alch_knuckles_lasthit_coins.vpcf";
const FX_BOSS_MIDAS = "particles/econ/items/alchemist/alchemist_midas_knuckles/alch_hand_of_midas.vpcf";

const CREEP_COIN_SOUNDS: readonly string[] = [
    "tip.base.muerta2023",
    "tip.escalating2.muerta2023",
    "tip.escalating3.muerta2023",
    "tip.escalating4.muerta2023",
    "tip.escalating5.muerta2023",
];

const BLOCKED_BOUNTY_UNIT_FLAGS =
    UnitFlag.BANISHED |
    UnitFlag.PERSISTENT |
    UnitFlag.IS_COMMANDER |
    UnitFlag.OMG_PROXY |
    UnitFlag.COSMETIC_PROP;

const BLOCKED_BOUNTY_UNIT_FLAGS2 = UnitFlag2.STRONG_ILLUSION;

function getStampState(): KillBountyStampState {
    const g = globalThis as unknown as { __otKillBountyStampState?: KillBountyStampState };
    if (g.__otKillBountyStampState === undefined) {
        g.__otKillBountyStampState = {
            tierByIdx: {},
            entByIdx: {},
            customGoldByIdx: {},
            creepGoldPaidThisRound: 0,
            pirateCreeps: 0,
            pirateLeader: false,
        };
    } else {
        g.__otKillBountyStampState.customGoldByIdx ??= {};
        g.__otKillBountyStampState.creepGoldPaidThisRound ??= 0;
        g.__otKillBountyStampState.pirateCreeps ??= 0;
        g.__otKillBountyStampState.pirateLeader ??= false;
    }
    return g.__otKillBountyStampState;
}

export function registerEnemyKillBountyTarget(
    unit: CDOTA_BaseNPC | undefined,
    tier: KillBountyTier,
    customGold?: number,
): void {
    if (unit === undefined || unit.IsNull() || tier <= KillBountyTier.NONE) {
        return;
    }
    const eIdx = uEntIdx(unit);
    if (eIdx <= 0) {
        return;
    }
    const st = getStampState();
    st.tierByIdx[eIdx] = tier;
    st.entByIdx[eIdx] = unit;
    st.customGoldByIdx[eIdx] = customGold !== undefined && customGold >= 0 ? customGold : undefined;
}

export function clearEnemyKillBountyRegistry(): void {
    const st = getStampState();
    st.tierByIdx = {};
    st.entByIdx = {};
    st.customGoldByIdx = {};
    st.creepGoldPaidThisRound = 0;
    st.pirateCreeps = 0;
    st.pirateLeader = false;
}

function spawnMagnetCoinsToCommander(deadPos: Vector, cmd: CDOTA_BaseNPC | undefined): void {
    if (cmd !== undefined) {
        const fx = ParticleManager.CreateParticle(
            FX_LASTHIT_COINS_LOCAL,
            ParticleAttachment.WORLDORIGIN,
            undefined,
        );
        ParticleManager.SetParticleControl(fx, 1, deadPos);
        setPfxControlEntHitloc(fx, 2, cmd);
        ParticleManager.ReleaseParticleIndex(fx);
        return;
    }
    const fx = ParticleManager.CreateParticle(FX_LASTHIT_COINS, ParticleAttachment.WORLDORIGIN, undefined);
    ParticleManager.SetParticleControl(fx, 1, deadPos);
    ParticleManager.ReleaseParticleIndex(fx);
}

function spawnEliteBounceCoins(deadPos: Vector): void {
    const fx = ParticleManager.CreateParticle(FX_ELITE_BOUNCE_COINS, ParticleAttachment.WORLDORIGIN, undefined);
    ParticleManager.SetParticleControl(fx, 1, deadPos);
    ParticleManager.SetParticleControl(fx, 3, deadPos);
    ParticleManager.ReleaseParticleIndex(fx);
}

function isDisqualifiedBountyVictim(killed: CDOTA_BaseNPC, eIdx: number): boolean {
    if (killed.GetTeamNumber() === DotaTeam.GOODGUYS) {
        return true;
    }
    const isEnemyCmHero =
        killed.GetTeamNumber() === DotaTeam.BADGUYS && hasUnitFlag2(eIdx, UnitFlag2.ENEMY_CM_HERO);
    if (
        killed.IsSummoned() ||
        killed.IsIllusion() ||
        killed.IsClone() ||
        killed.IsTempestDouble() ||
        (killed.IsRealHero() && !isEnemyCmHero) ||
        killed.IsOther() ||
        killed.IsBuilding() ||
        killed.IsTower() ||
        killed.IsCourier()
    ) {
        return true;
    }
    if (
        isEngineManagedHelperUnit(killed, true) ||
        hasUnitFlag(eIdx, BLOCKED_BOUNTY_UNIT_FLAGS) ||
        hasUnitFlag2(eIdx, BLOCKED_BOUNTY_UNIT_FLAGS2) ||
        (UnitStateSoA.noDrawMask[eIdx] ?? 0) !== 0
    ) {
        return true;
    }
    return (
        killed.HasModifier("modifier_ot_mutator_phantom_visual") ||
        killed.HasModifier("modifier_ot_mutator_stand_state") ||
        killed.HasModifier("modifier_ot_mirror_tether")
    );
}

export function hasPlayerMadnessDebuff(unit: CDOTA_BaseNPC | undefined): boolean {
    if (unit === undefined || unit.IsNull()) return false;
    const madMod =
        unit.FindModifierByName("modifier_bex_madness_debuff") ??
        unit.FindModifierByName("modifier_ot_bex_madness_debuff");
    if (madMod === undefined || madMod.IsNull()) return false;
    const caster = madMod.GetCaster();
    return caster !== undefined && !caster.IsNull() && caster.GetTeamNumber() === DotaTeam.GOODGUYS;
}

function hasPlayerStaticBackfireDebuff(unit: CDOTA_BaseNPC | undefined): boolean {
    if (unit === undefined || unit.IsNull()) return false;
    const bfMod = unit.FindModifierByName("modifier_ot_static_backfire_stun");
    if (bfMod === undefined || bfMod.IsNull()) return false;
    const caster = bfMod.GetCaster();
    return caster !== undefined && !caster.IsNull() && caster.GetTeamNumber() === DotaTeam.GOODGUYS;
}

export function isPlayerAttributedKill(ev: EntityKilledEvent, killedIdx: number, killed: CDOTA_BaseNPC): boolean {
    const atkIdx = (ev.entindex_attacker as number | undefined) ?? 0;
    if (atkIdx > 0 && atkIdx !== killedIdx) {
        const atkEnt = EntIndexToHScript(ev.entindex_attacker!) as CDOTA_BaseNPC | undefined;
        if (atkEnt !== undefined && !atkEnt.IsNull()) {
            if (
                atkEnt.GetTeamNumber() === DotaTeam.GOODGUYS ||
                hasPlayerMadnessDebuff(atkEnt) ||
                hasPlayerStaticBackfireDebuff(atkEnt)
            ) {
                return true;
            }
        }
    }
    const infIdx = (ev.entindex_inflictor as number | undefined) ?? 0;
    if (infIdx > 0) {
        const inf = EntIndexToHScript(ev.entindex_inflictor!) as CDOTABaseAbility | undefined;
        if (inf !== undefined && !inf.IsNull()) {
            if (atkIdx === killedIdx && inf.GetAbilityName() === "ot_u_04_wraith_soul_ascension_passive") {
                return true;
            }
            const caster = inf.GetCaster();
            if (caster !== undefined && !caster.IsNull() && caster.GetTeamNumber() === DotaTeam.GOODGUYS) {
                return true;
            }
        }
    }
    if (hasPlayerMadnessDebuff(killed) || hasPlayerStaticBackfireDebuff(killed)) {
        return true;
    }
    return false;
}

@reloadable
export class EnemyKillBountyTracker {
    private readonly rng = new SeededRng(1);
    private creepWindowStartAt = -100;
    private creepPopupCount = 0;
    private readonly coinOrigins: Vector[] = [];
    private lastCreepCoinSfxAt = -100;
    private creepCoinComboStep = 0;
    private lastHeroCoinSfxAt = -100;

    public Reseed(seed: number): void {
        this.rng.reseed(seed);
        (globalThis as unknown as { __otMidasGoldCap?: unknown }).__otMidasGoldCap = undefined;
        clearEnemyKillBountyRegistry();
    }

    public BeginCombatEncounter(): void {
        const st = getStampState();
        st.creepGoldPaidThisRound = 0;
        st.pirateCreeps = 0;
        st.pirateLeader = false;
    }

    public OnEntityKilled(ev: EntityKilledEvent, killed: CDOTA_BaseNPC, capturedPlayerCredit?: boolean): void {
        const host = getRuntimeHost();
        if (host === undefined || !host.isCombatActive() || host.isMirageDuelActive()) {
            return;
        }

        const eIdx = uEntIdx(killed);
        if (eIdx <= 0) {
            return;
        }
        const st = getStampState();
        const tier = st.tierByIdx[eIdx];
        if (
            (tier !== KillBountyTier.CREEP && tier !== KillBountyTier.HERO && tier !== KillBountyTier.EB) ||
            st.entByIdx[eIdx] !== killed
        ) {
            return;
        }
        const customGold = st.customGoldByIdx[eIdx];
        // Immediately consume handle-verified stamp so no entity can ever pay twice.
        st.tierByIdx[eIdx] = undefined;
        st.entByIdx[eIdx] = undefined;
        st.customGoldByIdx[eIdx] = undefined;

        if (isDisqualifiedBountyVictim(killed, eIdx)) {
            return;
        }
        if (!(capturedPlayerCredit ?? isPlayerAttributedKill(ev, eIdx, killed))) {
            return;
        }

        const econ = BALANCE.economy;
        let bounty = 0;
        if (customGold !== undefined) {
            bounty = math.max(0, math.floor(customGold));
        } else if (tier === KillBountyTier.CREEP) {
            const remainingCap = econ.killBountyCreepCapBase - st.creepGoldPaidThisRound;
            if (remainingCap > 0) {
                bounty = this.rng.nextInt(econ.killBountyCreepMin, econ.killBountyCreepMax);
                if (bounty > remainingCap) {
                    bounty = remainingCap;
                }
                if (bounty > 0) {
                    st.creepGoldPaidThisRound += bounty;
                }
            }
        } else if (tier === KillBountyTier.HERO) {
            bounty = this.rng.nextInt(econ.killBountyHeroMin, econ.killBountyHeroMax);
        } else {
            bounty = econ.killBountyEbFixed;
        }

        const owner = host.getCommander();
        if (owner !== undefined && !owner.IsNull()) {
            const hat = owner.FindModifierByName("modifier_ot_relic_pirate_hat") as
                | (CDOTA_Buff & { onBounty(creep: boolean, paid: number, leader: boolean): number })
                | undefined;
            if (hat !== undefined && !hat.IsNull()) {
                const creep = tier === KillBountyTier.CREEP;
                const extra = hat.onBounty(creep, st.pirateCreeps, st.pirateLeader);
                if (extra >= 0) {
                    if (creep) st.pirateCreeps++;
                    else st.pirateLeader = true;
                    if (extra > 0) bounty += extra;
                }
            }
        }
        if (bounty <= 0) {
            return;
        }

        host.grantGold(bounty, "kill_bounty");

        const now = GameRules.GetGameTime();
        const deadPos = killed.GetAbsOrigin();
        const cmd =
            host.isCommanderReady() &&
            owner !== undefined &&
            !owner.IsNull() &&
            owner.IsAlive() &&
            !hasEntFlag(owner, UnitFlag.BANISHED)
                ? owner
                : undefined;

        if (tier === KillBountyTier.CREEP) {
            if (now - this.creepWindowStartAt >= 0.08) {
                this.creepWindowStartAt = now;
                this.creepPopupCount = 0;
                this.coinOrigins.length = 0;
            }
            if (this.creepPopupCount < 6) {
                this.creepPopupCount += 1;
                showAmount(killed, "gold", bounty);
            }
            const origins = this.coinOrigins;
            let nearby = origins.length >= 3;
            for (let i = 0; i < origins.length && !nearby; i++) {
                const dx = deadPos.x - origins[i].x;
                const dy = deadPos.y - origins[i].y;
                nearby = dx * dx + dy * dy < 220 * 220;
            }
            if (!nearby && UnitEventHub.canSpawnFX()) {
                origins.push(deadPos);
                spawnMagnetCoinsToCommander(deadPos, cmd);
            }
            if (now - this.lastCreepCoinSfxAt >= 0.07) {
                if (now - this.lastCreepCoinSfxAt > 0.65) {
                    this.creepCoinComboStep = 0;
                } else {
                    this.creepCoinComboStep = math.min(4, this.creepCoinComboStep + 1);
                }
                this.lastCreepCoinSfxAt = now;
                EmitGlobalSound(CREEP_COIN_SOUNDS[this.creepCoinComboStep]);
            }
            return;
        }

        if (tier === KillBountyTier.HERO) {
            showAmount(killed, "gold", bounty);
            spawnEliteBounceCoins(deadPos);
            spawnMagnetCoinsToCommander(deadPos, cmd);
            if (now - this.lastHeroCoinSfxAt >= 0.06) {
                this.lastHeroCoinSfxAt = now;
                EmitGlobalSound("General.CoinsBig");
            }
            return;
        }

        // Tier 3 (`EB`, Boss Extra Bounty)
        showAmount(killed, "gold", bounty);
        const midasFx = ParticleManager.CreateParticle(FX_BOSS_MIDAS, ParticleAttachment.ABSORIGIN_FOLLOW, killed);
        setPfxControlEntHitloc(midasFx, 0, killed);
        if (cmd !== undefined) {
            setPfxControlEntHitloc(midasFx, 1, cmd);
        } else {
            ParticleManager.SetParticleControl(midasFx, 1, Vector(deadPos.x, deadPos.y, deadPos.z + 220));
        }
        ParticleManager.ReleaseParticleIndex(midasFx);
        spawnEliteBounceCoins(deadPos);
        EmitGlobalSound("DOTA_Item.Hand_Of_Midas");
        EmitGlobalSound("General.CoinsBig");
    }
}
