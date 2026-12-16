/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`)
 * Roster-Wide Custom-Mode Compatibility Audit Fixes & Native Overhauls:
 *   1. Full `0`-Tree Arena Compatibility (`hoodwink_bushwhack`, `furion_force_of_nature`, `tiny_tree_grab`, `monkey_king_tree_dance`, `treant_eyes_in_the_forest`)
 *   2. Solo-Boss Isolation Guarantees (`arc_warden_flux` un-muted solo bonus on isolated Bosses even near Boss Constructs)
 */

import { BaseModifier, registerModifier } from "../../lib/dota_ts_adapter";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";

const MOD_FILE = "units/abilities/ot_overhaul_phase4.lua";

interface LazyAbilityMicro {
    markDynamicTreesActive?: (untilTime: number) => void;
}

const P4 = {
    abilityMicro: undefined as LazyAbilityMicro | undefined,
    abilityMicroTried: false,
    zeroTreeFuncs: undefined as ModifierFunction[] | undefined,
    canopyFuncs: undefined as ModifierFunction[] | undefined,
};

const P4_FFI = {
    srvRequire<T>(this: void, modName: string): T {
        return require(modName) as T;
    },
};

function notifyDynamicTrees(durationSec: number): void {
    if (!Tw.IS_SRV) return;
    if (!P4.abilityMicroTried) {
        P4.abilityMicroTried = true;
        const [ok, mod] = pcall(P4_FFI.srvRequire, "units.ai.unit_ability_micro");
        if (ok && mod !== undefined) {
            P4.abilityMicro = mod as LazyAbilityMicro;
        }
    }
    P4.abilityMicro?.markDynamicTreesActive?.(GameRules.GetGameTime() + durationSec);
}

function pickSafeTreePosBeside(unit: CDOTA_BaseNPC, dist: number): Vector {
    const org = unit.GetAbsOrigin();
    const fwd = unit.GetForwardVector();
    const rx = fwd.y;
    const ry = -fwd.x;
    const dirXs = [rx, -rx, fwd.x * 0.7 + rx * 0.7, fwd.x * 0.7 - rx * 0.7, -fwd.x];
    const dirYs = [ry, -ry, fwd.y * 0.7 + ry * 0.7, fwd.y * 0.7 - ry * 0.7, -fwd.y];
    for (let i = 0; i < dirXs.length; i++) {
        const cand = GetGroundPosition(Vector(org.x + dirXs[i] * dist, org.y + dirYs[i] * dist, org.z), unit);
        if (GridNav.IsTraversable(cand) && !GridNav.IsBlocked(cand)) {
            return cand;
        }
    }
    return GetGroundPosition(Vector(org.x + rx * dist, org.y + ry * dist, org.z), unit);
}

function seedForceOfNatureTreesAt(caster: CDOTA_BaseNPC, center: Vector, ringRad: number, durationSec: number): void {
    const gCenter = GetGroundPosition(center, caster);
    const casterPos = caster.GetAbsOrigin();
    let spawned = 0;
    for (let i = 0; i < 5; i++) {
        const ang = (2.0 * math.pi * i) / 5.0;
        const tx = gCenter.x + math.cos(ang) * ringRad;
        const ty = gCenter.y + math.sin(ang) * ringRad;
        const dx = tx - casterPos.x;
        const dy = ty - casterPos.y;
        if (dx * dx + dy * dy < 64 * 64) continue;
        const tPos = GetGroundPosition(Vector(tx, ty, gCenter.z), caster);
        if (GridNav.IsTraversable(tPos) && !GridNav.IsBlocked(tPos)) {
            CreateTempTree(tPos, durationSec);
            spawned += 1;
        }
    }
    if (spawned === 0) {
        CreateTempTree(pickSafeTreePosBeside(caster, 160), durationSec);
    }
    notifyDynamicTrees(durationSec);
}

@registerModifier(MOD_FILE)
export class modifier_ot_phase4_bushwhack_tree_seed extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const hub = Tw.getItemEventHub();
        if (p !== undefined && !p.IsNull() && hub !== undefined) {
            hub.subscribeSource(p, "ON_ABILITY_FULLY_CAST", this, this.onCast, true);
        }
    }
    private onCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "hoodwink_bushwhack") return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return;
        const anchor = Oh.resolveTangibleAllyAnchor(p);
        const anchorPos = anchor.GetAbsOrigin();
        const pos = GetGroundPosition(params.ability.GetCursorPosition(), anchor);
        if (GridNav.IsNearbyTree(pos, 265, false)) return;

        const dist = ((pos - anchorPos) as Vector).Length2D();
        const delay = math.max(0, dist / 1200.0 - 0.06);
        if (delay <= 0.03) {
            CreateTempTree(pos, 6.0);
            notifyDynamicTrees(6.0);
        } else {
            Oh.scheduleOverhaulTimer(delay, () => {
                if (p.IsNull() || !Oh.isActiveCombatOrFreePractice(p)) return undefined;
                if (!GridNav.IsNearbyTree(pos, 265, false)) {
                    CreateTempTree(pos, 6.0);
                    notifyDynamicTrees(6.0);
                }
                return undefined;
            });
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("hoodwink_bushwhack", "modifier_ot_phase4_bushwhack_tree_seed");

@registerModifier(MOD_FILE)
export class modifier_ot_phase4_zero_tree_provider extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.StartIntervalThink(1.5);
    }
    DeclareFunctions(): ModifierFunction[] {
        return (P4.zeroTreeFuncs ??= [ModifierFunction.ON_ABILITY_START]);
    }
    OnAbilityStart(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params === undefined || params.ability === undefined || params.ability.IsNull()) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || params.unit !== p) return;
        const abName = params.ability.GetAbilityName();
        if (abName === "furion_force_of_nature") {
            const cPos = params.ability.GetCursorPosition();
            if (!GridNav.IsNearbyTree(cPos, 240, false)) {
                seedForceOfNatureTreesAt(Oh.resolveTangibleAllyAnchor(p), cPos, 110, 4.0);
            }
        }
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || !Oh.isActiveCombatOrFreePractice(p)) return;
        const anchor = Oh.resolveTangibleAllyAnchor(p);
        if (anchor.IsNull() || !anchor.IsAlive()) return;
        const anchorPos = anchor.GetAbsOrigin();

        const fonAb = p.FindAbilityByName("furion_force_of_nature");
        if (fonAb !== undefined && !fonAb.IsNull() && fonAb.GetLevel() > 0 && fonAb.IsActivated() && fonAb.IsCooldownReady()) {
            const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), anchorPos, 1600, false);
            const near = Oh.pickClosestEnemy(enemies, anchorPos.x, anchorPos.y);
            let seedCenter: Vector;
            if (near !== undefined) {
                const ep = near.GetAbsOrigin();
                const dx = ep.x - anchorPos.x;
                const dy = ep.y - anchorPos.y;
                const d = math.sqrt(dx * dx + dy * dy);
                if (d > 1100 && d > 1) {
                    seedCenter = Vector(anchorPos.x + (dx / d) * 1100, anchorPos.y + (dy / d) * 1100, anchorPos.z);
                } else {
                    seedCenter = ep;
                }
            } else {
                const fwd = anchor.GetForwardVector();
                seedCenter = Vector(anchorPos.x + fwd.x * 260, anchorPos.y + fwd.y * 260, anchorPos.z);
            }
            if (!GridNav.IsNearbyTree(seedCenter, 320, true)) {
                seedForceOfNatureTreesAt(anchor, seedCenter, 130, 4.0);
            }
        }

        let localTreeDur = 0;
        const tinyAb = p.FindAbilityByName("tiny_tree_grab");
        if (
            tinyAb !== undefined &&
            !tinyAb.IsNull() &&
            tinyAb.GetLevel() > 0 &&
            tinyAb.IsActivated() &&
            tinyAb.IsCooldownReady() &&
            !anchor.HasModifier("modifier_tiny_tree_grab")
        ) {
            localTreeDur = math.max(localTreeDur, 4.0);
        }
        const eyesAb = p.FindAbilityByName("treant_eyes_in_the_forest");
        if (
            eyesAb !== undefined &&
            !eyesAb.IsNull() &&
            eyesAb.GetLevel() > 0 &&
            eyesAb.IsActivated() &&
            eyesAb.IsCooldownReady()
        ) {
            localTreeDur = math.max(localTreeDur, 90.0);
        }

        if (localTreeDur > 0 && !GridNav.IsNearbyTree(anchorPos, 320, true)) {
            const treePos = pickSafeTreePosBeside(anchor, 160);
            CreateTempTree(treePos, localTreeDur);
            notifyDynamicTrees(localTreeDur);
        }
    }
}
Oh.registerIntrinsicOverhaulHook("furion_force_of_nature", "modifier_ot_phase4_zero_tree_provider");
Oh.registerIntrinsicOverhaulHook("tiny_tree_grab", "modifier_ot_phase4_zero_tree_provider");
Oh.registerIntrinsicOverhaulHook("treant_eyes_in_the_forest", "modifier_ot_phase4_zero_tree_provider");

@registerModifier(MOD_FILE)
export class modifier_ot_phase4_flux_boss_guarantee extends BaseModifier {
    private watchedBosses: CDOTA_BaseNPC[] = [];

    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.watchedBosses = [];
        Tw.getItemEventHub()?.subscribeSource(this.GetParent(), "ON_ABILITY_FULLY_CAST", this, this.onParentAbilityCast, true);
    }
    private trackBoss(boss: CDOTA_BaseNPC): void {
        if (this.watchedBosses.indexOf(boss) < 0) {
            this.watchedBosses.push(boss);
        }
        this.StartIntervalThink(0.5);
    }
    private onParentAbilityCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "arc_warden_flux") return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return;
        const tgt =
            params.target !== undefined && !params.target.IsNull()
                ? params.target
                : params.ability.GetCursorTarget();
        if (tgt !== undefined && !tgt.IsNull() && tgt.IsAlive() && Oh.isBossUnit(tgt)) {
            this.trackBoss(tgt);
            return;
        }
        const anchor = Oh.resolveTangibleAllyAnchor(p);
        const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), anchor.GetAbsOrigin(), 1800, true);
        for (let i = 0; i < enemies.length; i++) {
            const boss = enemies[i];
            if (boss !== undefined && !boss.IsNull() && boss.IsAlive() && Oh.isBossUnit(boss) && boss.HasModifier("modifier_arc_warden_flux")) {
                this.trackBoss(boss);
            }
        }
    }
    OnIntervalThink(): void {
        if (!Tw.IS_SRV) return;
        const p = this.GetParent();
        const ab = this.GetAbility();
        if (p === undefined || p.IsNull() || ab === undefined || ab.IsNull() || !Oh.isActiveCombatOrFreePractice(p)) {
            this.watchedBosses.length = 0;
            this.StartIntervalThink(-1);
            return;
        }

        const anchor = Oh.resolveTangibleAllyAnchor(p);
        const soaFlags2 = (globalThis as unknown as { __otUnitStateSoA?: { flags2?: Record<number, number> } }).__otUnitStateSoA?.flags2;
        const muteRad = math.max(175, Oh.posOr(ab.GetSpecialValueFor("search_radius"), 225));

        for (let i = this.watchedBosses.length - 1; i >= 0; i--) {
            const boss = this.watchedBosses[i];
            if (boss === undefined || boss.IsNull() || !boss.IsAlive()) {
                this.watchedBosses.splice(i, 1);
                continue;
            }
            const fluxMod = boss.FindModifierByName("modifier_arc_warden_flux");
            if (fluxMod === undefined || fluxMod.IsNull()) {
                this.watchedBosses.splice(i, 1);
                continue;
            }
            const modCaster = fluxMod.GetCaster();
            if (modCaster !== p && modCaster !== anchor) {
                this.watchedBosses.splice(i, 1);
                continue;
            }

            const bp = boss.GetAbsOrigin();
            const nearBoss = FindUnitsInRadius(
                boss.GetTeamNumber(),
                bp,
                undefined,
                muteRad,
                UnitTargetTeam.FRIENDLY,
                UnitTargetType.HERO + UnitTargetType.BASIC + UnitTargetType.OTHER,
                UnitTargetFlags.INVULNERABLE,
                FindOrder.ANY,
                false,
            );
            let realAlliesNear = 0;
            let constructBlockersNear = 0;
            for (let k = 0; k < nearBoss.length; k++) {
                const other = nearBoss[k];
                if (
                    other === undefined ||
                    other.IsNull() ||
                    !other.IsAlive() ||
                    other === boss ||
                    other.IsBuilding() ||
                    other.IsOther() ||
                    other.IsInvulnerable()
                ) {
                    continue;
                }
                const oIdx = Oh.entIdxOf(other);
                const isConstruct = !other.IsOther() && !other.IsInvulnerable() && oIdx >= 0 && ((soaFlags2?.[oIdx] ?? 0) & 64) !== 0;
                if (isConstruct) constructBlockersNear += 1;
                else realAlliesNear += 1;
            }
            if (realAlliesNear === 0 && constructBlockersNear > 0) {
                const dps = math.max(Oh.hook.gleamMinDps, ab.GetSpecialValueFor("damage_per_second"));
                Oh.dealOverhaulSpellDamage(p, boss, ab, dps * 0.5, DamageTypes.MAGICAL);
            }
        }
        if (this.watchedBosses.length === 0) {
            this.StartIntervalThink(-1);
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
        this.watchedBosses.length = 0;
    }
}
Oh.registerIntrinsicOverhaulHook("arc_warden_flux", "modifier_ot_phase4_flux_boss_guarantee");

@registerModifier(MOD_FILE)
export class modifier_ot_phase4_canopy_innates extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPermanent(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.subscribeSource(this.GetParent(), "ON_ABILITY_FULLY_CAST", this, this.onParentAbilityCast, true);
    }
    private onParentAbilityCast(params: ModifierAbilityEvent): void {
        if (!Tw.IS_SRV || params.ability === undefined || params.ability.IsNull()) return;
        if (params.ability.GetAbilityName() !== "shredder_whirling_death") return;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return;
        const ab = params.ability;
        const anchor = Oh.resolveTangibleAllyAnchor(p);
        const anchorPos = anchor.GetAbsOrigin();
        const whirlingRad = math.max(250, Oh.posOr(ab.GetSpecialValueFor("whirling_radius"), 325));
        if (GridNav.IsNearbyTree(anchorPos, whirlingRad, false)) return;

        const treeBonusDmg = math.max(Oh.hook.canopyTreeMinDamage, ab.GetSpecialValueFor("tree_damage_scale"));
        const enemies = Oh.queryOverhaulEnemies(p.GetTeamNumber(), anchorPos, whirlingRad, true);
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (e === undefined || e.IsNull() || !e.IsAlive() || !Oh.isHeroTargetEligible(e)) continue;
            Oh.dealOverhaulSpellDamage(p, e, ab, treeBonusDmg, DamageTypes.PURE);
        }
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        Tw.getItemEventHub()?.unsubscribeMod(this.GetParent(), this);
    }
}
Oh.registerIntrinsicOverhaulHook("shredder_whirling_death", "modifier_ot_phase4_canopy_innates");
