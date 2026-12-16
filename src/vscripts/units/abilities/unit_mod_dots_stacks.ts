import { healFromSource } from "../../shared/health_credit";
import { UNIT_COMBAT, UNIT_STATUS } from "../../shared/client_modifier_tuning_generated";
import { UnitAmountModifier } from "../../shared/amount_modifier";
import { BaseModifier, registerModifier } from "../../lib/dota_ts_adapter";
import { uEntIdx } from "../../core/unit_state_soa";
import type { UnitEventHub as UnitEventHubType, UnitRebindableIntrinsicModifier } from "../combat_event_hub";
import {
    EMPTY_MODIFIER_STATE,
    UnitHiddenPassiveModifier,
    dist2D,
    findUnitEnemies,
    getUnitAbilitySpec,
    isValidAttackProc,
    resolveModAbName,
    resolveSummonNpcName,
    spawnConfiguredCombatSummon,
    sv,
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

/**
 * Tier-1 DoTs, stacking debuffs, delayed soulburn/disseminate marks, and creature-kit summon/entangle/decay/petrify helpers (`units/abilities/unit_mod_dots_stacks.ts`).
 */

const MOD_FILE = "units/abilities/unit_mod_dots_stacks.lua";

let slowFuncs: ModifierFunction[] | undefined;
let armorShredFuncs: ModifierFunction[] | undefined;
let corrodeFuncs: ModifierFunction[] | undefined;
let orchidStates: Partial<Record<ModifierState, boolean>> | undefined;
let entangleRootStates: Partial<Record<ModifierState, boolean>> | undefined;
let entangleRootFuncs: ModifierFunction[] | undefined;
let zombieBiteFuncs: ModifierFunction[] | undefined;
const entangleIcdByVictim: Record<number, number | undefined> = {};
let plagueSapFuncs: ModifierFunction[] | undefined;
let prowlerPetrifyFuncs: ModifierFunction[] | undefined;

@registerModifier(MOD_FILE, "mod_ot_u_generic_slow")
export class mod_ot_u_generic_slow extends UnitAmountModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    DeclareFunctions(): ModifierFunction[] {
        return (slowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        return -math.abs(this.amount);
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_armor_shred")
export class mod_ot_u_armor_shred extends BaseModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    OnCreated(): void {
        if (IsServer()) {
            resolveModAbName(this);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (armorShredFuncs ??= [
            ModifierFunction.PHYSICAL_ARMOR_BONUS,
            ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE,
        ]);
    }
    GetModifierPhysicalArmorBonus(): number {
        return -svMod(this, "armor_shred", 0);
    }
    GetModifierBaseDamageOutgoing_Percentage(): number {
        const red = svMod(this, "atk_red_pct", 0);
        return -(red !== 0 ? red : svMod(this, "atk_dmg_reduction_pct", 0));
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_corrode_debuff")
export class mod_ot_u_corrode_debuff extends BaseModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.SetStackCount(0);
        if (svMod(this, "dot_dps") > 0) {
            this.StartIntervalThink(1.0);
        }
        UnitEventHub.subscribeTarget(this.GetParent(), "ON_DEATH", this, this.onVictimDied);
    }
    OnDestroy(): void {
        if (IsServer()) {
            UnitEventHub.unsubscribeMod(this.GetParent(), this);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const ab = this.GetAbility();
        const c = this.GetCaster();
        const p = this.GetParent();
        if (
            ab !== undefined &&
            !ab.IsNull() &&
            c !== undefined &&
            !c.IsNull() &&
            p !== undefined &&
            !p.IsNull() &&
            UnitEventHub.isUnitInActiveCombat(c) &&
            UnitEventHub.isValidCombatTarget(p)
        ) {
            const dps = svMod(this, "dot_dps");
            if (dps > 0) {
                const meta = getUnitAbilitySpec(resolveModAbName(this));
                UnitEventHub.dealSafeDamage(
                    c,
                    p,
                    ab,
                    dps * math.max(1, this.GetStackCount()),
                    UnitEventHub.resolveDamageType(meta !== undefined ? meta.dmg : undefined),
                );
            }
        }
    }
    onVictimDied(): void {
        const g = globalThis as unknown as {
            __otInPostObjectiveRout?: boolean;
            __otSuppressVoidRuptureOnRout?: boolean;
        };
        if (g.__otInPostObjectiveRout === true || g.__otSuppressVoidRuptureOnRout === true) {
            return;
        }
        const ab = this.GetAbility();
        const c = this.GetCaster();
        const p = this.GetParent();
        if (
            ab === undefined ||
            ab.IsNull() ||
            c === undefined ||
            c.IsNull() ||
            p === undefined ||
            p.IsNull() ||
            !UnitEventHub.isUnitInActiveCombat(c)
        ) {
            return;
        }
        const srad = svMod(this, "spread_radius", 380);
        const half = math.max(1, math.floor(this.GetStackCount() * 0.5 + 0.5));
        const dur = svMod(this, "dur", 5.0);
        const maxStacks = svMod(this, "max_stacks", 6);
        const enemies = findUnitEnemies(c, p.GetAbsOrigin(), srad);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e !== p) {
                const nb = e.AddNewModifier(c, ab, "mod_ot_u_corrode_debuff", { duration: dur });
                if (nb !== undefined && !nb.IsNull()) {
                    nb.SetStackCount(math.min(maxStacks, nb.GetStackCount() + half));
                }
            }
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (corrodeFuncs ??= [
            ModifierFunction.PHYSICAL_ARMOR_BONUS,
            ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
        ]);
    }
    GetModifierPhysicalArmorBonus(): number {
        return -svMod(this, "minus_armor_stack", 1.0) * math.max(1, this.GetStackCount());
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        return -svMod(this, "slow_pct", 14);
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_orchid_soulburn")
export class mod_ot_u_orchid_soulburn extends BaseModifier {
    abName?: string;
    acc = 0;
    suppressDestroyBurst = false;
    IsDebuff(): boolean {
        return true;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.acc = 0;
        this.suppressDestroyBurst = false;
        UnitEventHub.subscribeTarget(this.GetParent(), "ON_TAKEDAMAGE", this, this.onHurt, true);
    }
    onHurt(params: ModifierInstanceEvent): void {
        if (params !== undefined) {
            this.acc += params.damage ?? 0;
        }
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        UnitEventHub.unsubscribeMod(this.GetParent(), this);
        if (this.suppressDestroyBurst) {
            return;
        }
        const c = this.GetCaster();
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (
            this.acc > 0 &&
            c !== undefined &&
            !c.IsNull() &&
            p !== undefined &&
            !p.IsNull() &&
            p.IsAlive() &&
            ab !== undefined &&
            !ab.IsNull() &&
            UnitEventHub.isUnitInActiveCombat(c) &&
            UnitEventHub.isValidCombatTarget(p)
        ) {
            const pop = this.acc * svMod(this, "echo_pct", 35) * 0.01;
            UnitEventHub.dealSafeDamage(
                c,
                p,
                ab,
                pop,
                DamageTypes.MAGICAL,
                (DamageFlag.NO_SPELL_AMPLIFICATION | DamageFlag.NO_SPELL_LIFESTEAL) as DamageFlag,
            );
            const m = getUnitAbilitySpec(resolveModAbName(this));
            if (m !== undefined) {
                UnitEventHub.playTintedFX(m.fx, ParticleAttachment.ABSORIGIN_FOLLOW, p, p.GetAbsOrigin(), m.cp15);
            }
        }
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (orchidStates ??= { [ModifierState.SILENCED]: true });
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_disseminate_debuff")
export class mod_ot_u_disseminate_debuff extends BaseModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        UnitEventHub.subscribeTarget(this.GetParent(), "ON_TAKEDAMAGE", this, this.onMirrorHurt);
    }
    OnDestroy(): void {
        if (IsServer()) {
            UnitEventHub.unsubscribeMod(this.GetParent(), this);
        }
    }
    onMirrorHurt(params: ModifierInstanceEvent): void {
        if (params === undefined) {
            return;
        }
        const c = this.GetCaster();
        const p = this.GetParent();
        const ab = this.GetAbility();
        const dmg = params.damage ?? 0;
        if (
            dmg <= 0 ||
            c === undefined ||
            c.IsNull() ||
            !UnitEventHub.isUnitInActiveCombat(c) ||
            p === undefined ||
            p.IsNull() ||
            ab === undefined ||
            ab.IsNull()
        ) {
            return;
        }
        const echo = dmg * svMod(this, "mirror_pct", 32) * 0.01;
        const rad = svMod(this, "pull_radius", 380);
        const enemies = findUnitEnemies(c, p.GetAbsOrigin(), rad);
        UnitEventHub.dealTierWeightedAoEDamage(
            c,
            enemies,
            ab,
            echo,
            DamageTypes.MAGICAL,
            6,
            0.30,
            p,
            (DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION) as DamageFlag,
        );
    }
}

const golemShardlingByEnt: Record<number, CDOTA_BaseNPC | undefined> = {};

@registerModifier(MOD_FILE, "mod_ot_u_golem_shard_split")
export class mod_ot_u_golem_shard_split extends UnitHiddenPassiveModifier implements UnitRebindableIntrinsicModifier {
    hits = 0;
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.resetRoundCombatState();
    }
    resetRoundCombatState(): void {
        this.hits = 0;
        if (IsServer()) {
            for (const [k, ent] of pairs(golemShardlingByEnt)) {
                if (ent === undefined || ent.IsNull() || !ent.IsAlive()) {
                    golemShardlingByEnt[k] = undefined;
                }
            }
        }
        this.rebindHubSubscriptions();
    }
    override OnDestroy(): void {
        if (IsServer()) {
            const u = this.GetParent();
            const uIdx = uEntIdx(u);
            if (uIdx >= 0 && golemShardlingByEnt[uIdx] === u) {
                golemShardlingByEnt[uIdx] = undefined;
            }
        }
        super.OnDestroy();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            const u = this.GetParent();
            UnitEventHub.subscribeSource(u, "ON_ATTACK_LANDED", this, this.onGolemHit);
            UnitEventHub.subscribeTarget(u, "ON_DEATH", this, this.onGolemDeath);
        }
    }
    onGolemHit(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab)) {
            return;
        }
        this.hits += 1;
        if (this.hits >= math.max(1, svMod(this, "hit_interval", 4))) {
            this.hits = 0;
            const slamDmg = svMod(this, "boulder_dmg") * 0.6;
            const es = findUnitEnemies(u, tgt.GetAbsOrigin(), 220);
            UnitEventHub.dealTierWeightedAoEDamage(u, es, ab, slamDmg, DamageTypes.PHYSICAL, 6, 0.30);
            for (let i = 0; i < es.length; i++) {
                const e = es[i];
                if (e !== undefined && !e.IsNull() && e.IsAlive()) {
                    e.AddNewModifier(u, ab, "modifier_stunned", { duration: 0.45 });
                }
            }
            UnitEventHub.playTintedFX(
                "particles/units/heroes/hero_earthshaker/earthshaker_totem_leap_impact.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                tgt,
                tgt.GetAbsOrigin(),
                undefined,
                220,
            );
        }
    }
    onGolemDeath(): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const uIdx = uEntIdx(u);
        if (uIdx >= 0 && golemShardlingByEnt[uIdx] !== undefined) {
            const isShardling = golemShardlingByEnt[uIdx] === u;
            golemShardlingByEnt[uIdx] = undefined;
            if (isShardling) {
                return;
            }
        }
        if (
            u !== undefined &&
            !u.IsNull() &&
            (u.GetUnitName() === "npc_ot_u_sum_golem_shard" || u.GetUnitName() === "npc_dota_neutral_mud_golem_split")
        ) {
            return;
        }
        const g = globalThis as unknown as {
            __otInPostObjectiveRout?: boolean;
            __otSuppressVoidRuptureOnRout?: boolean;
        };
        if (g.__otInPostObjectiveRout === true || g.__otSuppressVoidRuptureOnRout === true) {
            return;
        }
        if (
            u === undefined ||
            u.IsNull() ||
            ab === undefined ||
            ab.IsNull() ||
            !UnitEventHub.isUnitInActiveCombat(u, true)
        ) {
            return;
        }
        const origin = u.GetAbsOrigin();
        const m = getUnitAbilitySpec(resolveModAbName(this));
        const sRad = svMod(this, "shatter_radius", 260);
        const sDmg = svMod(this, "shatter_dmg");
        const es = findUnitEnemies(u, origin, sRad);
        UnitEventHub.dealTierWeightedAoEDamage(u, es, ab, sDmg, DamageTypes.MAGICAL, 6, 0.30);
        for (let i = 0; i < es.length; i++) {
            const e = es[i];
            if (e !== undefined && !e.IsNull() && e.IsAlive()) {
                e.AddNewModifier(u, ab, "modifier_stunned", { duration: 0.8 });
            }
        }
        UnitEventHub.playTintedFX(
            m !== undefined && m.fx !== "" ? m.fx : "particles/neutral_fx/mud_golem_hurl_boulder_explode.vpcf",
            ParticleAttachment.WORLDORIGIN,
            undefined,
            origin,
            m?.cp15,
            sRad,
        );

        const team = u.GetTeamNumber();
        const maxSum = svMod(this, "max_team_summons", 12);
        const count = math.min(3, math.max(1, svMod(this, "shardling_count", 2)));
        const hpPct = svMod(this, "shardling_hp_pct", 32);
        const dmgPct = svMod(this, "shardling_dmg_pct", 38);
        const dur = svMod(this, "shardling_dur", 10.0);
        const shardHp = math.max(UNIT_COMBAT.shardMinimumHp, u.GetMaxHealth() * hpPct * 0.01);
        const shardDmg = math.max(UNIT_COMBAT.shardMinimumDamage, u.GetAverageTrueAttackDamage(undefined) * dmgPct * 0.01);
        const npcName = resolveSummonNpcName("npc_ot_u_sum_golem_shard", "npc_dota_neutral_mud_golem_split");
        const owner = u.GetOwnerEntity() as CDOTA_BaseNPC | undefined;

        for (let i = 0; i < count; i++) {
            if (!UnitEventHub.canSpawnCombatSummon(team, maxSum)) {
                break;
            }
            const ang = i * math.pi + 0.4;
            const spos = UnitEventHub.resolveAirSafeGroundPos(
                Vector(origin.x + math.cos(ang) * 72, origin.y + math.sin(ang) * 72, origin.z),
                undefined,
                origin,
            );
            const sh = spawnConfiguredCombatSummon(u, owner, ab, npcName, spos, shardHp, shardDmg, dur, es[0]);
            if (sh !== undefined && !sh.IsNull()) {
                const shIdx = uEntIdx(sh);
                if (shIdx >= 0) {
                    golemShardlingByEnt[shIdx] = sh;
                }
            }
        }
    }
}

export function raiseSkeletonWarriors(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): boolean {
    if (!IsServer() || caster.IsNull() || !UnitEventHub.isUnitInActiveCombat(caster) || ab.IsNull()) {
        return false;
    }
    const team = caster.GetTeamNumber();
    const maxSum = sv(ab, "max_team_summons", 12);
    if (!UnitEventHub.canSpawnCombatSummon(team, maxSum)) {
        return false;
    }
    const meta = getUnitAbilitySpec(ab.GetAbilityName());
    const count = math.min(4, math.max(1, sv(ab, "skeleton_count", 2)));
    const hpPct = sv(ab, "skeleton_hp_pct_of_caster", 28);
    const dmgPct = sv(ab, "skeleton_dmg_pct_of_caster", 35);
    const dur = sv(ab, "skeleton_dur", 10.0);
    const skHp = math.max(UNIT_COMBAT.skeletonMinimumHp, caster.GetMaxHealth() * hpPct * 0.01);
    const skDmg = math.max(UNIT_COMBAT.skeletonMinimumDamage, caster.GetAverageTrueAttackDamage(undefined) * dmgPct * 0.01);
    const cpos = caster.GetAbsOrigin();
    const fwd = caster.GetForwardVector();
    const npcName = resolveSummonNpcName("npc_ot_u_sum_skeleton_warrior", "npc_dota_dark_troll_warlord_skeleton_warrior");
    const enemies = findUnitEnemies(caster, cpos, 900);

    caster.StartGesture(GameActivity.DOTA_CAST_ABILITY_2);
    let spawnedAny = false;
    for (let i = 0; i < count; i++) {
        if (!UnitEventHub.canSpawnCombatSummon(team, maxSum)) {
            break;
        }
        const side = i % 2 === 0 ? 1 : -1;
        const spos = UnitEventHub.resolveAirSafeGroundPos(
            Vector(cpos.x + fwd.x * 110 - fwd.y * side * 70, cpos.y + fwd.y * 110 + fwd.x * side * 70, cpos.z),
            undefined,
            cpos,
        );
        const sk = spawnConfiguredCombatSummon(caster, caster, ab, npcName, spos, skHp, skDmg, dur, enemies[0]);
        if (sk !== undefined) {
            spawnedAny = true;
            UnitEventHub.playTintedFX(
                meta !== undefined && meta.fx !== "" ? meta.fx : "particles/neutral_fx/skeleton_spawn.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                sk,
                spos,
                meta?.cp15,
            );
        }
    }
    return spawnedAny;
}

@registerModifier(MOD_FILE, "mod_ot_u_necromancer_harvester")
export class mod_ot_u_necromancer_harvester extends UnitHiddenPassiveModifier implements UnitRebindableIntrinsicModifier {
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.resetRoundCombatState();
    }
    resetRoundCombatState(): void {
        this.rebindHubSubscriptions();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            UnitEventHub.subscribeAnyDeath(this.GetParent(), this, this.onCorpseDied);
        }
    }
    onCorpseDied(deadUnit: CDOTA_BaseNPC): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        if (
            u === undefined ||
            u.IsNull() ||
            !UnitEventHub.isUnitInActiveCombat(u) ||
            u.PassivesDisabled() ||
            ab === undefined ||
            ab.IsNull() ||
            !ab.IsCooldownReady()
        ) {
            return;
        }
        if (dist2D(u.GetAbsOrigin(), deadUnit.GetAbsOrigin()) <= svMod(this, "harvest_radius", 700)) {
            if (raiseSkeletonWarriors(u, ab)) {
                const m = getUnitAbilitySpec(resolveModAbName(this));
                ab.StartCooldown(m !== undefined && m.cd > 0 ? m.cd : sv(ab, "cd", 14.0));
            }
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_primal_entangle_claws")
export class mod_ot_u_primal_entangle_claws extends UnitHiddenPassiveModifier implements UnitRebindableIntrinsicModifier {
    hits = 0;
    nextProcAt = 0;
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.resetRoundCombatState();
    }
    resetRoundCombatState(): void {
        this.hits = 0;
        this.nextProcAt = 0;
        this.rebindHubSubscriptions();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            UnitEventHub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onClawHit);
        }
    }
    onClawHit(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab, true, true)) {
            return;
        }
        const now = GameRules.GetGameTime();
        this.hits += 1;
        const nth = math.max(2, svMod(this, "guaranteed_nth_hit", 5));
        const chance = svMod(this, "proc_chance_pct", 22);
        const entangleIcd = svMod(this, "entangle_icd", 5.0);
        if (now >= this.nextProcAt && (this.hits >= nth || RandomInt(1, 100) <= chance)) {
            this.hits = 0;
            this.nextProcAt = now + 2.5;
            const vIdx = uEntIdx(tgt);
            if (vIdx < 0 || now >= (entangleIcdByVictim[vIdx] ?? 0)) {
                if (vIdx >= 0) {
                    entangleIcdByVictim[vIdx] = now + entangleIcd;
                }
                tgt.AddNewModifier(u, ab, "mod_ot_u_entangle_root_debuff", { duration: svMod(this, "root_dur", 1.6) });
            }
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_entangle_root_debuff")
export class mod_ot_u_entangle_root_debuff extends BaseModifier {
    abName?: string;
    fxIdx?: ParticleID;
    IsDebuff(): boolean {
        return true;
    }
    GetTexture(): string {
        return "lone_druid_spirit_bear_entangle";
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const nm = resolveModAbName(this);
        const p = this.GetParent();
        const m = getUnitAbilitySpec(nm);
        if (p !== undefined && !p.IsNull()) {
            const rootFx =
                string.find(nm, "treant", 1, true)[0] !== undefined || string.find(nm, "overgrowth", 1, true)[0] !== undefined
                    ? "particles/units/heroes/hero_treant/treant_overgrowth_vines.vpcf"
                    : "particles/units/heroes/hero_lone_druid/lone_druid_bear_entangle.vpcf";
            this.fxIdx = UnitEventHub.attachTintedFX(
                rootFx,
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
                p.GetAbsOrigin(),
                m?.cp15,
            );
        }
        if (svMod(this, "root_dps") > 0) {
            this.StartIntervalThink(0.5);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const c = this.GetCaster();
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (
            c !== undefined &&
            !c.IsNull() &&
            p !== undefined &&
            !p.IsNull() &&
            UnitEventHub.isUnitInActiveCombat(c) &&
            UnitEventHub.isValidCombatTarget(p)
        ) {
            UnitEventHub.dealSafeDamage(c, p, ab, svMod(this, "root_dps") * 0.5, DamageTypes.MAGICAL);
        }
    }
    OnDestroy(): void {
        if (IsServer() && this.fxIdx !== undefined) {
            UnitEventHub.destroyFX(this.fxIdx, false);
            this.fxIdx = undefined;
        }
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (entangleRootStates ??= { [ModifierState.ROOTED]: true });
    }
    DeclareFunctions(): ModifierFunction[] {
        return (entangleRootFuncs ??= [ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE]);
    }
    GetModifierBaseDamageOutgoing_Percentage(): number {
        return -svMod(this, "enemy_atk_red_pct", 0);
    }
}

export function triggerUndyingDecaySplash(caster: CDOTA_BaseNPC, center: Vector, ab: CDOTABaseAbility, passive = false): void {
    if (!IsServer() || caster.IsNull() || !caster.IsAlive() || ab.IsNull()) {
        return;
    }
    const meta = getUnitAbilitySpec(ab.GetAbilityName());
    const dRad = sv(ab, "decay_radius", sv(ab, "radius", 300));
    const stealPct = sv(ab, "max_hp_steal_pct", 8);
    const stealCap = sv(ab, "max_hp_steal_cap");
    const stealDur = sv(ab, "steal_dur", 8.0);

    let totalStolen = 0;
    const enemies = findUnitEnemies(caster, center, dRad);
    const weightedN = UnitEventHub.sumAoESaturationWeight(enemies);
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e !== undefined && !e.IsNull() && e.IsAlive()) {
            const rawSap = math.min(stealCap, math.max(UNIT_COMBAT.decayMinimumSap, e.GetMaxHealth() * stealPct * 0.01));
            const effSap = rawSap * UnitEventHub.computeTierAoEMultiplier(e, weightedN, 6, 0.30);
            totalStolen += effSap;
            UnitEventHub.dealSafeDamage(
                caster,
                e,
                ab,
                effSap,
                DamageTypes.MAGICAL,
                DamageFlag.NO_SPELL_AMPLIFICATION,
            );
            if (!e.IsNull() && e.IsAlive()) {
                e.AddNewModifier(caster, ab, "mod_ot_u_plague_sap_debuff", { duration: stealDur });
            }
        }
    }
    if (totalStolen > 0) {
        if (passive) healFromSource(ab, caster, totalStolen);
        else caster.Heal(totalStolen, ab);
    }
    UnitEventHub.playTintedFX(
        meta !== undefined && meta.fx !== "" ? meta.fx : "particles/units/heroes/hero_undying/undying_decay.vpcf",
        ParticleAttachment.WORLDORIGIN,
        undefined,
        center,
        meta?.cp15,
        dRad,
    );
}

@registerModifier(MOD_FILE, "mod_ot_u_flesh_golem_zombie_bite")
export class mod_ot_u_flesh_golem_zombie_bite
    extends UnitHiddenPassiveModifier
    implements UnitRebindableIntrinsicModifier
{
    ambFx?: ParticleID;
    hits = 0;

    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const nm = resolveModAbName(this);
        const p = this.GetParent();
        const m = getUnitAbilitySpec(nm);
        if (p !== undefined && !p.IsNull()) {
            this.ambFx = UnitEventHub.attachTintedFX(
                "particles/units/heroes/hero_undying/undying_fg_aura.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
                p.GetAbsOrigin(),
                m?.cp15,
            );
        }
        this.resetRoundCombatState();
    }
    resetRoundCombatState(): void {
        this.hits = 0;
        this.rebindHubSubscriptions();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                UnitEventHub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onZombieBite);
            }
        }
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        if (this.ambFx !== undefined) {
            UnitEventHub.destroyFX(this.ambFx, false);
            this.ambFx = undefined;
        }
        UnitEventHub.unsubscribeMod(this.GetParent(), this);
    }
    onZombieBite(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab)) {
            return;
        }
        this.hits += 1;
        if (this.hits >= math.max(2, svMod(this, "nth_bite", 3))) {
            this.hits = 0;
            triggerUndyingDecaySplash(u, tgt.GetAbsOrigin(), ab!, true);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (zombieBiteFuncs ??= [ModifierFunction.TRANSLATE_ACTIVITY_MODIFIERS]);
    }
    GetActivityTranslationModifiers(): string {
        return "zombie_bite";
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_plague_sap_debuff")
export class mod_ot_u_plague_sap_debuff extends BaseModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    GetTexture(): string {
        return "undying_flesh_golem";
    }
    OnCreated(): void {
        if (IsServer()) {
            resolveModAbName(this);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (plagueSapFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
    }
    GetModifierIncomingDamage_Percentage(): number {
        return svMod(this, "plague_amp_pct", 16);
    }
}

export function triggerProwlerPetrifyStomp(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
    if (!IsServer() || caster.IsNull() || !caster.IsAlive() || ab.IsNull()) {
        return;
    }
    const meta = getUnitAbilitySpec(ab.GetAbilityName());
    const rad = sv(ab, "radius", 340);
    const dmg = sv(ab, "stomp_dmg", sv(ab, "damage"));
    const debDur = sv(ab, "debuff_dur", sv(ab, "dur", 5.0));
    const rootDur = sv(ab, "root_dur", 1.2);
    const cpos = caster.GetAbsOrigin();

    caster.StartGesture(GameActivity.DOTA_CAST_ABILITY_3);
    const enemies = findUnitEnemies(caster, cpos, rad);
    UnitEventHub.dealTierWeightedAoEDamage(
        caster,
        enemies,
        ab,
        dmg,
        UnitEventHub.resolveDamageType(meta?.dmg ?? "PHYSICAL"),
        6,
        0.30,
    );
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e !== undefined && !e.IsNull() && e.IsAlive()) {
            e.AddNewModifier(caster, ab, "mod_ot_u_primal_petrify_debuff", { duration: debDur });
            if (rootDur > 0) {
                e.AddNewModifier(caster, ab, "mod_ot_u_entangle_root_debuff", { duration: rootDur });
            }
        }
    }
    UnitEventHub.playTintedFX(
        meta !== undefined && meta.fx !== "" ? meta.fx : "particles/neutral_fx/neutral_prowler_shaman_stomp.vpcf",
        ParticleAttachment.ABSORIGIN_FOLLOW,
        caster,
        cpos,
        meta?.cp15,
        rad,
    );
}

@registerModifier(MOD_FILE, "mod_ot_u_prowler_stomp_passive")
export class mod_ot_u_prowler_stomp_passive
    extends UnitHiddenPassiveModifier
    implements UnitRebindableIntrinsicModifier
{
    hits = 0;
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.resetRoundCombatState();
    }
    resetRoundCombatState(): void {
        this.hits = 0;
        this.rebindHubSubscriptions();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            UnitEventHub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onBeastHit);
        }
    }
    onBeastHit(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab) || !ab!.IsCooldownReady()) {
            return;
        }
        this.hits += 1;
        if (this.hits >= math.max(1, svMod(this, "hit_interval", 4))) {
            this.hits = 0;
            const m = getUnitAbilitySpec(resolveModAbName(this));
            ab!.StartCooldown(m !== undefined && m.cd > 0 ? m.cd : sv(ab, "cd", 13.0));
            triggerProwlerPetrifyStomp(u, ab!);
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_primal_petrify_debuff")
export class mod_ot_u_primal_petrify_debuff extends UnitAmountModifier {
    abName?: string;
    IsDebuff(): boolean {
        return true;
    }
    GetTexture(): string {
        return "spawnlord_master_stomp";
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_prowler_shaman_stomp.vpcf";
    }
    StatusEffectPriority(): ModifierPriority {
        return 14 as ModifierPriority;
    }
    override OnCreated(): void {
        super.OnCreated();
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            const stripPct = svMod(this, "base_armor_strip_pct", 50);
            const stripped = math.max(UNIT_STATUS.petrifyArmorFloor, math.max(0, p.GetPhysicalArmorBaseValue()) * stripPct * 0.01);
            this.setAmount(stripped);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (prowlerPetrifyFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS]);
    }
    GetModifierPhysicalArmorBonus(): number {
        return -this.amount;
    }
}
