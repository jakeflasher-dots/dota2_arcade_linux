/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * A single round-bound Spirit Bear (`ot_lone_druid_spirit_bear`) + Guardian Bond innate (`ot_lone_druid_spirit_link`).
 * Only the owner has a trained kit, inventory, Forge ledger and relics. The bear wears the owner's hero body
 * so native hero spells can safely be issued from its own position.
 */
import { BaseAbility, BaseModifier, registerAbility, registerModifier } from "../../lib/dota_ts_adapter";
import type { CombatRuntimeHost } from "../../core/combat_runtime_host";
import { UnitFlag, UnitFlag2, UnitStateSoA as S, hasUnitFlag2, setUnitFlag, setUnitFlag2, uEntIdx } from "../../core/unit_state_soa";
import type { SpiritBearAmounts, SpiritBearBuild } from "../../core/spirit_bear_stats";

interface SpiritBearRuntimeHost extends CombatRuntimeHost {
    spawningManagedExtraDepth?: number;
    pushCombatExtraUnique?(unit: CDOTA_BaseNPC): void;
    pushSpawnedEnemyUnique?(unit: CDOTA_BaseNPC): void;
    damageHub?: {
        RegisterUnit(opts: {
            unit: CDOTA_BaseNPC;
            team: DotaTeam;
            statKey: string;
            isHero: boolean;
            grantAttackMana: boolean;
            clampOneHp: boolean;
        }): void;
    };
}
import { HealCredit } from "../../shared/health_credit";
import { packNumbers, unpackNumbers } from "../../shared/number_wire";
import { summonModel } from "../../data/cosmetic_vfx_generated";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";
import { SpiritBearMirror } from "./ot_overhaul_bex";

const FILE = "units/abilities/ot_overhaul_druid.lua";
const BEAR = "lone_druid_guardian_bear";
const LINK = "lone_druid_spirit_link";
const bearFunctions = [ModifierFunction.MANACOST_PERCENTAGE_STACKING, ModifierFunction.TOOLTIP];
const linkFunctions = [
    ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
    ModifierFunction.TOOLTIP,
    ModifierFunction.TOOLTIP2,
];

function hasDruidScepter(unit: CDOTA_BaseNPC | undefined): boolean {
    if (unit === undefined || unit.IsNull()) return false;
    if (unit.HasScepter() || unit.HasModifier("modifier_item_ultimate_scepter_consumed")) return true;
    if (!Tw.IS_SRV) return false;
    const anchor = Oh.resolveTangibleAllyAnchor(unit);
    return anchor !== unit && !anchor.IsNull() && (anchor.HasScepter() || anchor.HasModifier("modifier_item_ultimate_scepter_consumed"));
}

function linkVal(ab: CDOTABaseAbility | undefined, key: string, fb: number): number {
    const v = Oh.getOverhaulVal(ab, LINK, key);
    if (v !== 0 || Oh.hasOverhaulValKey(LINK, key)) return v;
    return fb;
}

function midpoint(a: Vector, b: Vector): Vector {
    return Vector((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, (a.z + b.z) * 0.5 + 48);
}

// ============================================================================
// 1. GUARDIAN BOND INNATE — `ot_lone_druid_spirit_link` (RD + solo-adapted Scepter)
// ============================================================================

@registerAbility("ot_lone_druid_spirit_link")
export class ot_lone_druid_spirit_link extends BaseAbility {
    GetIntrinsicModifierName(): string {
        return "modifier_ot_oh_spirit_link";
    }
    OnUpgrade(): void {
        if (!IsServer()) return;
        const mod = this.GetCaster().FindModifierByName("modifier_ot_oh_spirit_link") as
            | modifier_ot_oh_spirit_link
            | undefined;
        if (mod && !mod.IsNull()) mod.refreshShare();
    }
}

@registerModifier(FILE)
export class modifier_ot_oh_spirit_link extends BaseModifier {
    private bear?: CDOTA_BaseNPC;
    private credit?: HealCredit;
    private cachedSharePct = 0;
    private cachedRedirectPct = 0;
    private cachedShareRev = -1;
    private cachedScepter = false;
    private redirecting = false;
    private lastDmgRec = -1;
    private lastDmgRet = 0;
    private lastShaveAt = -99;
    private lastToDruidFxAt = -99;
    private lastToBearFxAt = -99;
    private readonly txScratch: { ls: number; red: number } = { ls: 0, red: 0 };

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    GetTexture(): string {
        return "lone_druid_spirit_link";
    }
    DeclareFunctions(): ModifierFunction[] {
        return linkFunctions;
    }
    OnTooltip(): number {
        return this.txScratch.ls;
    }
    OnTooltip2(): number {
        return this.txScratch.red;
    }
    AddCustomTransmitterData(): { ls: number; red: number } {
        return packNumbers(this.txScratch);
    }
    HandleCustomTransmitterData(data?: { ls?: number; red?: number }): void {
        const u = unpackNumbers(data);
        if (u?.ls !== undefined) this.txScratch.ls = u.ls;
        if (u?.red !== undefined) this.txScratch.red = u.red;
    }

    private isBearAlive(): boolean {
        const bear = this.bear;
        return bear !== undefined && !bear.IsNull() && bear.IsAlive() && !Oh.isUnitDefeatedOrDead(bear);
    }

    refreshShare(): number {
        if (!Tw.IS_SRV) return this.txScratch.ls * 0.01;
        const owner = this.GetParent();
        const ab = this.GetAbility();
        const scepter = hasDruidScepter(owner);
        const lsPct = scepter
            ? math.max(0, linkVal(ab, "scepter_lifesteal_pct", 50))
            : math.max(0, linkVal(ab, "shared_lifesteal_pct", 25));
        const redPct = this.isBearAlive()
            ? scepter
                ? math.max(0, math.min(50, linkVal(ab, "scepter_redirect_pct", 25)))
                : math.max(0, math.min(50, linkVal(ab, "damage_redirect_pct", 15)))
            : 0;
        this.cachedSharePct = lsPct;
        this.cachedRedirectPct = redPct;
        this.cachedScepter = scepter;
        const ownerIdx = owner && !owner.IsNull() ? uEntIdx(owner) : -1;
        this.cachedShareRev = ownerIdx >= 0 ? (S.buildRevision[ownerIdx] ?? 0) : -1;
        if (this.txScratch.ls !== lsPct || this.txScratch.red !== redPct) {
            this.txScratch.ls = lsPct;
            this.txScratch.red = redPct;
            this.SendBuffRefreshToClients();
        }
        return lsPct * 0.01;
    }

    private syncIfNeeded(owner: CDOTA_BaseNPC): void {
        const ownerIdx = uEntIdx(owner);
        const rev = ownerIdx >= 0 ? (S.buildRevision[ownerIdx] ?? 0) : -1;
        const scepter = hasDruidScepter(owner);
        if (rev !== this.cachedShareRev || scepter !== this.cachedScepter) {
            this.refreshShare();
        }
    }

    private subscribeOwnerBase(owner: CDOTA_BaseNPC): void {
        const hub = Tw.getItemEventHub();
        if (!hub || owner.IsNull()) return;
        hub.subscribeSource(owner, "ON_ATTACK_LANDED", this, this.onHit, true);
        hub.subscribeSource(owner, "ON_TAKEDAMAGE", this, this.onSpellDamage, true, true);
    }

    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.lastDmgRec = -1;
        this.lastDmgRet = 0;
        this.SetHasCustomTransmitterData(true);
        const owner = this.GetParent();
        this.subscribeOwnerBase(owner);
        const active = S.spiritBears[uEntIdx(owner)];
        if (active?.owner === owner && !active.body.IsNull() && active.body.IsAlive()) {
            this.bind(active.body);
        } else {
            this.refreshShare();
        }
    }
    OnRefresh(): void {
        this.rebindHubSubscriptions();
    }
    rebindHubSubscriptions(): void {
        if (!Tw.IS_SRV) return;
        const owner = this.GetParent();
        if (owner !== undefined && !owner.IsNull()) {
            this.subscribeOwnerBase(owner);
        }
        if (this.bear && !this.bear.IsNull() && this.bear.IsAlive()) {
            this.bind(this.bear);
        } else {
            this.bear = undefined;
            this.refreshShare();
        }
    }
    bind(bear: CDOTA_BaseNPC): void {
        const owner = this.GetParent();
        if (owner.IsNull() || bear.IsNull() || owner === bear) return;
        if (this.bear && this.bear !== bear) this.unbind(this.bear, false);
        this.bear = bear;
        this.lastDmgRec = -1;
        this.lastDmgRet = 0;
        this.credit ??= new HealCredit(this, "Spirit Link");
        this.refreshShare();
        const hub = Tw.getItemEventHub();
        if (hub) {
            hub.subscribeSource(owner, "ON_ATTACK_LANDED", this, this.onHit, true);
            hub.subscribeSource(owner, "ON_TAKEDAMAGE", this, this.onSpellDamage, true, true);
            hub.subscribeSource(bear, "ON_ATTACK_LANDED", this, this.onHit, true);
            hub.subscribeSource(bear, "ON_TAKEDAMAGE", this, this.onSpellDamage, true, true);
        }
        const mid = midpoint(owner.GetAbsOrigin(), bear.GetAbsOrigin());
        Oh.burstFx({
            path: "particles/econ/items/lone_druid/lone_druid_immortal_2021/lone_druid_immortal_2021_spirit_link.vpcf",
            attach: ParticleAttachment.ABSORIGIN_FOLLOW,
            ent: owner,
            pos: mid,
            cp1Hitloc: bear,
            extraPosCps: [2],
            owner,
        });
    }
    unbind(bear: CDOTA_BaseNPC, triggerScepterSurge = true): void {
        if (bear !== this.bear) return;
        this.bear = undefined;
        this.lastDmgRec = -1;
        this.lastDmgRet = 0;
        this.credit?.reset();
        this.credit = undefined;
        const hub = Tw.getItemEventHub();
        if (!bear.IsNull()) hub?.unsubscribeMod(bear, this);
        const owner = this.GetParent();
        if (
            triggerScepterSurge &&
            owner !== undefined &&
            !owner.IsNull() &&
            owner.IsAlive() &&
            !owner.PassivesDisabled() &&
            hasDruidScepter(owner) &&
            Oh.isActiveCombatOrFreePractice(owner)
        ) {
            const ab = this.GetAbility();
            const refundPct = linkVal(ab, "scepter_bear_death_cd_refund_pct", 30);
            const bearAb = owner.FindAbilityByName("ot_lone_druid_spirit_bear");
            if (refundPct > 0 && bearAb !== undefined && !bearAb.IsNull()) {
                const rem = bearAb.GetCooldownTimeRemaining();
                if (rem > 0.1) {
                    const maxCd = math.max(rem, bearAb.GetCooldown(math.max(0, bearAb.GetLevel() - 1)));
                    const nextCd = math.max(0, rem - maxCd * (refundPct * 0.01));
                    bearAb.EndCooldown();
                    if (nextCd > 0.05) bearAb.StartCooldown(nextCd);
                }
            }
            const surgeDur = linkVal(ab, "scepter_surge_duration", 4.0);
            const barrierPct = linkVal(ab, "scepter_surge_barrier_pct", 15);
            owner.Purge(false, true, false, false, false);
            if (surgeDur > 0 && barrierPct > 0) {
                Oh.applyAllDamageBarrier(owner, owner, ab, owner.GetMaxHealth() * (barrierPct * 0.01), surgeDur);
            }
            Tw.getItemEventHub()?.emitCombatSound("Hero_LoneDruid.SavageRoar.Cast", owner, 0.2, 2);
        }
        this.refreshShare();
    }
    OnDestroy(): void {
        if (!Tw.IS_SRV) return;
        const hub = Tw.getItemEventHub();
        const owner = this.GetParent();
        if (owner !== undefined && !owner.IsNull()) hub?.unsubscribeMod(owner, this);
        if (this.bear) this.unbind(this.bear, false);
    }

    GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent | undefined): number {
        if (!Tw.IS_SRV) return -this.txScratch.red;
        const owner = this.GetParent();
        if (owner === undefined || owner.IsNull() || !owner.IsAlive() || owner.PassivesDisabled()) return 0;
        const bear = this.bear;
        if (!this.isBearAlive() || bear === undefined) return 0;
        this.syncIfNeeded(owner);
        const pct = this.cachedRedirectPct;
        if (pct <= 0) return 0;
        const bearHp = bear.GetHealth();
        if (bearHp <= 1) return 0;
        if (event === undefined) return -pct;
        const flags = event.damage_flags ?? 0;
        if ((flags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return 0;
        const rec = event.record;
        const attackRec =
            event.damage_category === DamageCategory.ATTACK && rec !== undefined && rec > 0 ? rec : -1;
        if (attackRec > 0 && attackRec === this.lastDmgRec) {
            return this.lastDmgRet;
        }
        const rawDmg = event.damage ?? 0;
        if (rawDmg <= 0) return -pct;
        const wanted = rawDmg * (pct * 0.01);
        const absorbable = math.min(wanted, bearHp - 1);
        if (absorbable <= 0) return 0;
        const ret = -pct * math.min(1, absorbable / wanted);
        if (attackRec > 0) {
            this.lastDmgRec = attackRec;
            this.lastDmgRet = ret;
        }
        if (!this.redirecting) {
            this.redirecting = true;
            ApplyDamage({
                victim: bear,
                attacker: event.attacker !== undefined && !event.attacker.IsNull() ? event.attacker : owner,
                ability: this.GetAbility(),
                damage: absorbable,
                damage_type: DamageTypes.PURE,
                damage_flags:
                    DamageFlag.HPLOSS |
                    DamageFlag.REFLECTION |
                    DamageFlag.NON_LETHAL |
                    DamageFlag.NO_SPELL_AMPLIFICATION |
                    DamageFlag.NO_DAMAGE_MULTIPLIERS,
            });
            this.redirecting = false;
        }
        return ret;
    }

    private emitLinkHealFx(owner: CDOTA_BaseNPC, bear: CDOTA_BaseNPC, toDruid: boolean): void {
        const now = GameRules.GetGameTime();
        if (toDruid) {
            if (now - this.lastToDruidFxAt < 0.5) return;
            this.lastToDruidFxAt = now;
            const mid = midpoint(bear.GetAbsOrigin(), owner.GetAbsOrigin());
            Oh.burstFx({
                path: "particles/econ/items/lone_druid/lone_druid_immortal_2021/lone_druid_immortal_2021_spirit_link_reverse.vpcf",
                attach: ParticleAttachment.ABSORIGIN_FOLLOW,
                ent: bear,
                pos: mid,
                cp1Hitloc: owner,
                extraPosCps: [2],
                owner,
            });
        } else {
            if (now - this.lastToBearFxAt < 0.5) return;
            this.lastToBearFxAt = now;
            Oh.burstFx({
                path: "particles/econ/items/lone_druid/lone_druid_immortal_2021/lone_druid_immortal_2021_lifesteal_ribbon_parent.vpcf",
                attach: ParticleAttachment.ABSORIGIN_FOLLOW,
                ent: owner,
                pos: bear.GetAbsOrigin(),
                cp1Hitloc: bear,
                extraPosCps: [3],
                owner,
            });
        }
    }

    private onHit(event: ModifierAttackEvent): void {
        if (!Tw.IS_SRV || event === undefined || !(event.damage > 0) || !event.target || event.target.IsNull()) return;
        const owner = this.GetParent();
        if (owner === undefined || owner.IsNull() || !owner.IsAlive() || owner.PassivesDisabled()) return;
        if (event.target.GetTeamNumber() === owner.GetTeamNumber() || event.target.IsBuilding() || event.target.IsOther()) return;

        const bear = this.bear;
        if (!this.isBearAlive() || bear === undefined) {
            // Solo resummon loop: Commander attacks shave Bear cooldown while Bear is absent.
            if (event.attacker !== owner || !Oh.isActiveCombatOrFreePractice(owner)) return;
            const bearAb = owner.FindAbilityByName("ot_lone_druid_spirit_bear");
            if (bearAb === undefined || bearAb.IsNull() || bearAb.GetLevel() <= 0) return;
            const rem = bearAb.GetCooldownTimeRemaining();
            if (rem <= 0.05) return;
            const ab = this.GetAbility();
            const icd = math.max(0.1, linkVal(ab, "solo_cd_shave_icd", 0.3));
            const now = GameRules.GetGameTime();
            if (now - this.lastShaveAt < icd) return;
            this.lastShaveAt = now;
            const shave = linkVal(ab, "solo_cd_shave_sec", 0.5);
            if (shave <= 0) return;
            bearAb.EndCooldown();
            const nextCd = rem - shave;
            if (nextCd > 0.05) bearAb.StartCooldown(nextCd);
            return;
        }

        if (event.attacker !== owner && event.attacker !== bear) return;
        this.syncIfNeeded(owner);
        const share = this.cachedSharePct * 0.01;
        if (share <= 0) return;
        const healToDruid = event.attacker === bear;
        const recipient = healToDruid ? owner : bear;
        this.credit?.heal(recipient, event.damage * share, this.GetAbility());
        this.emitLinkHealFx(owner, bear, healToDruid);
    }

    private onSpellDamage(event: ModifierInstanceEvent): void {
        if (!Tw.IS_SRV || event === undefined || !(event.damage > 0)) return;
        const owner = this.GetParent();
        const bear = this.bear;
        if (owner === undefined || owner.IsNull() || !owner.IsAlive() || owner.PassivesDisabled()) return;
        if (!this.isBearAlive() || bear === undefined) return;
        if (event.attacker !== owner && event.attacker !== bear) return;
        const victim = event.unit;
        if (victim === undefined || victim.IsNull() || victim.GetTeamNumber() === owner.GetTeamNumber() || victim.IsBuilding()) return;
        const inf = event.inflictor;
        if (inf === undefined || inf.IsNull() || inf.IsItem()) return;
        const flags = event.damage_flags ?? 0;
        if ((flags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return;
        this.syncIfNeeded(owner);
        if (!this.cachedScepter) return;
        const spellShare = linkVal(this.GetAbility(), "scepter_spell_heal_share_pct", 20) * 0.01;
        if (spellShare <= 0) return;
        const healToDruid = event.attacker === bear;
        const recipient = healToDruid ? owner : bear;
        this.credit?.heal(recipient, event.damage * spellShare, this.GetAbility());
        this.emitLinkHealFx(owner, bear, healToDruid);
    }
}

// ============================================================================
// 2. GUARDIAN SPIRIT BEAR — `ot_lone_druid_spirit_bear` (KEEP_FIX)
// ============================================================================

// Keep the generator and stat-application modules out of the client VM.
type SpiritBearStatsModule = typeof import("../../core/spirit_bear_stats") & {
    canCastSpiritBear?: (owner: CDOTA_BaseNPC, ability?: CDOTABaseAbility) => boolean;
    flushDeferredSpiritBearBuild?: (owner: CDOTA_BaseNPC) => void;
};
function serverStats(name: string): SpiritBearStatsModule {
    return require(name) as SpiritBearStatsModule;
}

const FFI = {
    createHeroBody(this: void, unitName: string, pos: Vector, team: DotaTeam): CDOTA_BaseNPC_Hero | undefined {
        return CreateUnitByName(unitName, pos, false, undefined, undefined, team) as CDOTA_BaseNPC_Hero | undefined;
    },
    initializeBear(
        this: void,
        host: SpiritBearRuntimeHost,
        body: CDOTA_BaseNPC_Hero,
        build: SpiritBearBuild,
        ability: CDOTABaseAbility,
        pos: Vector,
        pct: number,
        duration: number,
    ): void {
        initialize(host, body, build, ability, pos, pct, duration);
    },
};

function createBody(host: SpiritBearRuntimeHost, owner: CDOTA_BaseNPC, pos: Vector): CDOTA_BaseNPC_Hero | undefined {
    const prevDepth = host.spawningManagedExtraDepth;
    if (prevDepth !== undefined) host.spawningManagedExtraDepth = prevDepth + 1;
    const [ok, res] = pcall(FFI.createHeroBody, owner.GetUnitName(), pos, owner.GetTeamNumber());
    if (prevDepth !== undefined) host.spawningManagedExtraDepth = prevDepth;
    if (!ok) {
        print("[OT_BEAR] " + tostring(res));
        return undefined;
    }
    return res;
}

function canSummon(owner: CDOTA_BaseNPC, ability?: CDOTABaseAbility): boolean {
    if (Oh.isSyntheticOrProxyCast(owner)) return false;
    const stats = serverStats("core.spirit_bear_stats");
    if (typeof stats.canCastSpiritBear === "function") {
        return stats.canCastSpiritBear(owner, ability);
    }
    const idx = uEntIdx(owner);
    if (idx < 0 || hasUnitFlag2(idx, UnitFlag2.SPIRIT_BEAR) || owner.IsIllusion() || Oh.isSpellProxy(owner) ||
        Oh.isUnitDefeatedOrDead(owner) || S.spiritBearBuilds[idx]?.owner !== owner) return false;
    const skill = ability ?? owner.FindAbilityByName("ot_lone_druid_spirit_bear");
    if (!skill || skill.IsNull() || !skill.IsActivated() || skill.GetLevel() < 1) return false;
    const active = S.spiritBears[idx];
    return !active || active.owner !== owner || active.body.IsNull() || !active.body.IsAlive();
}

@registerAbility("ot_lone_druid_spirit_bear")
export class ot_lone_druid_spirit_bear extends BaseAbility {
    CastFilterResult(): UnitFilterResult {
        if (!IsServer()) return UnitFilterResult.SUCCESS;
        const caster = this.GetCaster();
        if (!Oh.isActiveCombatOrFreePractice(caster) || !canSummon(caster, this)) {
            return UnitFilterResult.FAIL_CUSTOM;
        }
        return UnitFilterResult.SUCCESS;
    }

    GetCustomCastError(): string {
        return "#dota_hud_error_ability_inactive";
    }

    OnSpellStart(): void {
        if (!IsServer()) return;
        const owner = this.GetCaster();
        if (Oh.isSyntheticOrProxyCast(owner) || !canSummon(owner, this) || !Oh.isActiveCombatOrFreePractice(owner)) {
            this.EndCooldown();
            this.RefundManaCost();
            return;
        }
        const duration = Oh.getOverhaulVal(this, BEAR, "duration");
        const pct = Oh.getOverhaulVal(this, BEAR, "inherit_pct");
        if (!(duration > 0 && pct > 0)) {
            this.EndCooldown();
            this.RefundManaCost();
            return;
        }
        const host = (IsServer()
    ? (globalThis as { __otCombatRuntimeHostBox?: { host?: SpiritBearRuntimeHost } }).__otCombatRuntimeHostBox?.host
    : undefined);
        if (!host) {
            this.EndCooldown();
            this.RefundManaCost();
            return;
        }
        const p = owner.GetAbsOrigin();
        const fwd = owner.GetForwardVector();
        const distance = Oh.getOverhaulVal(this, BEAR, "spawn_distance");
        const pos = GetGroundPosition(Vector(p.x - fwd.y * distance, p.y + fwd.x * distance, p.z), owner);
        const stats = serverStats("core.spirit_bear_stats");
        if (typeof stats.flushDeferredSpiritBearBuild === "function") {
            stats.flushDeferredSpiritBearBuild(owner);
        }
        const build = S.spiritBearBuilds[uEntIdx(owner)];
        if (build === undefined || build.owner !== owner) {
            this.EndCooldown();
            this.RefundManaCost();
            return;
        }
        const body = createBody(host, owner, pos);
        if (!body || body.IsNull()) {
            this.EndCooldown();
            this.RefundManaCost();
            print("[OT_BEAR] Cannot spawn Spirit Bear");
            return;
        }
        const [ok, reason] = pcall(FFI.initializeBear, host, body, build, this, pos, pct, duration);
        if (!ok) {
            if (!body.IsNull()) Oh.safeRemoveOverhaulUnit(body);
            this.EndCooldown();
            this.RefundManaCost();
            print("[OT_BEAR] " + tostring(reason));
        }
    }
}

@registerModifier(FILE)
export class modifier_ot_oh_spirit_bear extends BaseModifier {
    private owner?: CDOTA_BaseNPC;
    private body?: CDOTA_BaseNPC_Hero;
    private ownerIndex = -1;
    private mirror?: SpiritBearMirror;
    private pct = 0;
    public inherited?: SpiritBearAmounts;

    IsHidden(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "lone_druid_spirit_bear";
    }
    DeclareFunctions(): ModifierFunction[] {
        return bearFunctions;
    }
    GetModifierPercentageManacostStacking(): number {
        return 100;
    }
    OnTooltip(): number {
        return this.pct;
    }
    OnCreated(): void {
        if (!Tw.IS_SRV) return;
        this.SetHasCustomTransmitterData(true);
    }
    AddCustomTransmitterData(): object {
        return packNumbers({ pct: this.pct });
    }
    HandleCustomTransmitterData(data: { pct: number }): void {
        this.pct = unpackNumbers(data).pct;
    }

    bind(owner: CDOTA_BaseNPC, body: CDOTA_BaseNPC_Hero, pct: number, stats: SpiritBearAmounts): void {
        this.owner = owner;
        this.body = body;
        this.ownerIndex = uEntIdx(owner);
        this.pct = pct;
        this.inherited = stats;
        this.SendBuffRefreshToClients();
        const binding = { owner, body, release: () => this.release() };
        S.spiritBears[this.ownerIndex] = binding;
        Tw.setUnitLifesteal(body, this, stats.attackLs, stats.spellLs);
        const link = owner.FindModifierByName("modifier_ot_oh_spirit_link") as modifier_ot_oh_spirit_link | undefined;
        if (link && !link.IsNull()) link.bind(body);
        this.mirror = new SpiritBearMirror(owner, body, this);
        this.mirror.start();
    }

    private release(): void {
        const body = this.body;
        if (!body) return;
        this.body = undefined;
        this.mirror?.stop();
        this.mirror = undefined;
        const owner = this.owner;
        if (S.spiritBears[this.ownerIndex]?.body === body) S.spiritBears[this.ownerIndex] = undefined;
        const bearDied = !body.IsNull() && !body.IsAlive();
        if (owner && !owner.IsNull()) {
            const link = owner.FindModifierByName("modifier_ot_oh_spirit_link") as modifier_ot_oh_spirit_link | undefined;
            if (link && !link.IsNull()) link.unbind(body, bearDied);
        }
        if (body.IsNull()) return;
        const bearPos = body.GetAbsOrigin();
        Oh.burstFx({
            path: "particles/econ/items/lone_druid/lone_druid_cauldron/lone_druid_bear_entangle_body_rope_glow_cauldron.vpcf",
            pos: bearPos,
            owner: owner ?? body,
        });
        Tw.getItemEventHub()?.emitCombatSound("Hero_LoneDruid.SpiritBear.Return", body, 0.15, 2);
        Tw.setUnitLifesteal(body, this, 0, 0);
        // Death and ability teardown can both arrive during a cast. The
        // normal transient sweep owns the body if the round ends first.
        setUnitFlag(uEntIdx(body), UnitFlag.DEFEATED);
        body.Interrupt();
        body.SetIdleAcquire(false);
        Oh.scheduleOverhaulTimer(0, () => {
            if (!body.IsNull() && hasUnitFlag2(uEntIdx(body), UnitFlag2.SPIRIT_BEAR)) {
                Oh.safeRemoveOverhaulUnit(body);
            }
            return undefined;
        });
    }
    OnDestroy(): void {
        if (IsServer()) this.release();
    }
}

function initialize(host: SpiritBearRuntimeHost, body: CDOTA_BaseNPC_Hero, build: SpiritBearBuild, ability: CDOTABaseAbility,
    pos: Vector, pct: number, duration: number): void {
    const owner = build.owner;
    const idx = uEntIdx(body);
    if (idx < 0 || !body.IsHero()) error("Missing hero body for Spirit Bear");
    const allied = owner.GetTeamNumber() === DotaTeam.GOODGUYS;
    setUnitFlag2(idx, UnitFlag2.SPIRIT_BEAR);
    if (allied) setUnitFlag(idx, UnitFlag.COMMANDER_OWNED);
    S.summonOwnerEntIdx[idx] = uEntIdx(owner);
    body.SetOwner(owner);
    Oh.inheritOverhaulEnemyFlag(body, owner);
    const model = summonModel("npc_dota_lone_druid_bear1", "models/heroes/lone_druid/spirit_bear.vmdl");
    body.SetOriginalModel(model);
    body.SetModel(model);
    const bridge = Oh.getRosterBridgeLazy();
    if (!bridge) error("Spirit Bear roster bridge unavailable");
    bridge.applyExactPaddedHull(body, owner.GetPaddedCollisionRadius(), owner.GetHullRadius());
    FindClearSpaceForUnit(body, pos, true);
    body.SetForwardVector(owner.GetForwardVector());
    const stats = serverStats("core.spirit_bear_stats");
    const inherited = stats.applySpiritBearBuild(body, build, pct);
    const mod = body.AddNewModifier(owner, ability, "modifier_ot_oh_spirit_bear", { duration }) as
        modifier_ot_oh_spirit_bear | undefined;
    if (!mod || mod.IsNull()) error("Cannot attach Spirit Bear lifetime");
    mod.bind(owner, body, pct, inherited);
    body.SetIdleAcquire(true);
    body.SetAcquisitionRange(owner.GetAcquisitionRange());
    if (host.isCombatActive()) {
        if (allied) host.pushCombatExtraUnique?.(body);
        else host.pushSpawnedEnemyUnique?.(body);
        host.damageHub?.RegisterUnit({ unit: body, team: owner.GetTeamNumber(), statKey: allied ? "commander" : "",
            isHero: true, grantAttackMana: true, clampOneHp: false });
    }
    Oh.registerTransientOverhaulEntity(body);
    Tw.getItemEventHub()?.emitCombatSound("Hero_LoneDruid.SpiritBear.Cast", owner, 0.15, 2);
    Oh.burstFx({
        path: "particles/units/heroes/hero_lone_druid/lone_druid_bear_spawn.vpcf",
        ent: body,
        owner,
    });
}
