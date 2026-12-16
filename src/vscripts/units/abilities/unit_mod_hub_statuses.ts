import { UnitAmountModifier } from "../../shared/amount_modifier";
import { packTransmitterNumbers, unpackNumbers } from "../../shared/number_wire";
import { UNIT_COMBAT, UNIT_STATUS } from "../../shared/client_modifier_tuning_generated";
import { BaseModifier, registerModifier } from "../../lib/dota_ts_adapter";
import { UnitFlag, UnitFlag2, UnitStateSoA, hasEntFlag, hasEntFlag2, uEntIdx } from "../../core/unit_state_soa";

/**
 * Pure `@both` (Server + Client Modifier VM) player-visible combat status modifiers and
 * event-funnel modifier shells (`units/abilities/unit_mod_hub_statuses.ts`).
 *
 * ZERO server-only module imports; server combat callbacks bind via `setHubStatusServerBridge`.
 */

const MOD_FILE = "units/abilities/unit_mod_hub_statuses.lua";

const EMPTY_MODIFIER_STATE: Partial<Record<ModifierState, boolean>> = {};
const EMPTY_MODIFIER_FUNCS: ModifierFunction[] = [];

const TAUNT_FORCE_ATTACK_MODS: readonly string[] = [
    "modifier_legion_commander_duel",
    "modifier_winter_wyvern_winters_curse",
    "modifier_axe_berserkers_call",
    "modifier_ot_overhaul_banner_taunt_debuff",
    "modifier_ot_oh_lc_duel_rival",
    "modifier_ot_oh_wyvern_rime_curse",
    "modifier_ot_bex_madness_debuff",
    "modifier_ot_oh_pl_decoy_taunt",
    "mod_ot_u_creature_duel",
];

const ALLY_TAUNT_FORCE_ATTACK_MODS: readonly string[] = [
    "modifier_winter_wyvern_winters_curse",
    "modifier_ot_oh_wyvern_rime_curse",
    "modifier_ot_bex_madness_debuff",
];

export function hasOtherActiveTauntModifier(unit: CDOTA_BaseNPC, excludeModName?: string): boolean {
    for (let i = 0; i < TAUNT_FORCE_ATTACK_MODS.length; i++) {
        const nm = TAUNT_FORCE_ATTACK_MODS[i];
        if (nm !== excludeModName && unit.HasModifier(nm)) return true;
    }
    return false;
}

export function clearForceAttackTargetIfUntaunted(unit: CDOTA_BaseNPC | undefined, excludeModName?: string): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) return;
    if (!hasOtherActiveTauntModifier(unit, excludeModName)) {
        unit.SetForceAttackTarget(undefined);
    }
}

export function clearForceAttackTargetAllyIfUntaunted(unit: CDOTA_BaseNPC | undefined, excludeModName?: string): void {
    if (!IsServer() || unit === undefined || unit.IsNull()) return;
    for (let i = 0; i < ALLY_TAUNT_FORCE_ATTACK_MODS.length; i++) {
        const nm = ALLY_TAUNT_FORCE_ATTACK_MODS[i];
        if (nm !== excludeModName && unit.HasModifier(nm)) return;
    }
    unit.SetForceAttackTargetAlly(undefined);
}

export interface ActiveCreatureDuelPair {
    caster: CDOTA_BaseNPC;
    target: CDOTA_BaseNPC;
    ability: CDOTABaseAbility;
    rewardHeal: number;
    resolved: boolean;
    ringPfx?: ParticleID;
}

export interface HubStatusServerBridge {
    subscribeSource?<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        evName: "ON_ATTACK_LANDED" | "ON_TAKEDAMAGE" | "ON_ABILITY_FULLY_CAST",
        mod: M,
        fn: (this: M, params: any) => void,
        allowPrep?: boolean,
        allowLowDamage?: boolean,
    ): void;
    subscribeTarget<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        evName: "ON_ATTACK_LANDED" | "ON_TAKEDAMAGE" | "ON_DEATH",
        mod: M,
        fn: (this: M, params: any) => void,
    ): void;
    unsubscribeMod(unit: CDOTA_BaseNPC | undefined, mod: CDOTA_Buff | undefined): void;
    isUnitInActiveCombat(u: CDOTA_BaseNPC | undefined, allowDead?: boolean): boolean;
    dealSafeDamage(
        attacker: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC | undefined,
        ability: CDOTABaseAbility | undefined,
        amount: number,
        dmgType?: DamageTypes,
        extraFlags?: DamageFlag,
    ): number;
    emitCombatSound(
        soundName: string,
        emitter: CDOTA_BaseNPC | undefined,
        minIntervalSec?: number,
        maxPerTick?: number,
    ): boolean;
    onSpellSafetyThink?: () => void;
    onAbilityStart?: (params: ModifierAbilityEvent) => void;
    onAbilityExecuted?: (params: ModifierAbilityEvent) => void;
    onAbilityFullyCast?: (params: ModifierAbilityEvent) => void;
    onDeath?: (params: ModifierInstanceEvent) => void;
    onModelChanged?: (params: ModifierUnitEvent) => void;
    onAttackLanded?: (params: ModifierAttackEvent) => void;
    onTakeDamage?: (params: ModifierInstanceEvent) => void;
    onSlarkEssenceAttack?: (attacker: CDOTA_BaseNPC, target: CDOTA_BaseNPC | undefined) => void;
    setTempAttrSource?: (unit: CDOTA_BaseNPC, sourceKey: string, str: number, agi: number, int: number) => boolean;
    clearTempAttrSource?: (unit: CDOTA_BaseNPC, sourceKey: string) => boolean;
}

const IS_SRV = typeof IsServer === "function" && IsServer();

const globalBridgeRef = globalThis as unknown as {
    __otHubStatusServerBridge?: HubStatusServerBridge;
};
let cachedServerBridge: HubStatusServerBridge | undefined = IS_SRV ? globalBridgeRef.__otHubStatusServerBridge : undefined;

export function setHubStatusServerBridge(bridge: HubStatusServerBridge | undefined): void {
    if (IS_SRV) {
        globalBridgeRef.__otHubStatusServerBridge = bridge;
        cachedServerBridge = bridge;
    }
}

export function getHubStatusServerBridge(): HubStatusServerBridge | undefined {
    return cachedServerBridge ?? globalBridgeRef.__otHubStatusServerBridge;
}

export function decayStatusStacks(mod: BaseModifier): void {
    const s = mod.GetStackCount();
    const nextS = s - math.max(1, math.ceil(s * UNIT_STATUS.stackDecayPct * 0.01) + UNIT_STATUS.stackDecayFlat);
    if (nextS <= 0) {
        mod.Destroy();
    } else {
        mod.SetStackCount(nextS);
    }
}

function cleanupDuelRingPfx(pair: ActiveCreatureDuelPair): void {
    if (pair.ringPfx !== undefined) {
        ParticleManager.DestroyParticle(pair.ringPfx, false);
        ParticleManager.ReleaseParticleIndex(pair.ringPfx);
        pair.ringPfx = undefined;
    }
}

const MOD_CACHE = {
    shieldFuncs: undefined as ModifierFunction[] | undefined,
    injuryFuncs: undefined as ModifierFunction[] | undefined,
    duelStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    pounceLeashStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    enchantSlowFuncs: undefined as ModifierFunction[] | undefined,
    essenceShiftBuffFuncs: undefined as ModifierFunction[] | undefined,
    essenceShiftDebuffFuncs: undefined as ModifierFunction[] | undefined,
    glaivesIntBuffFuncs: undefined as ModifierFunction[] | undefined,
    staticLinkDmgFuncs: undefined as ModifierFunction[] | undefined,
    funnelStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    spellSafetyFuncs: undefined as ModifierFunction[] | undefined,
    hitDamageFuncs: undefined as ModifierFunction[] | undefined,
};

@registerModifier(MOD_FILE, "mod_ot_u_status_shield")
export class mod_ot_u_status_shield extends UnitAmountModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return false;
    }
    GetTexture(): string {
        return "abaddon_aphotic_shield";
    }
    override OnCreated(): void {
        super.OnCreated();
        if (IsServer()) {
            this.StartIntervalThink(1.0);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const s = this.amount;
        const nxt = s * (1 - UNIT_STATUS.shieldDecayPct * 0.01);
        if (nxt <= 0) {
            this.Destroy();
        } else {
            this.setAmount(nxt);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (MOD_CACHE.shieldFuncs ??= [ModifierFunction.INCOMING_DAMAGE_CONSTANT]);
    }
    GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
        const cur = math.max(0, this.amount);
        if (!IsServer()) {
            if (cur <= 0) {
                return 0;
            }
            const ev = event as (ModifierAttackEvent & { report_max?: boolean | number }) | undefined;
            if (ev !== undefined && ev.report_max) {
                return math.max(cur, this.maximumAmount);
            }
            return cur;
        }
        const dmg = event !== undefined ? (event.damage ?? 0) : 0;
        const flags = event !== undefined ? (event.damage_flags ?? 0) : 0;
        if (cur <= 0 || dmg <= 0 || (flags & DamageFlag.HPLOSS) !== 0) {
            return 0;
        }
        const absorbed = math.min(cur, dmg);
        const nxt = cur - absorbed;
        if (nxt <= 0) {
            this.Destroy();
        } else {
            this.setAmount(nxt);
        }
        return -absorbed;
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_status_injury")
export class mod_ot_u_status_injury extends UnitAmountModifier {
    private nextDecayAt = 0;

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    GetTexture(): string {
        return "slardar_amplify_damage";
    }
    override OnCreated(): void {
        super.OnCreated();
        if (!IsServer()) {
            return;
        }
        this.nextDecayAt = 0;
        getHubStatusServerBridge()?.subscribeTarget(this.GetParent(), "ON_TAKEDAMAGE", this, this.onInjuryHit);
    }
    onInjuryHit(params: ModifierInstanceEvent): void {
        if (!IsServer() || params === undefined || (params.damage ?? 0) <= 0) {
            return;
        }
        const now = GameRules.GetGameTime();
        if (now < this.nextDecayAt) {
            return;
        }
        this.nextDecayAt = now + UNIT_STATUS.injuryDecayInterval;
        const remaining = this.amount * (1 - UNIT_STATUS.injuryDecayPct * 0.01) - UNIT_COMBAT.injuryDecayFlat;
        if (remaining > 0) this.setAmount(remaining);
        else this.Destroy();
    }
    OnDestroy(): void {
        super.OnDestroy();
        if (IsServer()) {
            getHubStatusServerBridge()?.unsubscribeMod(this.GetParent(), this);
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (MOD_CACHE.injuryFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
    }
    GetModifierIncomingDamage_Percentage(): number {
        const s = this.amount;
        return UNIT_STATUS.injuryMaxAmpPct * s / (s + UNIT_COMBAT.injuryHalf);
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_status_fury")
export class mod_ot_u_status_fury extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return false;
    }
    GetTexture(): string {
        return "troll_warlord_fervor";
    }
    OnCreated(): void {
        if (IsServer()) {
            this.StartIntervalThink(1.0);
        }
    }
    OnIntervalThink(): void {
        if (IsServer()) {
            decayStatusStacks(this);
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_creature_duel")
export class mod_ot_u_creature_duel extends BaseModifier {
    private pair?: ActiveCreatureDuelPair;
    private partner?: CDOTA_BaseNPC;

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        return "legion_commander_duel";
    }
    private grantDuelVictory(winner: CDOTA_BaseNPC, pair: ActiveCreatureDuelPair): void {
        if (
            (globalThis as { __otCombatActive?: boolean }).__otCombatActive !== true ||
            winner.IsNull() ||
            !winner.IsAlive() ||
            pair.rewardHeal <= 0
        ) {
            return;
        }
        const loser = winner === pair.caster ? pair.target : pair.caster;
        const blockedFlags2 = UnitFlag2.STRONG_ILLUSION;
        if (
            loser === undefined ||
            loser.IsNull() ||
            hasEntFlag2(pair.target, blockedFlags2) ||
            hasEntFlag2(loser, blockedFlags2)
        ) {
            return;
        }
        const bridge = getHubStatusServerBridge();
        winner.Heal(pair.rewardHeal, pair.ability);
        bridge?.emitCombatSound("Hero_LegionCommander.Duel.Victory", winner);
    }
    private isUnitPeaceOrInactive(u: CDOTA_BaseNPC): boolean {
        if (!u.IsAlive() || hasEntFlag(u, UnitFlag.DEFEATED | UnitFlag.BANISHED)) {
            return true;
        }
        const eIdx = uEntIdx(u);
        return eIdx >= 0 && u.GetTeamNumber() !== DotaTeam.BADGUYS && (UnitStateSoA.peaceStandbyCount[eIdx] ?? 0) > 0;
    }
    bindPair(pair: ActiveCreatureDuelPair, partner: CDOTA_BaseNPC): void {
        if (!IsServer()) {
            return;
        }
        const p = this.GetParent();
        if (
            p === undefined ||
            p.IsNull() ||
            partner === undefined ||
            partner.IsNull()
        ) {
            cleanupDuelRingPfx(pair);
            this.Destroy();
            return;
        }
        this.pair = pair;
        this.partner = partner;
        if (p.IsAlive() && partner.IsAlive()) {
            if (!p.IsRealHero()) {
                p.SetForceAttackTarget(partner);
            }
            p.MoveToTargetToAttack(partner);
        }
        getHubStatusServerBridge()?.subscribeTarget(p, "ON_DEATH", this, this.onDuelParticipantDied);
        this.StartIntervalThink(0.2);
    }
    bindDuelPair(pair: ActiveCreatureDuelPair, partner: CDOTA_BaseNPC): void {
        this.bindPair(pair, partner);
    }
    OnIntervalThink(): void {
        if (!IsServer()) {
            return;
        }
        const p = this.GetParent();
        const partner = this.partner;
        const pair = this.pair;
        if (p === undefined || p.IsNull() || this.isUnitPeaceOrInactive(p)) {
            this.Destroy();
            return;
        }
        if (partner === undefined || partner.IsNull() || !partner.IsAlive() || hasEntFlag(partner, UnitFlag.DEFEATED | UnitFlag.BANISHED)) {
            if (pair !== undefined && !pair.resolved) {
                pair.resolved = true;
                cleanupDuelRingPfx(pair);
                this.grantDuelVictory(p, pair);
            }
            this.Destroy();
            return;
        }
        if (this.isUnitPeaceOrInactive(partner)) {
            this.Destroy();
            return;
        }
        if (!p.IsRealHero()) {
            p.SetForceAttackTarget(partner);
        }
        p.MoveToTargetToAttack(partner);
    }
    onDuelParticipantDied(): void {
        const pair = this.pair;
        const partner = this.partner;
        if (pair === undefined || pair.resolved) {
            return;
        }
        pair.resolved = true;
        if (partner !== undefined && !partner.IsNull() && partner.IsAlive()) {
            this.grantDuelVictory(partner, pair);
            partner.RemoveModifierByName("mod_ot_u_creature_duel");
        }
        cleanupDuelRingPfx(pair);
    }
    OnDestroy(): void {
        if (!IsServer()) {
            return;
        }
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            if (!p.IsRealHero()) {
                clearForceAttackTargetIfUntaunted(p, "mod_ot_u_creature_duel");
            }
            getHubStatusServerBridge()?.unsubscribeMod(p, this);
        }
        const pair = this.pair;
        const partner = this.partner;
        if (pair !== undefined && !pair.resolved) {
            const pDead = p === undefined || p.IsNull() || !p.IsAlive() || hasEntFlag(p, UnitFlag.DEFEATED | UnitFlag.BANISHED);
            pair.resolved = true;
            cleanupDuelRingPfx(pair);
            if (pDead && partner !== undefined && !partner.IsNull() && partner.IsAlive()) {
                this.grantDuelVictory(partner, pair);
            }
            if (partner !== undefined && !partner.IsNull() && partner.HasModifier("mod_ot_u_creature_duel")) {
                partner.RemoveModifierByName("mod_ot_u_creature_duel");
            }
        } else if (pair !== undefined) {
            cleanupDuelRingPfx(pair);
        }
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (MOD_CACHE.duelStates ??= {
            [ModifierState.SILENCED]: true,
            [ModifierState.MUTED]: true,
            [ModifierState.COMMAND_RESTRICTED]: true,
        });
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_dream_coil_creature")
export class mod_ot_u_dream_coil_creature extends BaseModifier {
    private center?: Vector;
    private breakDist = 600;
    private breakDmg = 0;
    private breakStun = 1.5;

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    GetTexture(): string {
        return "puck_dream_coil";
    }
    configureCoil(center: Vector, breakDist: number, breakDmg: number, breakStun: number): void {
        this.center = center;
        this.breakDist = breakDist;
        this.breakDmg = breakDmg;
        this.breakStun = breakStun;
        if (IsServer()) {
            this.StartIntervalThink(0.15);
        }
    }
    OnIntervalThink(): void {
        if (!IsServer() || this.center === undefined) {
            return;
        }
        const bridge = getHubStatusServerBridge();
        const p = this.GetParent();
        const c = this.GetCaster();
        const ab = this.GetAbility();
        if (bridge === undefined || p === undefined || p.IsNull() || !bridge.isUnitInActiveCombat(p)) {
            this.Destroy();
            return;
        }
        const ppos = p.GetAbsOrigin();
        const dx = ppos.x - this.center.x;
        const dy = ppos.y - this.center.y;
        if (dx * dx + dy * dy > this.breakDist * this.breakDist) {
            if (c !== undefined && !c.IsNull() && bridge.isUnitInActiveCombat(c)) {
                bridge.dealSafeDamage(c, p, ab, this.breakDmg, DamageTypes.MAGICAL);
                p.AddNewModifier(c, ab, "modifier_stunned", { duration: this.breakStun });
            }
            this.Destroy();
        }
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_pounce_leash")
export class mod_ot_u_pounce_leash extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    GetTexture(): string {
        return "slark_pounce";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IsServer()) {
            return EMPTY_MODIFIER_STATE;
        }
        return (MOD_CACHE.pounceLeashStates ??= { [ModifierState.ROOTED]: true });
    }
}

@registerModifier(MOD_FILE, "mod_ot_u_enchant_slow")
export class mod_ot_u_enchant_slow extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    GetTexture(): string {
        return "enchantress_enchant";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (MOD_CACHE.enchantSlowFuncs ??= [ModifierFunction.MOVESPEED_BONUS_PERCENTAGE]);
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        return -55;
    }
}

/** `@both` Essence Shift non-real-hero PvE bridge buff (temp AGI on real heroes, ATK/AS/Armor on creatures; max 120 stacks). */
@registerModifier(MOD_FILE, "mod_ot_u_essence_shift_buff")
export class mod_ot_u_essence_shift_buff extends BaseModifier {
    private agiGain = 3;
    private totalGain = 0;
    private reportedHeroAgi = 0;
    private isHero = false;

    IsHidden(): boolean {
        return this.GetStackCount() <= 0;
    }
    IsBuff(): boolean {
        return true;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        return "slark_essence_shift";
    }
    private resolveHeroParent(): boolean {
        const p = this.GetParent();
        return p !== undefined && !p.IsNull() && typeof p.IsRealHero === "function" && p.IsRealHero();
    }
    private resolveAgiGain(): number {
        const ab = this.GetAbility();
        if (ab !== undefined && !ab.IsNull()) {
            const val = ab.GetSpecialValueFor("agi_gain");
            if (val > 0) return val;
        }
        return 3;
    }
    private syncTempAgi(): void {
        if (!IsServer()) return;
        const stacks = math.max(0, math.min(120, this.GetStackCount()));
        const nextTotal = stacks * this.agiGain;
        if (nextTotal === this.totalGain) return;
        this.totalGain = nextTotal;
        const p = this.GetParent();
        if (this.isHero && p !== undefined && !p.IsNull()) {
            this.reportedHeroAgi = nextTotal;
            const bridge = getHubStatusServerBridge();
            if (bridge !== undefined && bridge.setTempAttrSource !== undefined) {
                bridge.setTempAttrSource(p, "ot_es_pve_agi", 0, nextTotal, 0);
            }
            if (p.IsAlive()) {
                (p as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
            }
        }
        this.SendBuffRefreshToClients();
    }
    OnCreated(params?: { add_stacks?: number; stacksToAdd?: number }): void {
        if (!IsServer()) return;
        this.SetHasCustomTransmitterData(true);
        this.isHero = this.resolveHeroParent();
        this.agiGain = this.resolveAgiGain();
        this.totalGain = 0;
        this.reportedHeroAgi = 0;
        const rawAdd = params?.add_stacks ?? params?.stacksToAdd;
        const add = rawAdd !== undefined ? math.max(0, math.floor(rawAdd)) : 0;
        if (add > 0) {
            this.SetStackCount(math.min(120, this.GetStackCount() + add));
        }
        this.syncTempAgi();
    }
    OnRefresh(params?: { add_stacks?: number; stacksToAdd?: number }): void {
        if (!IsServer()) return;
        this.isHero = this.resolveHeroParent();
        this.agiGain = this.resolveAgiGain();
        const rawAdd = params?.add_stacks ?? params?.stacksToAdd;
        const add = rawAdd !== undefined ? math.max(0, math.floor(rawAdd)) : 0;
        if (add > 0) {
            const cur = this.GetStackCount();
            if (cur < 120) {
                this.SetStackCount(math.min(120, cur + add));
            }
        }
        this.syncTempAgi();
    }
    OnStackCountChanged(): void {
        if (!IsServer()) return;
        this.agiGain = this.resolveAgiGain();
        this.syncTempAgi();
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        const hadHeroAgi = this.reportedHeroAgi !== 0;
        this.reportedHeroAgi = 0;
        this.totalGain = 0;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            const bridge = getHubStatusServerBridge();
            if (bridge !== undefined && bridge.clearTempAttrSource !== undefined) {
                bridge.clearTempAttrSource(p, "ot_es_pve_agi");
            }
            if (hadHeroAgi && this.isHero && p.IsAlive()) {
                (p as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
            }
        }
    }
    AddCustomTransmitterData(): { g: number; h: number } {
        return packTransmitterNumbers({ g: this.totalGain, h: this.isHero ? 1 : 0 });
    }
    HandleCustomTransmitterData(data: { g?: number; h?: number }): void {
        const u = unpackNumbers(data);
        this.totalGain = u.g ?? 0;
        this.isHero = (u.h ?? 0) !== 0;
    }
    DeclareFunctions(): ModifierFunction[] {
        return (MOD_CACHE.essenceShiftBuffFuncs ??= [
            ModifierFunction.STATS_AGILITY_BONUS,
            ModifierFunction.PREATTACK_BONUS_DAMAGE,
            ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
            ModifierFunction.PHYSICAL_ARMOR_BONUS,
            ModifierFunction.TOOLTIP,
        ]);
    }
    GetModifierBonusStats_Agility(): number {
        return this.isHero ? this.totalGain : 0;
    }
    GetModifierPreAttack_BonusDamage(): number {
        return this.isHero ? 0 : this.totalGain;
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        return this.isHero ? 0 : this.totalGain;
    }
    GetModifierPhysicalArmorBonus(): number {
        return this.isHero ? 0 : this.totalGain * 0.16;
    }
    OnTooltip(): number {
        return this.totalGain;
    }
}

interface GlaivesExpiryEntry {
    expiresAt: number;
    amount: number;
}

/** `@both` Silencer Glaives of Wisdom non-real-hero PvE INT steal buff (0 Hz earliest-deadline expiry queue). */
@registerModifier(MOD_FILE, "mod_ot_u_glaives_int_buff")
export class mod_ot_u_glaives_int_buff extends BaseModifier {
    private entries: GlaivesExpiryEntry[] = [];
    private totalInt = 0;
    private maxExp = 0;
    private isHero = false;

    IsHidden(): boolean {
        return this.GetStackCount() <= 0;
    }
    IsBuff(): boolean {
        return true;
    }
    IsDebuff(): boolean {
        return false;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return true;
    }
    GetTexture(): string {
        return "silencer_glaives_of_wisdom";
    }
    private syncInt(p: CDOTA_BaseNPC | undefined, nextTotal: number): void {
        if (nextTotal === this.totalInt) return;
        this.totalInt = nextTotal;
        this.SetStackCount(nextTotal);
        if (this.isHero && p !== undefined && !p.IsNull()) {
            const bridge = getHubStatusServerBridge();
            if (bridge !== undefined) {
                if (nextTotal > 0 && bridge.setTempAttrSource !== undefined) {
                    bridge.setTempAttrSource(p, "ot_glaives_pve_int", 0, 0, nextTotal);
                } else if (nextTotal <= 0 && bridge.clearTempAttrSource !== undefined) {
                    bridge.clearTempAttrSource(p, "ot_glaives_pve_int");
                }
            }
            if (p.IsAlive()) {
                (p as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
            }
        }
        this.SendBuffRefreshToClients();
    }
    public addStealStack(amount: number, duration: number): void {
        if (!IsServer() || amount <= 0 || duration <= 0) return;
        const now = GameRules.GetGameTime();
        const entries = this.entries;
        let writeIdx = 0;
        let sum = 0;
        let minExp = math.huge;
        let maxExp = now;
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            if (e.expiresAt > now + 0.01) {
                entries[writeIdx] = e;
                writeIdx += 1;
                sum += e.amount;
                if (e.expiresAt < minExp) minExp = e.expiresAt;
                if (e.expiresAt > maxExp) maxExp = e.expiresAt;
            }
        }
        entries.length = writeIdx;
        const exp = now + duration;
        const last = writeIdx > 0 ? entries[writeIdx - 1] : undefined;
        let extendedExp = 0;
        if (last !== undefined && math.abs(last.expiresAt - exp) <= 0.25) {
            last.amount += amount;
        } else {
            entries.push({ expiresAt: exp, amount });
            if (exp < minExp) minExp = exp;
            if (exp > maxExp) maxExp = exp;
            extendedExp = exp;
        }
        sum += amount;
        this.syncInt(this.GetParent(), sum);
        if (extendedExp > this.maxExp) {
            this.maxExp = maxExp;
            this.SetDuration(math.max(0.1, maxExp - now), true);
        }
        this.StartIntervalThink(math.max(0.03, minExp - now));
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.SetHasCustomTransmitterData(true);
        const p = this.GetParent();
        this.isHero = p !== undefined && !p.IsNull() && typeof p.IsRealHero === "function" && p.IsRealHero();
        this.entries = [];
        this.totalInt = 0;
        this.maxExp = 0;
    }
    OnIntervalThink(): void {
        if (!IsServer()) return;
        const now = GameRules.GetGameTime();
        const entries = this.entries;
        let writeIdx = 0;
        let sum = 0;
        let minExp = math.huge;
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            if (e.expiresAt > now + 0.015) {
                entries[writeIdx] = e;
                writeIdx += 1;
                sum += e.amount;
                if (e.expiresAt < minExp) minExp = e.expiresAt;
            }
        }
        entries.length = writeIdx;
        if (writeIdx === 0 || sum <= 0) {
            this.maxExp = 0;
            this.StartIntervalThink(-1);
            this.Destroy();
            return;
        }
        this.syncInt(this.GetParent(), sum);
        this.StartIntervalThink(math.max(0.03, minExp - now));
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.entries.length = 0;
        const hadInt = this.totalInt !== 0;
        this.totalInt = 0;
        this.maxExp = 0;
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            const bridge = getHubStatusServerBridge();
            if (bridge !== undefined && bridge.clearTempAttrSource !== undefined) {
                bridge.clearTempAttrSource(p, "ot_glaives_pve_int");
            }
            if (hadInt && this.isHero && p.IsAlive()) {
                (p as CDOTA_BaseNPC_Hero).CalculateStatBonus(true);
            }
        }
    }
    AddCustomTransmitterData(): { i: number; h: number } {
        return packTransmitterNumbers({ i: this.totalInt, h: this.isHero ? 1 : 0 });
    }
    HandleCustomTransmitterData(data: { i?: number; h?: number }): void {
        const u = unpackNumbers(data);
        this.totalInt = u.i ?? 0;
        this.isHero = (u.h ?? 0) !== 0;
    }
    DeclareFunctions(): ModifierFunction[] {
        return (MOD_CACHE.glaivesIntBuffFuncs ??= [
            ModifierFunction.STATS_INTELLECT_BONUS,
            ModifierFunction.TOOLTIP,
        ]);
    }
    GetModifierBonusStats_Intellect(): number {
        return this.isHero ? this.totalInt : 0;
    }
    OnTooltip(): number {
        return this.totalInt;
    }
}

/** `@both` Essence Shift stat-drain debuff on `!IsRealHero()` Hero-Creep / Boss victims (`-1.5 ATK / -1 AS / -0.16 Armor` per stack). */
@registerModifier(MOD_FILE, "mod_ot_u_essence_shift_debuff")
export class mod_ot_u_essence_shift_debuff extends BaseModifier {
    IsHidden(): boolean {
        return this.GetStackCount() <= 0;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "slark_essence_shift";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (MOD_CACHE.essenceShiftDebuffFuncs ??= [
            ModifierFunction.PREATTACK_BONUS_DAMAGE,
            ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
            ModifierFunction.PHYSICAL_ARMOR_BONUS,
        ]);
    }
    GetModifierPreAttack_BonusDamage(): number {
        return -UNIT_COMBAT.essenceAttackLoss * this.GetStackCount();
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        return -UNIT_STATUS.essenceSpeedLoss * this.GetStackCount();
    }
    GetModifierPhysicalArmorBonus(): number {
        return -UNIT_STATUS.essenceArmorLoss * this.GetStackCount();
    }
}

/** `@both` Razor Static Link attack-damage drain debuff for `!IsRealHero()` Hero-Creep / Boss targets. */
@registerModifier(MOD_FILE, "mod_ot_u_static_link_debuff")
export class mod_ot_u_static_link_debuff extends UnitAmountModifier {
    IsHidden(): boolean {
        return this.amount <= 0;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    GetTexture(): string {
        return "razor_static_link";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (MOD_CACHE.staticLinkDmgFuncs ??= [ModifierFunction.PREATTACK_BONUS_DAMAGE]);
    }
    GetModifierPreAttack_BonusDamage(): number {
        return -this.amount;
    }
}

/** Permanent hidden intrinsic host subscribing `EB*` / non-hero Slark creature hosts to `ON_ATTACK_LANDED`. */
@registerModifier(MOD_FILE, "modifier_ot_slark_leader_passive")
export class modifier_ot_slark_leader_passive extends BaseModifier {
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
    rebindHubSubscriptions(): void {
        if (!IsServer()) {
            return;
        }
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) {
            getHubStatusServerBridge()?.subscribeSource?.(p, "ON_ATTACK_LANDED", this, this.onSlarkAttackLanded);
        }
    }
    OnCreated(): void {
        if (IsServer()) {
            this.rebindHubSubscriptions();
        }
    }
    OnDestroy(): void {
        if (IsServer()) {
            getHubStatusServerBridge()?.unsubscribeMod(this.GetParent(), this);
        }
    }
    onSlarkAttackLanded(params: ModifierAttackEvent): void {
        if (!IsServer() || params === undefined) {
            return;
        }
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull() && params.attacker === p) {
            getHubStatusServerBridge()?.onSlarkEssenceAttack?.(p, params.target);
        }
    }
}

/** Always-on dummy funnel handling `0.25s` FX/zone sweeps, `ON_DEATH`, `ON_ABILITY_START`, and Culling/Devour/Scythe/Duel spell guards. */
@registerModifier(MOD_FILE, "mod_ot_u_spell_safety_funnel")
export class mod_ot_u_spell_safety_funnel extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    OnCreated(): void {
        if (IS_SRV) {
            this.StartIntervalThink(0.25);
        }
    }
    OnIntervalThink(): void {
        if (IS_SRV) {
            const bridge = cachedServerBridge ?? globalBridgeRef.__otHubStatusServerBridge;
            if (bridge !== undefined && bridge.onSpellSafetyThink !== undefined) {
                bridge.onSpellSafetyThink();
            }
        }
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        if (!IS_SRV) {
            return EMPTY_MODIFIER_STATE;
        }
        return (MOD_CACHE.funnelStates ??= {
            [ModifierState.UNSELECTABLE]: true,
            [ModifierState.NO_HEALTH_BAR]: true,
            [ModifierState.INVULNERABLE]: true,
            [ModifierState.NO_UNIT_COLLISION]: true,
            [ModifierState.NOT_ON_MINIMAP]: true,
            [ModifierState.OUT_OF_GAME]: true,
        });
    }
    DeclareFunctions(): ModifierFunction[] {
        if (!IS_SRV) {
            return EMPTY_MODIFIER_FUNCS;
        }
        return (MOD_CACHE.spellSafetyFuncs ??= [
            ModifierFunction.ON_DEATH,
            ModifierFunction.ON_ABILITY_START,
            ModifierFunction.ON_ABILITY_EXECUTED,
            ModifierFunction.ON_ABILITY_FULLY_CAST,
            ModifierFunction.ON_MODEL_CHANGED,
        ]);
    }
    OnAbilityStart(event: ModifierAbilityEvent): void {
        if (!IS_SRV || event === undefined || event.unit === this.GetParent()) {
            return;
        }
        const bridge = cachedServerBridge ?? globalBridgeRef.__otHubStatusServerBridge;
        if (bridge !== undefined && bridge.onAbilityStart !== undefined) {
            bridge.onAbilityStart(event);
        }
    }
    OnAbilityExecuted(params: ModifierAbilityEvent): void {
        if (IS_SRV && params !== undefined) {
            const bridge = cachedServerBridge ?? globalBridgeRef.__otHubStatusServerBridge;
            if (bridge !== undefined && bridge.onAbilityExecuted !== undefined) {
                bridge.onAbilityExecuted(params);
            }
        }
    }
    OnAbilityFullyCast(params: ModifierAbilityEvent): void {
        if (IS_SRV && params !== undefined) {
            const bridge = cachedServerBridge ?? globalBridgeRef.__otHubStatusServerBridge;
            if (bridge !== undefined && bridge.onAbilityFullyCast !== undefined) {
                bridge.onAbilityFullyCast(params);
            }
        }
    }
    OnDeath(params: ModifierInstanceEvent): void {
        if (IS_SRV && params !== undefined) {
            const bridge = cachedServerBridge ?? globalBridgeRef.__otHubStatusServerBridge;
            if (bridge !== undefined && bridge.onDeath !== undefined) {
                bridge.onDeath(params);
            }
        }
    }
    OnModelChanged(params: ModifierUnitEvent): void {
        if (IS_SRV && params !== undefined) {
            const bridge = cachedServerBridge ?? globalBridgeRef.__otHubStatusServerBridge;
            if (bridge !== undefined && bridge.onModelChanged !== undefined) {
                bridge.onModelChanged(params);
            }
        }
    }
}

/** Ref-counted combat/practice funnel isolating high-frequency `ON_ATTACK_LANDED` and `ON_TAKEDAMAGE` callbacks. */
@registerModifier(MOD_FILE, "mod_ot_u_hit_damage_funnel")
export class mod_ot_u_hit_damage_funnel extends BaseModifier {
    IsHidden(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return false;
    }
    RemoveOnDeath(): boolean {
        return false;
    }
    DeclareFunctions(): ModifierFunction[] {
        if (!IS_SRV) {
            return EMPTY_MODIFIER_FUNCS;
        }
        return (MOD_CACHE.hitDamageFuncs ??= [
            ModifierFunction.ON_ATTACK_LANDED,
            ModifierFunction.ON_TAKEDAMAGE,
        ]);
    }
    OnAttackLanded(params: ModifierAttackEvent): void {
        if (IS_SRV && params !== undefined) {
            const bridge = cachedServerBridge ?? globalBridgeRef.__otHubStatusServerBridge;
            if (bridge !== undefined && bridge.onAttackLanded !== undefined) {
                bridge.onAttackLanded(params);
            }
        }
    }
    OnTakeDamage(params: ModifierInstanceEvent): void {
        if (IS_SRV && params !== undefined) {
            const bridge = cachedServerBridge ?? globalBridgeRef.__otHubStatusServerBridge;
            if (bridge !== undefined && bridge.onTakeDamage !== undefined) {
                bridge.onTakeDamage(params);
            }
        }
    }
}
