import { UNIT_COMBAT } from "../../shared/client_modifier_tuning_generated";
import { BaseModifier, registerModifier } from "../../lib/dota_ts_adapter";
import { UnitFlag, hasEntFlag } from "../../core/unit_state_soa";
import type { UnitEventHub as UnitEventHubType, UnitRebindableIntrinsicModifier } from "../combat_event_hub";
import type { UnitAbilitySpec } from "units/data/ability_specs";
import {
    EMPTY_FUNCS,
    UNIT_DR_BIT_DIR_BULWARK,
    UnitHiddenPassiveModifier,
    clearScratch,
    computeDagAdditiveDrPct,
    dist2D,
    findUnitEnemies,
    getUnitAbilitySpec,
    hasOtherUnitEnemyNear,
    isValidAttackProc,
    resolveModAbName,
    setUnitDrBuffBit,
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
 * Tier-1 passive-host, weapon passives, and Boss overclock modifiers (`units/abilities/unit_mod_passives.ts`).
 */

const MOD_FILE = "units/abilities/unit_mod_passives.lua";

const MAX_PSI_FX_BEAMS_PER_ATTACK = 6;
const SINGLE_TARGET_IMPACT_RADIUS = 110;
const TINY_CLEAVE_FX = "particles/units/heroes/hero_tiny/tiny_craggy_cleave.vpcf";

const scratchPsiVictims: CDOTA_BaseNPC[] = [];
const scratchPsiAlong: number[] = [];

let tinyTreeGrabFuncs: ModifierFunction[] | undefined;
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
        };
    }
    return passiveHostFuncMap[tpl] ?? EMPTY_FUNCS;
}

@registerModifier(MOD_FILE, "mod_ot_u_passive_host")
export class mod_ot_u_passive_host extends UnitHiddenPassiveModifier implements UnitRebindableIntrinsicModifier {
    hurtHits = 0;
    cumDmg = 0;
    winDmg = 0;
    winT = 0;
    nextIcd = 0;
    nextBash = 0;
    private ownsDirBulwarkDrBit = false;
    private dirBulwarkCached = false;
    private dirBulwarkFrontCos = 0.42261826;
    private dirBulwarkFrontDr = 40;
    private dirBulwarkSideDr = 20;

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

        if (tpl === "proc_psi_spill_lance" || tpl === "custom_directional_bulwark") {
            UnitEventHub.subscribeSource(u, "ON_ATTACK_LANDED", this, this.onUnitAttack);
        }
        if (tpl === "passive_retaliation_shell" || tpl === "custom_champion_burst_gate") {
            UnitEventHub.subscribeTarget(u, "ON_TAKEDAMAGE", this, this.onUnitHurt);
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
        this.hurtHits = 0;
        this.cumDmg = 0;
        this.winDmg = 0;
        this.winT = 0;
        this.nextIcd = 0;
        this.nextBash = 0;
        this.rebindHubSubscriptions();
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
        if (m === undefined || m.tpl !== "passive_keen_desolate") {
            return 0;
        }
        const u = this.GetParent();
        const ab = this.GetAbility();
        const tgt = params.target;
        if (params.attacker !== u || !isValidAttackProc(u, tgt, ab, true, true, true, false)) {
            return 0;
        }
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

        if (tpl === "proc_psi_spill_lance") {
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
