import { HealCredit } from "../../shared/health_credit";
import { UNIT_COMBAT } from "../../shared/client_modifier_tuning_generated";
import { BaseModifier, registerModifier } from "../../lib/dota_ts_adapter";
import { UnitFlag, hasEntFlag, uEntIdx } from "../../core/unit_state_soa";
import type { UnitEventHub as UnitEventHubType, UnitRebindableIntrinsicModifier } from "../combat_event_hub";
import type { UnitAbilitySpec } from "units/data/ability_specs";
import {
    EMPTY_FUNCS,
    UNIT_DR_BIT_DIR_BULWARK,
    UnitHiddenPassiveModifier,
    aimDir2D,
    applyUnitSlow,
    clearScratch,
    computeDagAdditiveDrPct,
    dist2D,
    findUnitEnemies,
    getUnitAbilitySpec,
    hasOtherUnitEnemyNear,
    isPeaceOrStandbyUnit,
    isValidAttackProc,
    resolveModAbName,
    setUnitDrBuffBit,
    sharedPiercingRing,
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
 * Tier-1 passive-host, weapon/cleave/proc passives, and paired berserk/unleash/veil/overclock modifiers (`units/abilities/unit_mod_passives.ts`).
 */

const MOD_FILE = "units/abilities/unit_mod_passives.lua";

const MAX_SECONDARY_TRACKING_PROJS_PER_ATTACK = 3;
const MAX_PSI_FX_BEAMS_PER_ATTACK = 6;
const SINGLE_TARGET_IMPACT_RADIUS = 110;
const TINY_CLEAVE_FX = "particles/units/heroes/hero_tiny/tiny_craggy_cleave.vpcf";

const scratchPsiVictims: CDOTA_BaseNPC[] = [];
const bashIcdByVictim: Record<number, number | undefined> = {};
const scratchPsiAlong: number[] = [];
const scratchSplashOverflow: CDOTA_BaseNPC[] = [];

let tinyTreeGrabFuncs: ModifierFunction[] | undefined;
let martialUnleashFuncs: ModifierFunction[] | undefined;
let overclockArtilleryFuncs: ModifierFunction[] | undefined;

let passiveHostFuncMap: Record<string, ModifierFunction[]> | undefined;
function getPassiveHostFuncsForTemplate(tpl: string): ModifierFunction[] {
    if (passiveHostFuncMap === undefined) {
        passiveHostFuncMap = {
            __client__: [
                ModifierFunction.ATTACK_RANGE_BONUS,
            ],
            passive_retaliation_shell: [ModifierFunction.PHYSICAL_CONSTANT_BLOCK],
            passive_keen_desolate: [
                ModifierFunction.PROCATTACK_BONUS_DAMAGE_PURE,
            ],
            proc_psi_spill_lance: [ModifierFunction.ATTACK_RANGE_BONUS],
            custom_directional_bulwark: [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE],
            custom_status_engine_passive: [ModifierFunction.PROCATTACK_BONUS_DAMAGE_PURE],
        };
    }
    return passiveHostFuncMap[tpl] ?? EMPTY_FUNCS;
}

@registerModifier(MOD_FILE, "mod_ot_u_passive_host")
export class mod_ot_u_passive_host extends UnitHiddenPassiveModifier implements UnitRebindableIntrinsicModifier {
    hits = 0;
    hurtHits = 0;
    cumDmg = 0;
    winDmg = 0;
    winT = 0;
    nextIcd = 0;
    nextBash = 0;
    reviveUsedThisRound = false;
    private ownsDirBulwarkDrBit = false;
    private dirBulwarkCached = false;
    private dirBulwarkFrontCos = 0.42261826;
    private dirBulwarkFrontDr = 40;
    private dirBulwarkSideDr = 20;
    private strikeHealing?: HealCredit;

    private getSpec(): UnitAbilitySpec | undefined {
        return getUnitAbilitySpec(resolveModAbName(this));
    }

    private syncDirBulwarkCache(): void {
        this.dirBulwarkFrontCos = math.cos(math.rad(svMod(this, "front_angle", 65)));
        this.dirBulwarkFrontDr = svMod(this, "front_dr_pct", 40);
        this.dirBulwarkSideDr = svMod(this, "side_dr_pct", 20);
        this.dirBulwarkCached = true;
    }

    rebindHubSubscriptions(): void {
        const abName = resolveModAbName(this);
        if (!IsServer() || abName === "") {
            return;
        }
        const m = getUnitAbilitySpec(abName);
        const u = this.GetParent();
        const tpl = m !== undefined ? m.tpl : "";
        if (u === undefined || u.IsNull()) {
            return;
        }
        if (tpl === "custom_directional_bulwark") {
            this.ownsDirBulwarkDrBit = true;
            setUnitDrBuffBit(u, UNIT_DR_BIT_DIR_BULWARK, true);
            this.syncDirBulwarkCache();
        }

        if (
            tpl === "proc_nth_strike" ||
            tpl === "proc_cleave_splash" ||
            tpl === "proc_psi_spill_lance" ||
            tpl === "proc_venom_frost_corrode" ||
            tpl === "custom_directional_bulwark" ||
            tpl === "custom_status_engine_passive"
        ) {
            UnitEventHub.subscribeSource(u, "ON_ATTACK_LANDED", this, this.onUnitAttack);
        }
        if (tpl === "passive_retaliation_shell" || tpl === "custom_champion_burst_gate") {
            UnitEventHub.subscribeTarget(u, "ON_TAKEDAMAGE", this, this.onUnitHurt);
        }
        if (tpl === "passive_deathrattle_revive") {
            UnitEventHub.subscribeTarget(u, "ON_DEATH", this, this.onUnitDeath);
            UnitEventHub.registerLethalInterceptor(u, this, () => this.tryTriggerMartyrRebirth());
        }
        if (tpl === "custom_spell_echo_artillery") {
            UnitEventHub.subscribeCastEcho(u, this, this.onSpellEchoCheck);
        }
    }

    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        this.resetRoundCombatState();
    }

    OnRefresh(): void {
        if (!IsServer()) {
            return;
        }
        if (this.getSpec()?.tpl === "custom_directional_bulwark") {
            this.ownsDirBulwarkDrBit = true;
            setUnitDrBuffBit(this.GetParent(), UNIT_DR_BIT_DIR_BULWARK, true);
            this.syncDirBulwarkCache();
        }
    }

    OnDestroy(): void {
        if (IsServer() && this.ownsDirBulwarkDrBit) {
            this.ownsDirBulwarkDrBit = false;
            setUnitDrBuffBit(this.GetParent(), UNIT_DR_BIT_DIR_BULWARK, false);
        }
        super.OnDestroy();
    }

    resetRoundCombatState(): void {
        this.strikeHealing?.reset();
        this.hits = 0;
        this.hurtHits = 0;
        this.cumDmg = 0;
        this.winDmg = 0;
        this.winT = 0;
        this.nextIcd = 0;
        this.nextBash = 0;
        this.reviveUsedThisRound = false;
        this.rebindHubSubscriptions();
    }

    hasReadyLethalSave(): boolean {
        if (!IsServer() || this.reviveUsedThisRound) {
            return false;
        }
        const g = globalThis as unknown as {
            __otInPostObjectiveRout?: boolean;
            __otSuppressVoidRuptureOnRout?: boolean;
        };
        if (g.__otInPostObjectiveRout === true || g.__otSuppressVoidRuptureOnRout === true) {
            return false;
        }
        const m = this.getSpec();
        if (m === undefined || m.tpl !== "passive_deathrattle_revive") {
            return false;
        }
        const u = this.GetParent();
        const ab = this.GetAbility();
        return (
            u !== undefined &&
            !u.IsNull() &&
            !u.PassivesDisabled() &&
            ab !== undefined &&
            !ab.IsNull() &&
            ab.GetLevel() > 0 &&
            ab.IsCooldownReady() &&
            svMod(this, "revive_hp_pct", 45) > 0
        );
    }

    DeclareFunctions(): ModifierFunction[] {
        if (!IsServer()) {
            return getPassiveHostFuncsForTemplate("__client__");
        }
        const m = this.getSpec();
        return getPassiveHostFuncsForTemplate(m !== undefined ? m.tpl : "");
    }

    GetModifierPhysical_ConstantBlock(event: ModifierAttackEvent): number {
        const m = this.getSpec();
        if (m === undefined || m.tpl !== "passive_retaliation_shell") {
            return 0;
        }
        if (event !== undefined && event.damage_category !== DamageCategory.ATTACK) {
            return 0;
        }
        return svMod(this, "flat_block");
    }

    GetModifierAttackRangeBonus(): number {
        if (IsServer()) {
            const m = this.getSpec();
            if (m === undefined || m.tpl !== "proc_psi_spill_lance") {
                return 0;
            }
        }
        return svMod(this, "bonus_range", 0);
    }

    GetModifierProcAttack_BonusDamage_Pure(params: ModifierAttackEvent): number {
        if (!IsServer() || params === undefined) {
            return 0;
        }
        const m = this.getSpec();
        if (m === undefined) {
            return 0;
        }
        const tpl = m.tpl;
        if (tpl !== "passive_keen_desolate" && tpl !== "custom_status_engine_passive") {
            return 0;
        }
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params.target;
        if (params.attacker !== u || !isValidAttackProc(u, tgt, ab, true, true, true, false)) {
            return 0;
        }
        if (tpl === "passive_keen_desolate") {
            const tpos = tgt.GetAbsOrigin();
            const dist = dist2D(u.GetAbsOrigin(), tpos);
            const atkDmg =
                params.damage !== undefined && params.damage > 0
                    ? params.damage
                    : params.original_damage !== undefined && params.original_damage > 0
                      ? params.original_damage
                      : params.original_damage !== undefined || params.damage !== undefined
                        ? 0
                        : UNIT_COMBAT.keenDesolateFallbackAttack;
            let bonus = atkDmg * (dist / 100.0) * svMod(this, "dmg_per_100u", 4.0) * 0.01;
            if (!hasOtherUnitEnemyNear(u, tpos, svMod(this, "lonely_radius", 240), tgt)) {
                bonus += svMod(this, "lonely_pure_dmg");
                UnitEventHub.playTintedFX(m.fx, ParticleAttachment.ABSORIGIN_FOLLOW, tgt, tpos, m.cp15, SINGLE_TARGET_IMPACT_RADIUS);
            }
            return bonus > 0 ? bonus : 0;
        }
        const armor = tgt.GetPhysicalArmorValue(false);
        if (armor <= 0) {
            return 0;
        }
        const origDmg =
            params.original_damage !== undefined && params.original_damage > 0
                ? params.original_damage
                : params.damage !== undefined && params.damage > 0
                  ? params.damage
                  : 0;
        if (origDmg <= 0) {
            return 0;
        }
        const penDmg =
            origDmg * ((0.06 * armor) / (1.0 + 0.06 * armor)) * svMod(this, "armor_ignore_pct", 35) * 0.01;
        return penDmg > 0 ? penDmg : 0;
    }

    GetModifierIncomingDamage_Percentage(params: ModifierAttackEvent): number {
        if (!IsServer()) {
            return 0;
        }
        const m = this.getSpec();
        if (m === undefined || m.tpl !== "custom_directional_bulwark") {
            return 0;
        }
        if (params === undefined || params.attacker === undefined || params.attacker.IsNull()) {
            return 0;
        }
        const u = this.GetParent();
        if (u === undefined || u.IsNull() || u.PassivesDisabled()) {
            return 0;
        }
        if (!this.dirBulwarkCached) {
            this.syncDirBulwarkCache();
        }
        const upos = u.GetAbsOrigin();
        const apos = params.attacker.GetAbsOrigin();
        const dx = apos.x - upos.x;
        const dy = apos.y - upos.y;
        const dz = apos.z - upos.z;
        const len = math.sqrt(dx * dx + dy * dy + dz * dz);
        let rawDr = 0;
        if (len <= 1e-4) {
            rawDr = this.dirBulwarkFrontDr;
        } else {
            const fwd = u.GetForwardVector();
            const dot = (fwd.x * dx + fwd.y * dy) / len;
            if (dot >= this.dirBulwarkFrontCos) {
                rawDr = this.dirBulwarkFrontDr;
            } else if (dot >= -0.15) {
                rawDr = this.dirBulwarkSideDr;
            }
        }
        if (rawDr <= 0) {
            return 0;
        }
        const isMagic = params.damage_type === DamageTypes.MAGICAL;
        return computeDagAdditiveDrPct(
            u,
            UNIT_DR_BIT_DIR_BULWARK,
            math.min(36, rawDr),
            34,
            isMagic,
            undefined,
            params.damage_type,
            params.inflictor,
        );
    }

    tryTriggerMartyrRebirth(): boolean {
        if (!this.hasReadyLethalSave()) {
            return false;
        }
        const m = this.getSpec()!;
        const ab = this.GetAbility()!;
        const u = this.GetParent();
        if (!UnitEventHub.isUnitInActiveCombat(u)) {
            return false;
        }
        const revPct = svMod(this, "revive_hp_pct", 45);
        this.reviveUsedThisRound = true;
        ab.StartCooldown(svMod(this, "revive_cd", 40.0));
        u.SetHealth(math.max(UNIT_COMBAT.reviveMinimumHp, u.GetMaxHealth() * revPct * 0.01));
        u.Purge(false, true, false, true, true);
        const nrad = svMod(this, "nova_radius", 380);
        const ndmg = svMod(this, "nova_dmg");
        const enemies = findUnitEnemies(u, u.GetAbsOrigin(), nrad);
        UnitEventHub.dealTierWeightedAoEDamage(u, enemies, ab, ndmg, DamageTypes.MAGICAL, 6, 0.30);
        UnitEventHub.playTintedFX(m.fx, ParticleAttachment.ABSORIGIN_FOLLOW, u, u.GetAbsOrigin(), m.cp15, nrad);
        return true;
    }

    onUnitAttack(params: ModifierAttackEvent): void {
        const m = this.getSpec();
        const ab = this.GetAbility();
        const u = this.GetParent();
        const tgt = params !== undefined ? params.target : undefined;
        if (m === undefined || !isValidAttackProc(u, tgt, ab, true, true, true, false)) {
            return;
        }
        const now = GameRules.GetGameTime();
        const tpl = m.tpl;

        if (tpl === "proc_nth_strike") {
            this.hits += 1;
            const n = math.max(1, svMod(this, "hit_interval", 3));
            if (this.hits >= n) {
                this.hits = 0;
                const lv = !u.IsRealHero() ? u.GetLevel() : 1;
                const lvScale = lv > 1 ? 1.0 + 0.08 * (lv - 1) : 1.0;
                const flatDmg = svMod(this, "flat_dmg") * lvScale;
                const maxHpPct = svMod(this, "max_hp_pct", 0);
                const dmgType = UnitEventHub.resolveDamageType(m.dmg);
                if (flatDmg > 0) {
                    UnitEventHub.dealSafeDamage(u, tgt, ab, flatDmg, dmgType);
                }
                if (maxHpPct > 0 && !tgt.IsNull() && tgt.IsAlive()) {
                    const isBossOrHero =
                        tgt.IsRealHero() ||
                        tgt.IsAncient() ||
                        hasEntFlag(tgt, UnitFlag.IS_CAPTAIN | UnitFlag.IS_COMMANDER);
                    const hpBonus = math.min(isBossOrHero ? UNIT_COMBAT.maxHealthBonusHeroCap : UNIT_COMBAT.maxHealthBonusCreepCap, tgt.GetMaxHealth() * maxHpPct * 0.01);
                    if (hpBonus > 0) {
                        UnitEventHub.dealSafeDamage(
                            u,
                            tgt,
                            ab,
                            hpBonus,
                            dmgType,
                            DamageFlag.NO_SPELL_AMPLIFICATION,
                        );
                    }
                }
                const stun = svMod(this, "stun_dur", 0);
                if (stun > 0 && !tgt.IsNull() && tgt.IsAlive()) {
                    const vIdx = uEntIdx(tgt);
                    const bashIcd = svMod(this, "bash_icd", 3.2);
                    if (vIdx < 0 || now >= (bashIcdByVictim[vIdx] ?? 0)) {
                        if (vIdx >= 0) {
                            bashIcdByVictim[vIdx] = now + bashIcd;
                        }
                        tgt.AddNewModifier(u, ab, "modifier_stunned", { duration: stun });
                    }
                }
                const heal = svMod(this, "self_heal") * lvScale;
                if (heal > 0) {
                    (this.strikeHealing ??= new HealCredit()).heal(u, heal, ab);
                }
                const tpos = tgt.GetAbsOrigin();
                UnitEventHub.playAutoDirectionalFX(
                    m.fx,
                    m,
                    u,
                    tpos,
                    math.max(500, dist2D(u.GetAbsOrigin(), tpos) + 96),
                    220,
                    tgt,
                    tpos,
                    SINGLE_TARGET_IMPACT_RADIUS,
                );
            }
        } else if (tpl === "proc_psi_spill_lance") {
            const spillRange = svMod(this, "spill_range", 580);
            const halfWidth = svMod(this, "spill_width", 90);
            const spillPct = svMod(this, "spill_pct", 85);
            const apos = u.GetAbsOrigin();
            const tpos = tgt.GetAbsOrigin();
            let dx = tpos.x - apos.x;
            let dy = tpos.y - apos.y;
            const dlen = math.sqrt(dx * dx + dy * dy);
            if (dlen > 1e-3) {
                dx /= dlen;
                dy /= dlen;
            } else {
                const fwd = u.GetForwardVector();
                const flen = math.sqrt(fwd.x * fwd.x + fwd.y * fwd.y);
                dx = flen > 1e-3 ? fwd.x / flen : 1.0;
                dy = flen > 1e-3 ? fwd.y / flen : 0.0;
            }
            const mid = Vector(tpos.x + dx * spillRange * 0.5, tpos.y + dy * spillRange * 0.5, tpos.z);
            const searchRad = spillRange * 0.5 + halfWidth + 96;
            const baseDmg =
                params.damage !== undefined && params.damage > 0
                    ? params.damage
                    : u.GetAverageTrueAttackDamage(tgt);
            const sDmg = baseDmg * spillPct * 0.01;
            const dt = m.dmg !== "NONE" ? UnitEventHub.resolveDamageType(m.dmg) : DamageTypes.PURE;
            const enemies = findUnitEnemies(u, mid, searchRad);
            clearScratch(scratchPsiVictims);
            clearScratch(scratchPsiAlong);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e !== tgt && e !== undefined && !e.IsNull() && e.IsAlive()) {
                    const epos = e.GetAbsOrigin();
                    const rx = epos.x - tpos.x;
                    const ry = epos.y - tpos.y;
                    const along = rx * dx + ry * dy;
                    const hull = e.GetHullRadius();
                    if (along > -hull * 0.25 && along <= spillRange + hull) {
                        const perp = math.abs(rx * -dy + ry * dx);
                        if (perp <= halfWidth + hull) {
                            let ins = scratchPsiVictims.length;
                            scratchPsiVictims.push(e);
                            scratchPsiAlong.push(along);
                            while (ins > 0 && scratchPsiAlong[ins - 1] > along) {
                                scratchPsiVictims[ins] = scratchPsiVictims[ins - 1];
                                scratchPsiAlong[ins] = scratchPsiAlong[ins - 1];
                                ins -= 1;
                            }
                            scratchPsiVictims[ins] = e;
                            scratchPsiAlong[ins] = along;
                        }
                    }
                }
            }
            if (scratchPsiVictims.length > 0) {
                let weightedHits = 0;
                let fxBeams = 0;
                for (let i = 0; i < scratchPsiVictims.length; i++) {
                    const e = scratchPsiVictims[i];
                    if (!e.IsNull() && e.IsAlive()) {
                        weightedHits += UnitEventHub.getUnitAoESaturationWeight(e);
                        const mult = UnitEventHub.computeTierAoEMultiplier(e, weightedHits, 5, 0.30);
                        UnitEventHub.dealSafeDamage(u, e, ab, sDmg * mult, dt);
                        if (fxBeams < MAX_PSI_FX_BEAMS_PER_ATTACK && UnitEventHub.getActiveTransientFXCount() < 96) {
                            fxBeams += 1;
                            UnitEventHub.playPsiSpillFX(m.fx, tgt, e, m.cp15);
                        }
                    }
                }
                clearScratch(scratchPsiVictims);
                clearScratch(scratchPsiAlong);
            }
        } else if (tpl === "proc_cleave_splash") {
            const rad = svMod(this, "radius", 340);
            if (u.IsRangedAttacker() && m.proj !== "") {
                const maxEx = svMod(this, "extra_targets", 2);
                const enemies = findUnitEnemies(u, tgt.GetAbsOrigin(), rad + 160);
                let fired = 0;
                const baseDmg = params.damage ?? u.GetAverageTrueAttackDamage(tgt);
                const bounceDmg = baseDmg * svMod(this, "bounce_dmg_pct", 55) * 0.01;
                clearScratch(scratchSplashOverflow);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e !== tgt && e !== undefined && !e.IsNull() && e.IsAlive()) {
                        if (maxEx > 0 && fired + scratchSplashOverflow.length >= maxEx) {
                            break;
                        }
                        if (fired < MAX_SECONDARY_TRACKING_PROJS_PER_ATTACK) {
                            fired += 1;
                            ProjectileManager.CreateTrackingProjectile({
                                Target: e,
                                Source: u,
                                Ability: ab,
                                EffectName: m.proj,
                                iMoveSpeed: 950,
                                bDodgeable: true,
                                ExtraData: { kind: "glaive_bounce", dmg: bounceDmg },
                            });
                        } else {
                            scratchSplashOverflow.push(e);
                        }
                    }
                }
                if (scratchSplashOverflow.length > 0) {
                    UnitEventHub.dealTierWeightedAoEDamage(
                        u,
                        scratchSplashOverflow,
                        ab,
                        bounceDmg,
                        DamageTypes.PHYSICAL,
                        4,
                        0.25,
                    );
                    clearScratch(scratchSplashOverflow);
                }
            } else {
                const cDmg = (params.damage ?? u.GetAverageTrueAttackDamage(tgt)) * svMod(this, "cleave_pct", 40) * 0.01;
                const tpos = tgt.GetAbsOrigin();
                UnitEventHub.dealSpatialSplash(u, tpos, rad, ab, cDmg, DamageTypes.PHYSICAL, tgt);
                UnitEventHub.playAutoDirectionalFX(
                    m.fx,
                    m,
                    u,
                    tpos,
                    math.max(rad, dist2D(u.GetAbsOrigin(), tpos)),
                    rad,
                    tgt,
                    tpos,
                    rad,
                );
            }
        } else if (tpl === "proc_venom_frost_corrode") {
            const dur = svMod(this, "dur", 5.0);
            const deb = tgt.AddNewModifier(u, ab, "mod_ot_u_corrode_debuff", { duration: dur });
            if (deb !== undefined && !deb.IsNull()) {
                deb.SetStackCount(math.min(svMod(this, "max_stacks", 6), deb.GetStackCount() + 1));
            }
        } else if (tpl === "custom_directional_bulwark") {
            if (now >= this.nextBash) {
                this.nextBash = now + svMod(this, "bash_cd", 5.5);
                const brad = svMod(this, "bash_radius", 240);
                const bdmg = svMod(this, "bash_dmg");
                const tpos = tgt.GetAbsOrigin();
                const enemies = findUnitEnemies(u, tpos, brad);
                UnitEventHub.dealTierWeightedAoEDamage(u, enemies, ab, bdmg, DamageTypes.PHYSICAL, 4, 0.25);
                for (let i = 0; i < enemies.length; i++) {
                    const e = enemies[i];
                    if (e !== undefined && !e.IsNull() && e.IsAlive()) {
                        e.AddNewModifier(u, ab, "modifier_stunned", { duration: 0.45 });
                    }
                }
                const fxPath =
                    m.fx !== "" && m.fx !== "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield.vpcf"
                        ? m.fx
                        : "particles/units/heroes/hero_mars/mars_shield_bash.vpcf";
                UnitEventHub.playAutoDirectionalFX(
                    fxPath,
                    m,
                    u,
                    tpos,
                    math.max(brad, dist2D(u.GetAbsOrigin(), tpos) + 96),
                    brad,
                    tgt,
                    tpos,
                    brad,
                );
            }
        } else if (tpl === "custom_status_engine_passive") {
            if (now >= this.nextIcd) {
                this.nextIcd = now + svMod(this, "icd", 1.2);
                UnitEventHub.addShield(u, svMod(this, "shield_gain"), ab);
                UnitEventHub.addFury(u, svMod(this, "fury_gain", 25), ab);
                UnitEventHub.addInjury(u, tgt, svMod(this, "injury_inflict"), ab);
            }
        }
    }

    onUnitHurt(params: ModifierInstanceEvent): void {
        if (params === undefined) {
            return;
        }
        const m = this.getSpec();
        const ab = this.GetAbility();
        const u = this.GetParent();
        if (
            m === undefined ||
            ab === undefined ||
            ab.IsNull() ||
            u === undefined ||
            u.IsNull() ||
            !UnitEventHub.isUnitInActiveCombat(u)
        ) {
            return;
        }
        const now = GameRules.GetGameTime();
        const dmg = params.damage ?? 0;
        if (dmg <= 0) {
            return;
        }

        if (m.tpl === "passive_retaliation_shell") {
            if (!u.PassivesDisabled()) {
                this.hurtHits += 1;
                this.cumDmg += dmg;
                if (this.cumDmg >= svMod(this, "cleanse_dmg")) {
                    this.cumDmg = 0;
                    u.Purge(false, true, false, true, true);
                }
                if (this.hurtHits >= svMod(this, "trigger_hits", 4) && now >= this.nextIcd) {
                    this.hurtHits = 0;
                    this.nextIcd = now + svMod(this, "icd", 1.6);
                    const rad = svMod(this, "radius", 340);
                    const rdmg = svMod(this, "retal_dmg");
                    const enemies = findUnitEnemies(u, u.GetAbsOrigin(), rad);
                    UnitEventHub.dealTierWeightedAoEDamage(
                        u,
                        enemies,
                        ab,
                        rdmg,
                        DamageTypes.PHYSICAL,
                        6,
                        0.30,
                        undefined,
                        (DamageFlag.REFLECTION | DamageFlag.NO_SPELL_AMPLIFICATION) as DamageFlag,
                    );
                    UnitEventHub.playTintedFX(
                        m.fx,
                        ParticleAttachment.ABSORIGIN_FOLLOW,
                        u,
                        u.GetAbsOrigin(),
                        m.cp15,
                        rad,
                    );
                }
            }
        } else if (m.tpl === "custom_champion_burst_gate") {
            if (ab.IsCooldownReady()) {
                if (now - this.winT > 2.0) {
                    this.winT = now;
                    this.winDmg = 0;
                }
                this.winDmg += dmg;
                if (this.winDmg >= u.GetMaxHealth() * svMod(this, "threshold_pct", 30) * 0.01) {
                    this.winDmg = 0;
                    ab.StartCooldown(m.cd > 0 ? m.cd : 14.0);
                    u.Purge(false, true, false, true, true);
                    const rad = m.rng > 0 ? m.rng : 360;
                    const sdmg = svMod(this, "shock_dmg");
                    const enemies = findUnitEnemies(u, u.GetAbsOrigin(), rad);
                    UnitEventHub.dealTierWeightedAoEDamage(u, enemies, ab, sdmg, DamageTypes.MAGICAL, 6, 0.30);
                    UnitEventHub.playTintedFX(
                        m.fx,
                        ParticleAttachment.ABSORIGIN_FOLLOW,
                        u,
                        u.GetAbsOrigin(),
                        m.cp15,
                        rad,
                    );
                }
            }
        }
    }

    onUnitDeath(_params: ModifierInstanceEvent): void {
        const g = globalThis as unknown as {
            __otInPostObjectiveRout?: boolean;
            __otSuppressVoidRuptureOnRout?: boolean;
        };
        if (g.__otInPostObjectiveRout === true || g.__otSuppressVoidRuptureOnRout === true) {
            return;
        }
        const m = this.getSpec();
        const ab = this.GetAbility();
        const u = this.GetParent();
        if (
            m === undefined ||
            ab === undefined ||
            ab.IsNull() ||
            u === undefined ||
            u.IsNull() ||
            !UnitEventHub.isUnitInActiveCombat(u, true)
        ) {
            return;
        }
        const rad = svMod(this, "nova_radius", 380);
        const ndmg = svMod(this, "nova_dmg");
        const enemies = findUnitEnemies(u, u.GetAbsOrigin(), rad);
        UnitEventHub.dealTierWeightedAoEDamage(u, enemies, ab, ndmg, DamageTypes.MAGICAL, 6, 0.30);
        UnitEventHub.playTintedFX(m.fx, ParticleAttachment.WORLDORIGIN, undefined, u.GetAbsOrigin(), m.cp15, rad);
    }

    onSpellEchoCheck(
        caster: CDOTA_BaseNPC,
        castAb: CDOTABaseAbility,
        castTgt: CDOTA_BaseNPC | undefined,
    ): void {
        const m = this.getSpec();
        const ab = this.GetAbility();
        const u = this.GetParent();
        if (
            m === undefined ||
            ab === undefined ||
            ab.IsNull() ||
            u === undefined ||
            u.IsNull() ||
            !UnitEventHub.isUnitInActiveCombat(u) ||
            !UnitEventHub.isUnitInActiveCombat(caster)
        ) {
            return;
        }
        const now = GameRules.GetGameTime();
        if (now < this.nextIcd) {
            return;
        }
        const lrad = svMod(this, "listen_radius", 950);
        if (dist2D(u.GetAbsOrigin(), caster.GetAbsOrigin()) > lrad) {
            return;
        }
        let tgt =
            castTgt !== undefined &&
            !castTgt.IsNull() &&
            castTgt.GetTeamNumber() !== u.GetTeamNumber() &&
            !isPeaceOrStandbyUnit(castTgt)
                ? castTgt
                : undefined;
        if (tgt === undefined) {
            const es = findUnitEnemies(u, u.GetAbsOrigin(), lrad + 200);
            tgt = es[0];
        }
        if (tgt === undefined) {
            return;
        }
        this.nextIcd = now + svMod(this, "icd", 1.8);
        ProjectileManager.CreateTrackingProjectile({
            Target: tgt,
            Source: u,
            Ability: ab,
            EffectName:
                m.proj !== ""
                    ? m.proj
                    : "particles/units/heroes/hero_skywrath_mage/skywrath_mage_arcane_bolt.vpcf",
            iMoveSpeed: 820,
            bDodgeable: true,
            ExtraData: { kind: "spell_echo", dmg: svMod(this, "bolt_dmg") },
        });
        const shave = svMod(this, "cdr_refund_pct", 18) * 0.01;
        if (castAb !== undefined && !castAb.IsNull() && castAb.GetCooldownTimeRemaining() > 0.2) {
            const rem = castAb.GetCooldownTimeRemaining() * (1.0 - shave);
            castAb.EndCooldown();
            castAb.StartCooldown(rem);
        }
    }
}

@registerModifier(MOD_FILE, "modifier_ot_cmd_tiny_tree")
export class modifier_ot_cmd_tiny_tree extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    OnCreated(params?: { prestige?: number; palm?: number }): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) {
            return;
        }
        const mdl = string.lower(parent.GetModelName() ?? "");
        const isPrestige =
            (params !== undefined && params.prestige === 1) ||
            string.find(mdl, "tiny_prestige", 1, true)[0] !== undefined;
        this.SetStackCount(isPrestige ? 1 : 0);
        parent.AddActivityModifier("tree");
        if (params !== undefined && params.palm === 1) {
            parent.AddActivityModifier("palm");
        }
        if (!hasEntFlag(parent, UnitFlag.OMG_PROXY)) {
            parent.RemoveGesture(GameActivity.DOTA_IDLE);
            parent.StartGestureWithPlaybackRate(GameActivity.DOTA_CAST_ABILITY_3, 3.0);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (tinyTreeGrabFuncs ??= [
            ModifierFunction.TRANSLATE_ACTIVITY_MODIFIERS,
            ModifierFunction.TRANSLATE_ATTACK_SOUND,
        ]);
    }
    GetActivityTranslationModifiers(): string {
        return "tree";
    }
    GetAttackSound(): string {
        return this.GetStackCount() === 1 ? "Hero_Tiny_Prestige.Attack" : "Hero_Tiny_Tree.Attack";
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_tiny_tree_grab")
export class mod_ot_u_tiny_tree_grab extends UnitHiddenPassiveModifier implements UnitRebindableIntrinsicModifier {
    IsPermanent(): boolean {
        return true;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    OnCreated(params: { prestige?: number; palm?: number }): void {
        if (!IsServer()) {
            return;
        }
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) {
            return;
        }
        const mdl = string.lower(parent.GetModelName() ?? "");
        const isPrestige =
            (params !== undefined && params.prestige === 1) ||
            string.find(mdl, "tiny_prestige", 1, true)[0] !== undefined;
        this.SetStackCount(isPrestige ? 1 : 0);

        parent.AddActivityModifier("tree");
        if (params !== undefined && params.palm === 1) {
            parent.AddActivityModifier("palm");
        }
        if (!hasEntFlag(parent, UnitFlag.OMG_PROXY)) {
            parent.RemoveGesture(GameActivity.DOTA_IDLE);
            parent.StartGestureWithPlaybackRate(GameActivity.DOTA_CAST_ABILITY_3, 3.0);
        }

        this.resetRoundCombatState();
    }
    rebindHubSubscriptions(): void {
        const parent = this.GetParent();
        if (IsServer() && parent !== undefined && !parent.IsNull()) {
            UnitEventHub.ensureInstalled();
            UnitEventHub.subscribeSource(parent, "ON_ATTACK_LANDED", this, this.onTreeAttackLanded);
        }
    }
    resetRoundCombatState(): void {
        this.rebindHubSubscriptions();
    }
    onTreeAttackLanded(params: ModifierAttackEvent): void {
        const parent = this.GetParent();
        const tgt = params !== undefined ? params.target : undefined;
        if (
            !isValidAttackProc(parent, tgt, undefined, false, false, false, false) ||
            !UnitEventHub.canSpawnFX()
        ) {
            return;
        }
        const pOrig = parent.GetAbsOrigin();
        const tOrig = tgt.GetAbsOrigin();
        const dir = ((tOrig - pOrig) as Vector).Normalized();
        const fx = UnitEventHub.playTintedFX(TINY_CLEAVE_FX, ParticleAttachment.ABSORIGIN_FOLLOW, tgt, tOrig);
        if (fx !== undefined) {
            ParticleManager.SetParticleControl(fx, 1, pOrig);
            ParticleManager.SetParticleControlForward(fx, 2, dir);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (tinyTreeGrabFuncs ??= [
            ModifierFunction.TRANSLATE_ACTIVITY_MODIFIERS,
            ModifierFunction.TRANSLATE_ATTACK_SOUND,
        ]);
    }
    GetActivityTranslationModifiers(): string {
        return "tree";
    }
    GetAttackSound(): string {
        return this.GetStackCount() === 1 ? "Hero_Tiny_Prestige.Attack" : "Hero_Tiny_Tree.Attack";
    }
}

export function fireDragonBreathAndPool(
    caster: CDOTA_BaseNPC,
    ab: CDOTABaseAbility,
    targetPos: Vector,
    spawnPool: boolean,
): void {
    if (!IsServer() || caster.IsNull() || !caster.IsAlive() || ab.IsNull()) {
        return;
    }
    const abName = ab.GetAbilityName();
    const meta = getUnitAbilitySpec(abName);
    const cpos = caster.GetAbsOrigin();
    const dir = aimDir2D(caster, cpos, targetPos);

    caster.StartGesture(GameActivity.DOTA_CAST_ABILITY_1);
    const coneLen = sv(ab, "cone_length", meta !== undefined && meta.rng > 0 ? meta.rng : 650);
    const endW = sv(ab, "cone_end_width", 260);
    let breathProj = meta !== undefined && meta.proj !== "" ? meta.proj : "";
    if (breathProj === "") {
        if (string.find(abName, "_09_", 1, true)[0] !== undefined || string.find(abName, "frost", 1, true)[0] !== undefined) {
            breathProj = "particles/units/heroes/hero_jakiro/jakiro_dual_breath_ice.vpcf";
        } else {
            breathProj = "particles/units/heroes/hero_dragon_knight/dragon_knight_breathe_fire.vpcf";
        }
    }

    sharedPiercingRing.alloc(coneLen / 950.0 + 1.5);
    ProjectileManager.CreateLinearProjectile({
        Ability: ab,
        EffectName: breathProj,
        vSpawnOrigin: Vector(cpos.x, cpos.y, cpos.z + 64),
        fDistance: coneLen,
        fStartRadius: 110,
        fEndRadius: endW,
        Source: caster,
        bHasFrontalCone: true,
        iUnitTargetTeam: UnitTargetTeam.ENEMY,
        iUnitTargetType: UnitTargetType.HERO + UnitTargetType.BASIC,
        vVelocity: Vector(dir.x * 950, dir.y * 950, 0),
        ExtraData: { kind: "dragon_breath", pSlot: sharedPiercingRing.slot, pGen: sharedPiercingRing.gen },
    });

    if (!spawnPool) {
        return;
    }
    let poolPt = GetGroundPosition(targetPos, caster);
    if (dist2D(cpos, poolPt) > coneLen) {
        poolPt = GetGroundPosition(
            Vector(cpos.x + dir.x * coneLen * 0.85, cpos.y + dir.y * coneLen * 0.85, cpos.z),
            caster,
        );
    }
    const poolRad = sv(ab, "pool_radius", 280);
    const poolDur = sv(ab, "pool_dur", 3.5);
    const poolDps = sv(ab, "pool_dps");
    if (poolRad <= 0 || poolDur <= 0) {
        return;
    }

    UnitEventHub.registerGroundZone("dragon_fire:" + abName, caster.GetTeamNumber(), poolPt.x, poolPt.y, poolRad, poolDur);
    const poolFx =
        meta !== undefined && meta.fx !== ""
            ? meta.fx
            : "particles/units/heroes/hero_dragon_knight/dragon_knight_shard_fireball.vpcf";
    const looping = UnitEventHub.isLoopingFX(poolFx, meta);
    if (!looping) {
        UnitEventHub.playTintedFX(poolFx, ParticleAttachment.WORLDORIGIN, undefined, poolPt, meta?.cp15, poolRad);
    }

    UnitEventHub.registerGroundDotPool({
        family: "dragon_fire_dot:" + abName,
        poolFx: looping ? poolFx : "particles/hw_fx/greevil_orange_lava_puddle.vpcf",
        poolCpRule: looping ? meta?.cpRule : "CP2_R_1_1",
        poolTint: meta?.cp15,
        caster,
        ability: ab,
        pos: poolPt,
        radius: poolRad,
        duration: poolDur,
        dps: poolDps,
        dmgType: DamageTypes.MAGICAL,
        firstTickDelay: 0.5,
        tickInterval: 1.0,
    });
}

@registerModifier(MOD_FILE, "mod_ot_u_dragon_breath_passive")
export class mod_ot_u_dragon_breath_passive extends UnitHiddenPassiveModifier implements UnitRebindableIntrinsicModifier {
    hits = 0;
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.resetRoundCombatState();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            UnitEventHub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onDragonAttack);
        }
    }
    resetRoundCombatState(): void {
        this.hits = 0;
        this.rebindHubSubscriptions();
    }
    onDragonAttack(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab)) {
            return;
        }
        this.hits += 1;
        if (this.hits >= math.max(2, svMod(this, "passive_nth_hit", 4))) {
            this.hits = 0;
            fireDragonBreathAndPool(u, ab!, tgt.GetAbsOrigin(), false);
        }
    }
}

export function triggerMartialUnleashAscension(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
    if (!IsServer() || caster.IsNull() || !caster.IsAlive() || ab.IsNull()) {
        return;
    }
    const dur = sv(ab, "dur", 6.0);
    caster.Purge(false, true, false, true, false);
    caster.AddNewModifier(caster, ab, "mod_ot_u_martial_unleash_buff", { duration: dur });
}

@registerModifier(MOD_FILE, "mod_ot_u_martial_ascension_passive")
export class mod_ot_u_martial_ascension_passive
    extends UnitHiddenPassiveModifier
    implements UnitRebindableIntrinsicModifier
{
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.resetRoundCombatState();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            UnitEventHub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onMartialAttack);
        }
    }
    resetRoundCombatState(): void {
        this.rebindHubSubscriptions();
    }
    onMartialAttack(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (
            !isValidAttackProc(u, tgt, ab) ||
            !ab!.IsCooldownReady() ||
            u.HasModifier("mod_ot_u_martial_unleash_buff")
        ) {
            return;
        }
        const m = getUnitAbilitySpec(resolveModAbName(this));
        ab!.StartCooldown(m !== undefined && m.cd > 0 ? m.cd : sv(ab, "cd", 14.0));
        triggerMartialUnleashAscension(u, ab!);
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_martial_unleash_buff")
export class mod_ot_u_martial_unleash_buff extends BaseModifier {
    private readonly healing = new HealCredit(this);
    abName?: string;
    hits = 0;

    IsDebuff(): boolean {
        return false;
    }
    GetTexture(): string {
        const sc = this.GetStackCount();
        if (sc === 2) return "sven_gods_strength";
        if (sc === 3 || sc === 6) return "dawnbreaker_luminosity";
        if (sc === 4) return "broodmother_insatiable_hunger";
        return "marci_unleash";
    }
    GetStatusEffectName(): string {
        return this.GetStackCount() === 2 ? "particles/status_fx/status_effect_gods_strength.vpcf" : "";
    }
    StatusEffectPriority(): ModifierPriority {
        return (this.GetStackCount() === 2 ? 15 : 0) as ModifierPriority;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const nm = resolveModAbName(this);
        this.hits = 0;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) {
            return;
        }
        const mdl = string.lower(p.GetModelName() ?? "");
        let mode = svMod(this, "mode", 1);
        if (mode === 3 && string.find(mdl, "dawnbreaker", 1, true)[0] !== undefined) {
            mode = 6;
        }
        this.SetStackCount(mode);

        const m = getUnitAbilitySpec(nm);
        let castFx = m !== undefined && m.fx !== "" ? m.fx : "";
        if (mode === 2) {
            p.StartGesture(GameActivity.DOTA_OVERRIDE_ABILITY_4);
            if (castFx === "") castFx = "particles/units/heroes/hero_sven/sven_spell_gods_strength.vpcf";
        } else if (mode === 5) {
            p.StartGesture(GameActivity.DOTA_CAST_ABILITY_1);
            if (castFx === "") castFx = "particles/units/heroes/hero_jakiro/jakiro_liquid_fire_explosion.vpcf";
        } else if (castFx === "") {
            castFx = "particles/units/heroes/hero_marci/marci_unleash_cast.vpcf";
        }
        UnitEventHub.playTintedFX(castFx, ParticleAttachment.ABSORIGIN_FOLLOW, p, p.GetAbsOrigin(), m?.cp15, 280);
        UnitEventHub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onFlurryStrike);
    }
    onFlurryStrike(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab, false, false, false)) {
            return;
        }
        const mode = this.GetStackCount();
        const baseDmg = params.damage ?? u.GetAverageTrueAttackDamage(tgt);
        this.hits += 1;

        if (mode === 2) {
            const pRad = svMod(this, "pulse_radius", 320);
            const tpos = tgt.GetAbsOrigin();
            UnitEventHub.dealSpatialSplash(u, tpos, pRad, ab, baseDmg * 0.45, DamageTypes.PHYSICAL, tgt);
            UnitEventHub.playDirectionalFX(
                "particles/units/heroes/hero_sven/sven_spell_great_cleave_gods_strength.vpcf",
                u,
                tpos,
                undefined,
                pRad,
                pRad,
            );
        } else if (mode === 4) {
            this.healing.heal(u, baseDmg * 0.45, ab);
            applyUnitSlow(u, tgt, ab, 2.0, 30);
        } else if (mode === 5) {
            UnitEventHub.dealSpatialSplash(u, tgt.GetAbsOrigin(), 260, ab, baseDmg * 0.35, DamageTypes.PURE, tgt);
        } else if (this.hits >= 4) {
            this.hits = 0;
            const pRad = svMod(this, "pulse_radius", 320);
            const pDmg = svMod(this, "pulse_dmg");
            const es = findUnitEnemies(u, tgt.GetAbsOrigin(), pRad);
            UnitEventHub.dealTierWeightedAoEDamage(u, es, ab, pDmg, DamageTypes.MAGICAL, 4, 0.25);
            for (let i = 0; i < es.length; i++) {
                const e = es[i];
                if (e !== undefined) {
                    applyUnitSlow(u, e, ab, 2.0, 35);
                }
            }
            UnitEventHub.playTintedFX(
                "particles/units/heroes/hero_marci/marci_unleash_pulse.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                tgt,
                tgt.GetAbsOrigin(),
                undefined,
                pRad,
            );
        }
    }
    OnDestroy(): void {
        if (IsServer()) {
            UnitEventHub.unsubscribeMod(this.GetParent(), this);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (martialUnleashFuncs ??= [
            ModifierFunction.TRANSLATE_ACTIVITY_MODIFIERS,
        ]);
    }
    GetActivityTranslationModifiers(): string {
        const sc = this.GetStackCount();
        if (sc === 2) return "sven_warcry";
        if (sc === 3) return "focusfire";
        if (sc === 4) return "chase";
        if (sc === 6) return "crit_buff";
        if (sc === 5) return "";
        return "unleash";
    }
}

function fireEtherealTwinShot(u: CDOTA_BaseNPC, primaryTgt: CDOTA_BaseNPC, ab: CDOTABaseAbility, baseDmg: number): void {
    const m = getUnitAbilitySpec(ab.GetAbilityName());
    const extraR = sv(ab, "extra_search_range", 150);
    const searchR = math.max(380, u.Script_GetAttackRange() + extraR);
    const pct = sv(ab, "second_target_dmg_pct", 85);
    const shotDmg = baseDmg * pct * 0.01;
    u.StartGesture(GameActivity.DOTA_CAST_ABILITY_3);

    const es = findUnitEnemies(u, u.GetAbsOrigin(), searchR);
    let secTgt: CDOTA_BaseNPC | undefined;
    for (let i = 0; i < es.length; i++) {
        if (es[i] !== primaryTgt) {
            secTgt = es[i];
            break;
        }
    }
    const hitTgt = secTgt ?? primaryTgt;
    const projFx =
        m !== undefined && m.proj !== ""
            ? m.proj
            : "particles/units/heroes/hero_muerta/muerta_gunslinger.vpcf";
    ProjectileManager.CreateTrackingProjectile({
        Target: hitTgt,
        Source: u,
        Ability: ab,
        EffectName: projFx,
        iMoveSpeed: 1150,
        bDodgeable: true,
        ExtraData: { kind: "ethereal_twin_shot", dmg: shotDmg },
    });
}

@registerModifier(MOD_FILE, "mod_ot_u_ethereal_gunslinger_passive")
export class mod_ot_u_ethereal_gunslinger_passive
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
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            UnitEventHub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onGunslingerHit);
        }
    }
    resetRoundCombatState(): void {
        this.hits = 0;
        this.rebindHubSubscriptions();
    }
    onGunslingerHit(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab) || u.HasModifier("mod_ot_u_ethereal_veil_buff")) {
            return;
        }
        this.hits += 1;
        if (this.hits >= math.max(2, svMod(this, "nth_shot", 2))) {
            this.hits = 0;
            const baseDmg = params.damage ?? u.GetAverageTrueAttackDamage(tgt);
            fireEtherealTwinShot(u, tgt, ab!, baseDmg);
            const veilDur = svMod(this, "veil_dur", svMod(this, "dur", 5.0));
            if (veilDur > 0) {
                u.AddNewModifier(u, ab, "mod_ot_u_ethereal_veil_buff", { duration: veilDur });
            }
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_ethereal_veil_buff")
export class mod_ot_u_ethereal_veil_buff extends BaseModifier {
    private readonly healing = new HealCredit(this);
    abName?: string;
    glowFx?: ParticleID;
    private siphonDps = 0;
    private siphonRadius = 340;

    IsDebuff(): boolean {
        return false;
    }
    GetTexture(): string {
        return "muerta_pierce_the_veil";
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_ghost.vpcf";
    }
    StatusEffectPriority(): ModifierPriority {
        return 15 as ModifierPriority;
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const nm = resolveModAbName(this);
        const p = this.GetParent();
        const m = getUnitAbilitySpec(nm);
        if (p !== undefined && !p.IsNull()) {
            this.glowFx = UnitEventHub.attachTintedFX(
                "particles/units/heroes/hero_muerta/muerta_pierce_the_veil_spell_amp_bonus_glow.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                p,
                p.GetAbsOrigin(),
                m?.cp15,
            );
            UnitEventHub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onVeilAttack);
            this.siphonDps = svMod(this, "siphon_dps");
            this.siphonRadius = svMod(this, "radius", 340);
            if (this.siphonDps > 0) {
                this.StartIntervalThink(1.0);
            }
        }
    }
    onVeilAttack(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (!isValidAttackProc(u, tgt, ab, false)) {
            return;
        }
        fireEtherealTwinShot(u, tgt, ab!, params.damage ?? u.GetAverageTrueAttackDamage(tgt));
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
        const sDps = this.siphonDps;
        const es = findUnitEnemies(u, u.GetAbsOrigin(), this.siphonRadius);
        if (es.length > 0 && sDps > 0) {
            UnitEventHub.dealSafeDamage(u, es[0], ab, sDps, DamageTypes.MAGICAL);
            this.healing.heal(u, sDps * 0.75, ab);
        }
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        if (this.glowFx !== undefined) {
            UnitEventHub.destroyFX(this.glowFx, false);
            this.glowFx = undefined;
        }
        UnitEventHub.unsubscribeMod(this.GetParent(), this);
    }
}

export function triggerOverclockMortarBarrage(caster: CDOTA_BaseNPC, ab: CDOTABaseAbility): void {
    if (!IsServer() || caster.IsNull() || !caster.IsAlive() || ab.IsNull()) {
        return;
    }
    const abName = ab.GetAbilityName();
    const meta = getUnitAbilitySpec(abName);
    const mdl = string.lower(caster.GetModelName() ?? "");
    const isShredder = string.find(mdl, "shredder", 1, true)[0] !== undefined;
    caster.StartGesture(isShredder ? GameActivity.DOTA_CAST_ABILITY_1 : GameActivity.DOTA_CAST_ABILITY_3);

    const dur = sv(ab, "overclock_dur", sv(ab, "dur", 4.5));
    caster.AddNewModifier(caster, ab, "mod_ot_u_overclock_artillery", { duration: dur });

    const mCount = math.min(5, math.max(1, sv(ab, "mortar_count", 3)));
    const mRad = sv(ab, "mortar_radius", 240);
    const mDmg = sv(ab, "mortar_dmg");
    const maxR = meta !== undefined && meta.rng > 0 ? meta.rng : 850;
    const cpos = caster.GetAbsOrigin();
    const enemies = findUnitEnemies(caster, cpos, maxR);
    const flareFx =
        meta !== undefined && meta.fx !== ""
            ? meta.fx
            : "particles/units/heroes/hero_rattletrap/rattletrap_rocket_flare_explosion.vpcf";

    for (let i = 0; i < mCount; i++) {
        let impactPt: Vector;
        if (enemies.length > 0) {
            const pick = enemies[i % enemies.length];
            impactPt = GetGroundPosition((pick.GetAbsOrigin() + RandomVector(45)) as Vector, caster);
        } else {
            impactPt = GetGroundPosition(
                (cpos + ((caster.GetForwardVector() * (320 + i * 160)) as Vector)) as Vector,
                caster,
            );
        }
        const delay = 0.45 + i * 0.22;
        UnitEventHub.registerDelayedAoEZone({
            family: "mortar:" + abName,
            caster,
            ability: ab,
            pos: impactPt,
            radius: mRad,
            delay,
            damage: mDmg,
            dmgType: DamageTypes.MAGICAL,
            slowDur: 2.0,
            slowPct: 25,
            impactVfx: flareFx,
            impactForceTimed: false,
            impactFxDur: 0.85,
            impactCp15: meta?.cp15,
        });
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_overclock_artillery_passive")
export class mod_ot_u_overclock_artillery_passive
    extends UnitHiddenPassiveModifier
    implements UnitRebindableIntrinsicModifier
{
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        resolveModAbName(this);
        this.resetRoundCombatState();
    }
    rebindHubSubscriptions(): void {
        if (IsServer()) {
            UnitEventHub.subscribeSource(this.GetParent(), "ON_ATTACK_LANDED", this, this.onMechAttack);
        }
    }
    resetRoundCombatState(): void {
        this.rebindHubSubscriptions();
    }
    onMechAttack(params: ModifierAttackEvent): void {
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params !== undefined ? params.target : undefined;
        if (
            !isValidAttackProc(u, tgt, ab) ||
            !ab!.IsCooldownReady() ||
            u.HasModifier("mod_ot_u_overclock_artillery")
        ) {
            return;
        }
        const m = getUnitAbilitySpec(resolveModAbName(this));
        ab!.StartCooldown(m !== undefined && m.cd > 0 ? m.cd : sv(ab, "cd", 14.0));
        triggerOverclockMortarBarrage(u, ab!);
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_overclock_artillery")
export class mod_ot_u_overclock_artillery extends BaseModifier {
    abName?: string;
    buffFx?: ParticleID;

    IsDebuff(): boolean {
        return false;
    }
    GetTexture(): string {
        return "rattletrap_overclocking";
    }
    OnCreated(): void {
        if (!IsServer()) {
            return;
        }
        const nm = resolveModAbName(this);
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) {
            return;
        }
        const mdl = string.lower(p.GetModelName() ?? "");
        const isShredder = string.find(mdl, "shredder", 1, true)[0] !== undefined;
        this.SetStackCount(isShredder ? 2 : 1);

        const m = getUnitAbilitySpec(nm);
        this.buffFx = UnitEventHub.attachTintedFX(
            "particles/units/heroes/hero_rattletrap/clock_overclock_buff.vpcf",
            ParticleAttachment.ABSORIGIN_FOLLOW,
            p,
            p.GetAbsOrigin(),
            m?.cp15,
        );
        this.StartIntervalThink(math.max(0.35, svMod(this, "shrapnel_interval", 0.7)));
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
        const sRad = svMod(this, "shrapnel_radius", 275);
        const sDmg = svMod(this, "shrapnel_dmg");
        const isShredder = this.GetStackCount() === 2;
        const es = findUnitEnemies(u, u.GetAbsOrigin(), sRad);
        if (es.length > 0) {
            for (let i = 0; i < es.length; i++) {
                UnitEventHub.dealSafeDamage(
                    u,
                    es[i],
                    ab,
                    sDmg,
                    isShredder ? DamageTypes.PURE : DamageTypes.MAGICAL,
                );
            }
            if (isShredder) {
                UnitEventHub.playTintedFX(
                    "particles/units/heroes/hero_shredder/shredder_whirling_death.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    u,
                    u.GetAbsOrigin(),
                    undefined,
                    sRad,
                );
            }
        }
    }
    OnDestroy(): void {
        if (IsServer() && this.buffFx !== undefined) {
            UnitEventHub.destroyFX(this.buffFx, false);
            this.buffFx = undefined;
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (overclockArtilleryFuncs ??= [
            ModifierFunction.TRANSLATE_ACTIVITY_MODIFIERS,
        ]);
    }
    GetActivityTranslationModifiers(): string {
        return this.GetStackCount() === 2 ? "chakram" : "jetpack";
    }
}
