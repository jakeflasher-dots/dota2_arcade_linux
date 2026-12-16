import { UNIT_COMBAT } from "../../shared/client_modifier_tuning_generated";
import { CREATURE_SPELL_PCT_PER_LEVEL } from "../../shared/client_modifier_tuning_generated";
import { WholeCredit } from "../../shared/health_credit";
import { BaseAbility, registerAbilityClass } from "../../lib/dota_ts_adapter";
import type * as CombatEventHubMod from "../combat_event_hub";
import { UNIT_ABILITY_LIST, UNIT_ABILITY_SPECS, UnitAbilitySpec } from "units/data/ability_specs";
import {
    aimDir2D,
    applyUnitSlow,
    createPiercingRing,
    findUnitEnemies,
    getUnitAbilitySpec,
    setUnitAbilitySpecsMap,
    sv,
    triggerOverclockMortarBarrage,
    triggerUndyingDecaySplash,
} from "./unit_shared_modifiers";

/**
 * Data-driven unit ability dispatcher (`units/abilities/unit_ability_runtime.ts`) for Boss `ot_u_*` spells.
 */

const ALWAYS_INTRINSIC_MODIFIER_BY_TEMPLATE: Readonly<Record<string, string>> = {
    custom_guardian_bubble_aura: "mod_ot_u_guardian_bubble_aura",
    proc_psi_spill_lance: "mod_ot_u_passive_host",
    passive_retaliation_shell: "mod_ot_u_passive_host",
    passive_keen_desolate: "mod_ot_u_passive_host",
    custom_directional_bulwark: "mod_ot_u_passive_host",
    custom_champion_burst_gate: "mod_ot_u_passive_host",
    custom_undying_plague_bite: "mod_ot_u_flesh_golem_zombie_bite",
};

const PASSIVE_ONLY_MODIFIER_BY_TEMPLATE: Readonly<Record<string, string>> = {
    custom_savage_roar_entangle: "mod_ot_u_primal_entangle_claws",
    custom_overclock_mortar_barrage: "mod_ot_u_overclock_artillery_passive",
};

interface UnitProjectileExtraData {
    kind?: string;
    pSlot?: number;
    pGen?: number;
}

function srvRequire<T>(modName: string): T {
    return require(modName) as T;
}

function loadServerEventHub(): typeof CombatEventHubMod {
    return srvRequire<typeof CombatEventHubMod>("units.combat_event_hub");
}

let srvEventHubMod: typeof CombatEventHubMod | undefined =
    typeof IsServer === "function" && IsServer() ? loadServerEventHub() : undefined;

function getSrvHubMod(): typeof CombatEventHubMod {
    return (srvEventHubMod ??= loadServerEventHub());
}

const runtimePiercingRing = createPiercingRing(128);

function extraNum(val: unknown, fallback: number): number {
    return tonumber(val ?? fallback) ?? fallback;
}

function enemySpellLevelScale(caster: CDOTA_BaseNPC): number {
    if (caster.IsRealHero()) {
        return 1.0;
    }
    const lv = caster.GetLevel();
    return lv > 1 ? 1.0 + CREATURE_SPELL_PCT_PER_LEVEL * 0.01 * (lv - 1) : 1.0;
}

export class UnitRuntimeAbility extends BaseAbility {
    private pactCredit?: WholeCredit;

    GetIntrinsicModifierName(): string {
        const abName = this.GetAbilityName();
        const meta = getUnitAbilitySpec(abName);
        if (meta === undefined) {
            return "";
        }
        const alwaysMod = ALWAYS_INTRINSIC_MODIFIER_BY_TEMPLATE[meta.tpl];
        if (alwaysMod !== undefined) {
            return alwaysMod;
        }
        if (meta.cast === "PASSIVE" || meta.cast === "PASSIVE_AURA") {
            return PASSIVE_ONLY_MODIFIER_BY_TEMPLATE[meta.tpl] ?? "";
        }
        return "";
    }

    GetAOERadius(): number {
        return sv(this, "radius", sv(this, "pool_radius", sv(this, "roar_radius", sv(this, "slam_radius", 0))));
    }

    OnSpellStart(): void {
        if (!IsServer()) {
            return;
        }
        const UnitEventHub = getSrvHubMod().UnitEventHub;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull() || !UnitEventHub.isUnitInActiveCombat(caster)) {
            return;
        }
        const abName = this.GetAbilityName();
        const meta = getUnitAbilitySpec(abName);
        if (meta === undefined) {
            return;
        }

        const tpl = meta.tpl;
        const cpos = caster.GetAbsOrigin();
        const dt = UnitEventHub.resolveDamageType(meta.dmg);
        const lvScale = enemySpellLevelScale(caster);

        if (tpl === "active_linear_skillshot") {
            const dir = aimDir2D(caster, cpos, this.GetCursorPosition());
            const w = sv(this, "width", 150);
            const dist = meta.rng > 0 ? meta.rng : 950;
            const spd = sv(this, "proj_speed", 520);
            runtimePiercingRing.alloc(dist / math.max(100, spd) + 2.0);
            ProjectileManager.CreateLinearProjectile({
                Ability: this,
                EffectName:
                    meta.proj !== ""
                        ? meta.proj
                        : "particles/units/heroes/hero_magnataur/magnataur_shockwave.vpcf",
                vSpawnOrigin: Vector(cpos.x, cpos.y, cpos.z + 64),
                fDistance: dist,
                fStartRadius: w,
                fEndRadius: w,
                Source: caster,
                bHasFrontalCone: false,
                iUnitTargetTeam: UnitTargetTeam.ENEMY,
                iUnitTargetType: UnitTargetType.HERO + UnitTargetType.BASIC,
                vVelocity: Vector(dir.x * spd, dir.y * spd, 0),
                ExtraData: { kind: "linear_shot", pSlot: runtimePiercingRing.slot, pGen: runtimePiercingRing.gen },
            });
        } else if (tpl === "active_fan_or_homing_volley") {
            const cnt = sv(this, "count", 5);
            const spd = sv(this, "proj_speed", 520);
            const baseDir = aimDir2D(caster, cpos, this.GetCursorPosition());
            const baseAng = math.deg(math.atan2(baseDir.y, baseDir.x));
            const effProj =
                meta.proj !== ""
                    ? meta.proj
                    : "particles/units/heroes/hero_magnataur/magnataur_shockwave.vpcf";
            const dist = meta.rng > 0 ? meta.rng : 850;
            const spawnPos = Vector(cpos.x, cpos.y, cpos.z + 64);
            for (let i = 1; i <= cnt; i++) {
                const aRad = math.rad(baseAng + (i - (cnt + 1) * 0.5) * 9.0);
                ProjectileManager.CreateLinearProjectile({
                    Ability: this,
                    EffectName: effProj,
                    vSpawnOrigin: spawnPos,
                    fDistance: dist,
                    fStartRadius: 85,
                    fEndRadius: 95,
                    Source: caster,
                    iUnitTargetTeam: UnitTargetTeam.ENEMY,
                    iUnitTargetType: UnitTargetType.HERO + UnitTargetType.BASIC,
                    vVelocity: Vector(math.cos(aRad) * spd, math.sin(aRad) * spd, 0),
                    ExtraData: { kind: "fan_blade" },
                });
            }
        } else if (tpl === "active_telegraphed_aoe") {
            const pt = GetGroundPosition(this.GetCursorPosition(), caster);
            const rad = sv(this, "radius", 320);
            const dly = sv(this, "delay", 0.85);
            const gdpsInit = sv(this, "ground_dps");
            const gdurInit = sv(this, "ground_dur", 0);
            if (gdpsInit > 0 && gdurInit > 0) {
                UnitEventHub.registerGroundZone(
                    "ground_pool:" + abName,
                    caster.GetTeamNumber(),
                    pt.x,
                    pt.y,
                    rad,
                    dly + gdurInit,
                );
            }

            UnitEventHub.registerDelayedAoEZone({
                family: "aoe:" + abName,
                caster,
                ability: this,
                pos: pt,
                radius: rad,
                delay: dly,
                damage: sv(this, "damage") * lvScale,
                dmgType: UnitEventHub.resolveDamageType(meta.dmg),
                stunDur: sv(this, "stun_dur", 0),
                silenceDur: sv(this, "silence_dur", 0),
                manaBurn: sv(this, "mana_burn"),
                impactVfx: meta.fx,
                impactForceTimed: gdurInit > 0,
                impactFxDur: math.max(0.85, gdurInit),
                impactCp15: meta.cp15,
                followPoolDps: gdpsInit * lvScale,
                followPoolDur: gdurInit,
            });
        } else if (tpl === "active_curse_hex_execution") {
            const tgt = this.GetCursorTarget();
            if (tgt !== undefined && !tgt.IsNull() && tgt.IsAlive()) {
                UnitEventHub.dealSafeDamage(caster, tgt, this, sv(this, "init_dmg") * lvScale, dt);
                tgt.AddNewModifier(caster, this, "modifier_sheepstick_debuff", { duration: sv(this, "hex_dur", 1.6) });
                tgt.AddNewModifier(caster, this, "mod_ot_u_orchid_soulburn", { duration: sv(this, "burn_dur", 4.0) });
                UnitEventHub.playTintedFX(
                    meta.fx,
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    tgt,
                    tgt.GetAbsOrigin(),
                    meta.cp15,
                );
            }
        } else if (tpl === "custom_blood_mana_pact") {
            const curHp = caster.GetHealth();
            const reserve = math.max(1, UNIT_COMBAT.pactHpReserve);
            const room = math.max(0, curHp - reserve);
            const cost = curHp * sv(this, "hp_cost_pct", 15) * 0.01;
            const credit = (this.pactCredit ??= new WholeCredit("Pact"));
            const paid = credit.take(math.min(math.max(0, room - credit.remaining()), cost));
            if (paid > 0) {
                caster.ModifyHealth(math.max(reserve, curHp - paid), this, false, 0);
            }
            caster.Purge(false, true, false, true, true);
            caster.GiveMana(sv(this, "mana_gain"));
            const rad = meta.rng > 0 ? meta.rng : 380;
            const ndmg = sv(this, "nova_dmg") * lvScale;
            const enemies = findUnitEnemies(caster, cpos, rad);
            UnitEventHub.dealTierWeightedAoEDamage(caster, enemies, this, ndmg, DamageTypes.PURE, 6, 0.30);
            UnitEventHub.playTintedFX(meta.fx, ParticleAttachment.ABSORIGIN_FOLLOW, caster, cpos, meta.cp15, rad);
        } else if (tpl === "custom_chrono_lock_cube") {
            const pt = GetGroundPosition(this.GetCursorPosition(), caster);
            const rad = sv(this, "radius", 330);
            const dur = sv(this, "dur", 2.4);
            const dmg = sv(this, "damage") * lvScale;
            UnitEventHub.registerGroundZone("chrono_cube", caster.GetTeamNumber(), pt.x, pt.y, rad, dur);

            const enemies = findUnitEnemies(caster, pt, rad);
            UnitEventHub.dealTierWeightedAoEDamage(caster, enemies, this, dmg, DamageTypes.MAGICAL, 6, 0.30);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e !== undefined && !e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(caster, this, "mod_ot_u_chrono_freeze", { duration: dur });
                }
            }
            UnitEventHub.playTimedFX(meta.fx, ParticleAttachment.WORLDORIGIN, undefined, pt, meta.cp15, rad, dur);
        } else if (tpl === "custom_disseminate_chains") {
            const tgt = this.GetCursorTarget();
            if (tgt !== undefined && !tgt.IsNull() && tgt.IsAlive()) {
                const sh = tgt.FindModifierByName("mod_ot_u_status_shield");
                if (sh !== undefined && !sh.IsNull()) {
                    UnitEventHub.addShield(caster, (sh as CDOTA_Buff & { amount: number }).amount, this);
                    sh.Destroy();
                }
                const prad = sv(this, "pull_radius", 380);
                const dmg = sv(this, "damage") * lvScale;
                const stun = sv(this, "stun_dur", 1.1);
                const tpos = tgt.GetAbsOrigin();
                let pulled = 0;
                const enemies = findUnitEnemies(caster, tpos, prad);
                UnitEventHub.dealTierWeightedAoEDamage(caster, enemies, this, dmg, DamageTypes.MAGICAL, 6, 0.30);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e !== undefined && !e.IsNull() && e.IsAlive()) {
                        if (e !== tgt && pulled < 2) {
                            pulled += 1;
                            UnitEventHub.displaceUnitAirSafe(e, (tpos + RandomVector(75)) as Vector, tpos);
                        }
                        e.AddNewModifier(caster, this, "modifier_stunned", { duration: stun });
                    }
                }
                if (!tgt.IsNull() && tgt.IsAlive()) {
                    tgt.AddNewModifier(caster, this, "mod_ot_u_disseminate_debuff", {
                        duration: sv(this, "mirror_dur", 4.5),
                    });
                }
                UnitEventHub.playTintedFX(meta.fx, ParticleAttachment.ABSORIGIN_FOLLOW, tgt, tpos, meta.cp15, prad);
            }
        } else if (tpl === "custom_sword_array_orbit") {
            caster.AddNewModifier(caster, this, "mod_ot_u_sword_array_buff", { duration: sv(this, "dur", 5.5) });
        } else if (tpl === "custom_undying_plague_bite") {
            triggerUndyingDecaySplash(caster, cpos, this);
        } else if (tpl === "custom_overclock_mortar_barrage") {
            triggerOverclockMortarBarrage(caster, this);
        }
    }

    OnProjectileHit_ExtraData(
        target: CDOTA_BaseNPC | undefined,
        _location: Vector,
        extraData: object,
    ): boolean | void {
        if (!IsServer() || target === undefined || target.IsNull() || !target.IsAlive()) {
            return false;
        }
        const UnitEventHub = getSrvHubMod().UnitEventHub;
        const caster = this.GetCaster();
        if (caster === undefined || caster.IsNull() || !UnitEventHub.isUnitInActiveCombat(caster)) {
            return false;
        }
        if (!UnitEventHub.isValidCombatTarget(target)) {
            return false;
        }
        const extra = extraData as UnitProjectileExtraData | undefined;
        const k = extra !== undefined && extra.kind !== undefined ? extra.kind : "";
        const meta = getUnitAbilitySpec(this.GetAbilityName());
        const dt = UnitEventHub.resolveDamageType(meta !== undefined ? meta.dmg : undefined);
        const lvScale = enemySpellLevelScale(caster);

        if (k === "linear_shot") {
            const pSlot = math.floor(extraNum(extra?.pSlot, -1));
            const pGen = math.floor(extraNum(extra?.pGen, -1));
            const mult = runtimePiercingRing.recordHit(pSlot, pGen, target, 5, 0.30);
            UnitEventHub.dealSafeDamage(caster, target, this, sv(this, "damage") * lvScale * mult, dt);
            if (!target.IsNull() && target.IsAlive()) {
                const stun = sv(this, "stun_dur", 0);
                if (stun > 0) {
                    target.AddNewModifier(caster, this, "modifier_stunned", { duration: stun });
                }
                applyUnitSlow(caster, target, this, 3.5, sv(this, "slow_pct", 0));
                if (sv(this, "armor_shred", 0) > 0) {
                    target.AddNewModifier(caster, this, "mod_ot_u_armor_shred", { duration: 4.0 });
                }
                const brk = sv(this, "break_dur", 0);
                if (brk > 0) {
                    target.AddNewModifier(caster, this, "mod_ot_u_break_debuff", { duration: brk });
                }
            }
            return false;
        } else if (k === "fan_blade") {
            UnitEventHub.dealSafeDamage(caster, target, this, sv(this, "damage") * lvScale, dt);
            applyUnitSlow(caster, target, this, sv(this, "slow_dur", 2.5), sv(this, "slow_pct", 35));
            return true;
        }
        return false;
    }
}

function registerAllUnitAbilitiesFromList(list: readonly string[]): void {
    for (let i = 0; i < list.length; i++) {
        registerAbilityClass(list[i], UnitRuntimeAbility);
    }
}

setUnitAbilitySpecsMap(UNIT_ABILITY_SPECS);
registerAllUnitAbilitiesFromList(UNIT_ABILITY_LIST);

export function reloadUnitAbilitySpecs(): void {
    if (typeof IsServer === "function" && IsServer()) {
        getSrvHubMod().resetServerUnitWargameSpecsCache();
    }
    const pkg = (globalThis as unknown as { package?: { loaded?: Record<string, unknown> } }).package;
    if (pkg !== undefined && pkg.loaded !== undefined) {
        pkg.loaded["units.data.ability_specs"] = undefined;
        pkg.loaded["units/data/ability_specs"] = undefined;
    }
    const dataMod = srvRequire<{
        UNIT_ABILITY_SPECS?: Readonly<Record<string, UnitAbilitySpec>>;
        UNIT_ABILITY_LIST?: readonly string[];
    }>("units.data.ability_specs");
    if (dataMod.UNIT_ABILITY_SPECS !== undefined) {
        setUnitAbilitySpecsMap(dataMod.UNIT_ABILITY_SPECS);
        if (IsServer()) {
            const setAiFn = srvRequire<{
                setUnitAiSpecsMap?: (m: Readonly<Record<string, UnitAbilitySpec>>) => void;
            }>("units.ai.unit_ai_hints").setUnitAiSpecsMap;
            if (typeof setAiFn === "function") {
                setAiFn(dataMod.UNIT_ABILITY_SPECS);
            }
        }
    }
    if (dataMod.UNIT_ABILITY_LIST !== undefined) {
        registerAllUnitAbilitiesFromList(dataMod.UNIT_ABILITY_LIST);
    }
}
