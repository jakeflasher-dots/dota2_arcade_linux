import { queueAmountRefresh, releaseAmount } from "../shared/amount_modifier";
import * as Wire from "../shared/number_wire";
import * as Tune from "../shared/client_modifier_tuning_generated";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import * as Relic from "../shared/legacy_relics";
import * as Carrier from "../shared/client_carrier_modifiers";
import * as Tw from "./ot_timewarped_common";
import * as Soa from "../core/unit_state_soa";
import { UnitFlag } from "../core/unit_state_soa";
import { isCombatActive } from "../core/combat_runtime_host";
import { setUnitBatAdjust } from "../modifiers/ot_core_stat_modifiers";

/**
 * `@both` (Server + Client Modifier VM) Legacy-Keystone Boss Relic modifiers and Focus Mark
 * (`items/ot_boss_relic_modifiers.ts`). Extracted cleanly from `modifiers/ot_omg_modifiers.ts`.
 */

const MOD_FILE = "items/ot_boss_relic_modifiers.lua";

interface LazyRelicEventHub {
    addShield(unit: CDOTA_BaseNPC, stacksIn: number): void;
    addFury(unit: CDOTA_BaseNPC, stacksIn: number): void;
    subscribeAnyDeath?<M extends CDOTA_Buff>(
        unit: CDOTA_BaseNPC | undefined,
        mod: M,
        fn: (this: M, deadUnit: CDOTA_BaseNPC, killer: CDOTA_BaseNPC | undefined) => void,
    ): void;
    unsubscribeMod(unit: CDOTA_BaseNPC | undefined, mod: CDOTA_Buff | undefined): void;
}

class RelicPermanentHiddenModifier extends BaseModifier {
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
}

const R = {
    cachedServerEventHub: undefined as LazyRelicEventHub | undefined,
    emptyKv: {} as Record<string, never>,
    clientUpgSnapFrame: -1,
    clientUpgSnap: undefined as OtOmgUpgradesNetTable | undefined,
    rubickLegacyCdrFuncs: undefined as ModifierFunction[] | undefined,
    legacyRelicEnemyStatsFuncs: undefined as ModifierFunction[] | undefined,
    giantTreadFuncs: undefined as ModifierFunction[] | undefined,
    giantTreadSlowFuncs: undefined as ModifierFunction[] | undefined,
    armorVerdictShredFuncs: undefined as ModifierFunction[] | undefined,
    furyBodyFuncs: undefined as ModifierFunction[] | undefined,
    interlacedFuncs: undefined as ModifierFunction[] | undefined,
    focusMarkFuncs: undefined as ModifierFunction[] | undefined,

    getServerEventHub(): LazyRelicEventHub | undefined {
        if (!IsServer()) return undefined;
        if (R.cachedServerEventHub === undefined) {
            const dynReq = require as unknown as (this: void, modName: string) => { UnitEventHub?: LazyRelicEventHub };
            R.cachedServerEventHub = dynReq("units.combat_event_hub").UnitEventHub;
        }
        return R.cachedServerEventHub;
    },

    getOmgUpgradesSnap(): OtOmgUpgradesNetTable | undefined {
        if (IsServer()) {
            const g = (globalThis as unknown as { __otServerOmgUpgradesSnap?: OtOmgUpgradesNetTable })
                .__otServerOmgUpgradesSnap;
            if (g !== undefined) return g;
            return CustomNetTables.GetTableValue("ot_omg_upgrades", "commander") as OtOmgUpgradesNetTable | undefined;
        }
        const frame = GetFrameCount();
        if (frame !== R.clientUpgSnapFrame) {
            R.clientUpgSnapFrame = frame;
            R.clientUpgSnap = CustomNetTables.GetTableValue("ot_omg_upgrades", "commander") as
                | OtOmgUpgradesNetTable
                | undefined;
        }
        return R.clientUpgSnap;
    },

    isLiveCombatPhaseOnServer(unit: CDOTA_BaseNPC | undefined): boolean {
        if (!IsServer() || unit === undefined || unit.IsNull() || !isCombatActive()) return false;
        const eIdx = Soa.uEntIdx(unit);
        if (eIdx < 0) return false;
        return (Soa.UnitStateSoA.peaceStandbyCount[eIdx] ?? 0) <= 0;
    },

    legacyChild(id: OtBodyForgeKeystoneId): string | undefined {
        if (id === "giant_tread" || id === "interlaced" || id === "mana_ward" || id === "fury_body") {
            return "modifier_ot_keystone_" + id;
        }
        return undefined;
    },

    isEnemyStatLegacyRelic(id: OtBodyForgeKeystoneId): boolean {
        return id === "triad_immunity" || id === "featherward" || id === "rubick_legacy";
    },
};

/** Conditional `rubick_legacy` CDR child modifier for Commander (attached only while `rubick_legacy` is equipped). */
@registerModifier(MOD_FILE)
export class modifier_ot_rubick_legacy_cdr extends RelicPermanentHiddenModifier {
    private cachedRev = -1;
    private rubickRunes = 0;

    override IsPermanent(): boolean {
        return false;
    }

    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.IGNORE_INVULNERABLE;
    }

    DeclareFunctions(): ModifierFunction[] {
        return (R.rubickLegacyCdrFuncs ??= [ModifierFunction.COOLDOWN_PERCENTAGE]);
    }

    GetModifierPercentageCooldown(): number {
        const tbl = R.getOmgUpgradesSnap();
        if (tbl !== undefined) {
            const rev = tbl.rev ?? 0;
            if (rev !== this.cachedRev) {
                this.cachedRev = rev;
                this.rubickRunes = tbl.rubick_runes ?? 0;
            }
        }
        if (this.rubickRunes <= 0) return 0;
        const item = Relic.worn(this.GetParent(), "rubick_legacy");
        if (item === undefined) return 0;
        const maxRunes = Relic.value(item, "maxRunes");
        const cdrPerRune = Relic.value(item, "cdrPerRunePct");
        const rawPct = Math.min(
            Tune.CAST_BRIDGE_GEN.cooldownCapPct,
            Math.max(0, Math.min(maxRunes, this.rubickRunes) * cdrPerRune),
        );
        return Math.floor(rawPct * 10 + 0.5) / 10;
    }
}

/** Commander pulses follow the round clock. A later boss or mirror begins
 * its own clock on spawn, using the same injury/ice cancellation rules. */
export function pulseLegacyRelic(unit: CDOTA_BaseNPC, item: Relic.RelicPower, id: "aegis_body" | "fury_body"): void {
    if (
        !R.isLiveCombatPhaseOnServer(unit) ||
        !unit.IsAlive() ||
        Soa.hasEntFlag(unit, UnitFlag.DEFEATED | UnitFlag.BANISHED)
    ) {
        return;
    }
    const hub = R.getServerEventHub();
    if (!hub) return;
    if (id === "fury_body") {
        hub.addFury(unit, Relic.value(item, "furyGainPerPulse"));
    } else if (item.pulseShield !== undefined && item.pulseShield > 0) {
        hub.addShield(unit, item.pulseShield);
    }
}

interface EnemyLegacyRelicStatsTx {
    dr: number;
    eva: number;
    sp: number;
    cdr: number;
}

/** Enemy-only stat child for `triad_immunity`, `featherward`, and `rubick_legacy` (never attached to Commander). */
@registerModifier(MOD_FILE)
export class modifier_ot_legacy_boss_relic_stats extends RelicPermanentHiddenModifier {
    private dr = 0;
    private eva = 0;
    private sp = 0;
    private cdr = 0;
    private txSynced = false;
    private cachedTriadRef?: Record<string, number>;
    private cachedFeatherRef?: Record<string, number>;
    private cachedRubickRef?: Record<string, number>;
    private cachedRubickStacks = -1;
    private rubickHostMod?: CDOTA_Buff;
    private readonly txData: EnemyLegacyRelicStatsTx = { dr: 0, eva: 0, sp: 0, cdr: 0 };

    override IsPermanent(): boolean {
        return false;
    }

    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.IGNORE_INVULNERABLE;
    }

    OnCreated(): void {
        if (IsServer()) {
            this.SetHasCustomTransmitterData(true);
        }
    }

    OnDestroy(): void {
        this.rubickHostMod = undefined;
        this.cachedTriadRef = undefined;
        this.cachedFeatherRef = undefined;
        this.cachedRubickRef = undefined;
    }

    public syncEnemyStats(
        parent: CDOTA_BaseNPC,
        rubickHostOverride?: CDOTA_Buff,
        excludePower?: OtBodyForgeKeystoneId,
    ): boolean {
        if (!IsServer() || parent.IsNull() || parent.GetTeamNumber() !== DotaTeam.BADGUYS) {
            return false;
        }
        const triad = excludePower === "triad_immunity" ? undefined : Relic.equipped(parent, "triad_immunity");
        const feather = excludePower === "featherward" ? undefined : Relic.equipped(parent, "featherward");
        const rubick = excludePower === "rubick_legacy" ? undefined : Relic.equipped(parent, "rubick_legacy");
        if (triad === undefined && feather === undefined && rubick === undefined) {
            return false;
        }
        if (rubickHostOverride !== undefined && !rubickHostOverride.IsNull()) {
            this.rubickHostMod = rubickHostOverride;
        } else if (rubick?.modifier !== undefined && !rubick.modifier.IsNull()) {
            this.rubickHostMod = rubick.modifier;
        } else if (rubick === undefined) {
            this.rubickHostMod = undefined;
        }
        const nextDr = triad !== undefined ? -Relic.triadReduction(triad) : 0;
        const nextEva = feather !== undefined ? Relic.value(feather, "evasionBonusPct") : 0;
        let nextSp = 0;
        let nextCdr = 0;
        let stacks = 0;
        if (rubick !== undefined) {
            const host = this.rubickHostMod;
            stacks = host !== undefined && !host.IsNull() ? host.GetStackCount() : 0;
            const maxRunes = Relic.value(rubick, "maxRunes");
            const count = Math.min(stacks, maxRunes);
            const spPerRune = Relic.value(rubick, "spellAmpPerRunePct");
            const cdrPerRune = Relic.value(rubick, "cdrPerRunePct");
            if (spPerRune !== 0 && count > 0) {
                nextSp = spPerRune * count;
            }
            if (cdrPerRune !== 0 && count > 0) {
                const rawCdr = Math.min(Tune.CAST_BRIDGE_GEN.cooldownCapPct, cdrPerRune * count);
                nextCdr = Math.floor(rawCdr * 10 + 0.5) / 10;
            }
        }
        this.cachedTriadRef = triad?.values;
        this.cachedFeatherRef = feather?.values;
        this.cachedRubickRef = rubick?.values;
        this.cachedRubickStacks = stacks;
        const changed =
            !this.txSynced ||
            this.dr !== nextDr ||
            this.eva !== nextEva ||
            this.sp !== nextSp ||
            this.cdr !== nextCdr;
        this.dr = nextDr;
        this.eva = nextEva;
        this.sp = nextSp;
        this.cdr = nextCdr;
        if (changed) {
            this.txSynced = true;
            this.SendBuffRefreshToClients();
        }
        return true;
    }

    private isReady(): boolean {
        const p = this.GetParent();
        if (p === undefined || p.IsNull() || (typeof p.IsMuted === "function" && p.IsMuted())) {
            return false;
        }
        if (IsServer()) {
            const triad = Relic.equipped(p, "triad_immunity");
            const feather = Relic.equipped(p, "featherward");
            const rubick = Relic.equipped(p, "rubick_legacy");
            const host =
                rubick?.modifier !== undefined && !rubick.modifier.IsNull() ? rubick.modifier : this.rubickHostMod;
            const stacks = rubick !== undefined && host !== undefined && !host.IsNull() ? host.GetStackCount() : 0;
            if (
                triad?.values !== this.cachedTriadRef ||
                feather?.values !== this.cachedFeatherRef ||
                rubick?.values !== this.cachedRubickRef ||
                stacks !== this.cachedRubickStacks
            ) {
                this.syncEnemyStats(p, host);
            }
        }
        return true;
    }

    AddCustomTransmitterData(): EnemyLegacyRelicStatsTx {
        const tx = this.txData;
        tx.dr = this.dr;
        tx.eva = this.eva;
        tx.sp = this.sp;
        tx.cdr = this.cdr;
        return Wire.packTransmitterNumbers(tx);
    }

    HandleCustomTransmitterData(data: Partial<EnemyLegacyRelicStatsTx>): void {
        data = Wire.unpackNumbers(data);
        this.dr = data.dr ?? 0;
        this.eva = data.eva ?? 0;
        this.sp = data.sp ?? 0;
        this.cdr = data.cdr ?? 0;
    }

    DeclareFunctions(): ModifierFunction[] {
        return (R.legacyRelicEnemyStatsFuncs ??= [
            ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
            ModifierFunction.EVASION_CONSTANT,
            ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
            ModifierFunction.COOLDOWN_PERCENTAGE,
        ]);
    }

    GetModifierIncomingDamage_Percentage(event?: ModifierAttackEvent): number {
        if (!this.isReady() || this.dr >= 0) return 0;
        if (!IsServer()) return this.dr;
        const p = this.GetParent();
        if (p === undefined || p.IsNull()) return 0;
        const dmgType = event !== undefined ? event.damage_type : undefined;
        const inf = event !== undefined ? event.inflictor : undefined;
        const att = event !== undefined ? event.attacker : undefined;
        return Soa.computeDagAdditiveDrPct(
            p,
            0x40000000,
            -this.dr,
            Soa.FORGE_DR_CAP,
            dmgType === DamageTypes.MAGICAL,
            Soa.MAX_COMBINED_DAG_DR_PCT,
            dmgType,
            inf,
            att,
        );
    }
    GetModifierEvasion_Constant(): number {
        return this.isReady() ? this.eva : 0;
    }
    GetModifierSpellAmplify_Percentage(): number {
        return this.isReady() ? this.sp : 0;
    }
    GetModifierPercentageCooldown(): number {
        return this.isReady() ? this.cdr : 0;
    }
}

/** One 0-func host instance per equipped identity. Named children own active/stat callbacks only when needed. */
@registerModifier(MOD_FILE)
export class modifier_ot_legacy_boss_relic extends RelicPermanentHiddenModifier {
    private power?: OtBodyForgeKeystoneId;

    override IsPermanent(): boolean {
        return false;
    }
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.MULTIPLE | ModifierAttribute.IGNORE_INVULNERABLE;
    }
    public snapshot?: Relic.RelicPower;

    private syncEnemyStatsChild(parent: CDOTA_BaseNPC, excludeSelf = false): void {
        if (!IsServer() || parent.IsNull() || parent.GetTeamNumber() !== DotaTeam.BADGUYS) return;
        const id = this.power;
        if (id === undefined || !R.isEnemyStatLegacyRelic(id)) return;
        const existing = parent.FindModifierByName(modifier_ot_legacy_boss_relic_stats.name) as
            | modifier_ot_legacy_boss_relic_stats
            | undefined;
        if (excludeSelf) {
            if (existing === undefined || existing.IsNull()) return;
            if (!existing.syncEnemyStats(parent, undefined, id)) {
                existing.Destroy();
            }
            return;
        }
        const statsMod =
            existing !== undefined && !existing.IsNull()
                ? existing
                : (parent.AddNewModifier(parent, undefined, modifier_ot_legacy_boss_relic_stats.name, R.emptyKv) as
                      | modifier_ot_legacy_boss_relic_stats
                      | undefined);
        if (statsMod !== undefined && !statsMod.IsNull()) {
            statsMod.syncEnemyStats(parent, id === "rubick_legacy" ? this : undefined);
        }
    }

    private pushChildPower(parent: CDOTA_BaseNPC | undefined, id: OtBodyForgeKeystoneId, effect: Relic.RelicPower): void {
        const child = R.legacyChild(id);
        if (!child || parent === undefined || parent.IsNull()) return;
        const installed = parent.FindModifierByName(child) as
            | (CDOTA_Buff & { bindRelicPower?: (power: Relic.RelicPower) => void })
            | undefined;
        if (installed && !installed.IsNull() && installed.bindRelicPower !== undefined) {
            installed.bindRelicPower(effect);
        }
    }

    AddCustomTransmitterData(): object {
        const id = this.power;
        if (!id) return {};
        const p = this.GetParent();
        const eff = Relic.equipped(p, id);
        if (eff !== undefined) {
            this.pushChildPower(p, id, eff);
            if (p !== undefined && !p.IsNull() && p.GetTeamNumber() === DotaTeam.BADGUYS) {
                this.syncEnemyStatsChild(p, false);
            }
        }
        return Wire.packTransmitterNumbers({ id, ...eff?.values });
    }

    HandleCustomTransmitterData(data: { id?: OtBodyForgeKeystoneId }): void {
        if (!data.id || IsServer()) return;
        this.power = data.id;
        const snap: Relic.RelicPower = { values: Wire.unpackNumbers(data) as Record<string, number> };
        this.snapshot = snap;
        Carrier.bindCarrierModifier(this, data.id);
        this.pushChildPower(this.GetParent(), data.id, snap);
    }

    OnCreated(params: { power?: OtBodyForgeKeystoneId }): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        const id = params.power;
        if (!id || !parent || parent.IsNull() || parent.IsIllusion()) return;
        const effect = Relic.equipped(parent, id);
        if (!effect) return;
        this.power = id;
        this.SetHasCustomTransmitterData(true);
        const idx = Soa.uEntIdx(parent);
        if (idx >= 0) {
            Soa.UnitStateSoA.legacyRelicFlags[idx] = (Soa.UnitStateSoA.legacyRelicFlags[idx] ?? 0) | Relic.FLAGS[id];
        }
        const child = R.legacyChild(id);
        if (child) {
            let installed = parent.FindModifierByName(child);
            if (!installed || installed.IsNull()) {
                installed = parent.AddNewModifier(parent, undefined, child, R.emptyKv);
                if (!installed || installed.IsNull()) return;
            }
            const binder = installed as CDOTA_Buff & { bindRelicPower?: (power: Relic.RelicPower) => void };
            if (binder.bindRelicPower !== undefined) {
                binder.bindRelicPower(effect);
            }
        }
        effect.attached = true;
        if (parent.GetTeamNumber() !== DotaTeam.BADGUYS) {
            if (id === "rubick_legacy" && !parent.HasModifier(modifier_ot_rubick_legacy_cdr.name)) {
                parent.AddNewModifier(parent, undefined, modifier_ot_rubick_legacy_cdr.name, R.emptyKv);
            }
            return;
        }
        if (id === "aegis_body" || id === "fury_body") {
            this.StartIntervalThink(Math.max(0.03, Relic.value(effect, "firstPulseDelaySec")));
        } else if (id === "rubick_legacy") {
            this.snapshotEnemyRunes(parent);
        }
        if (R.isEnemyStatLegacyRelic(id)) {
            this.syncEnemyStatsChild(parent, false);
        }
    }

    private snapshotEnemyRunes(parent: CDOTA_BaseNPC): void {
        const seen: Record<string, boolean | undefined> = {};
        let count = 0;
        const slots = parent.GetAbilityCount();
        for (let i = 0; i < slots; i++) {
            const ab = parent.GetAbilityByIndex(i);
            if (!ab || ab.IsNull() || ab.GetLevel() <= 0 || ab.IsPassive() || ab.IsHidden()) continue;
            const name = ab.GetAbilityName();
            if (seen[name] || !Relic.isRuneCast(name, ab)) continue;
            seen[name] = true;
            count++;
        }
        this.SetStackCount(count);
    }

    OnRefresh(): void {
        if (IsServer() && this.power === "rubick_legacy") {
            const parent = this.GetParent();
            if (parent !== undefined && !parent.IsNull() && parent.GetTeamNumber() === DotaTeam.BADGUYS) {
                this.snapshotEnemyRunes(parent);
                this.syncEnemyStatsChild(parent, false);
            }
        }
    }

    OnDestroy(): void {
        if (!this.power) return;
        if (!IsServer()) {
            Carrier.unbindCarrierModifier(this, this.power);
            return;
        }
        const parent = this.GetParent();
        if (!parent || parent.IsNull()) return;
        const current = Relic.equipped(parent, this.power)?.modifier;
        if (current && current !== this) return;
        const idx = Soa.uEntIdx(parent);
        if (idx >= 0) {
            Soa.UnitStateSoA.legacyRelicFlags[idx] =
                (Soa.UnitStateSoA.legacyRelicFlags[idx] ?? 0) & ~Relic.FLAGS[this.power];
        }
        const child = R.legacyChild(this.power);
        if (child) parent.RemoveModifierByName(child);
        if (parent.GetTeamNumber() !== DotaTeam.BADGUYS) {
            if (this.power === "rubick_legacy") {
                parent.RemoveModifierByName(modifier_ot_rubick_legacy_cdr.name);
            }
        } else if (R.isEnemyStatLegacyRelic(this.power)) {
            this.syncEnemyStatsChild(parent, true);
        }
    }

    OnIntervalThink(): void {
        if (!IsServer()) return;
        const id = this.power;
        if (id !== "aegis_body" && id !== "fury_body") return;
        const p = this.GetParent();
        const item = Relic.worn(p, id);
        if (!item) return;
        pulseLegacyRelic(p, item, id);
        this.StartIntervalThink(Math.max(0.1, Relic.value(item, "pulseIntervalSec")));
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_keystone_giant_tread extends BaseModifier {
    private boundPower?: Relic.RelicPower;
    private clientHostMod?: modifier_ot_legacy_boss_relic;
    private cachedValuesRef?: Record<string, number>;
    private cachedModelScalePct = 0;
    private cachedMaxHpPct = 0;

    IsHidden(): boolean {
        return false;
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
    GetTexture(): string {
        return Relic.texture("giant_tread");
    }
    public bindRelicPower(power: Relic.RelicPower): void {
        this.boundPower = power;
        this.cachedValuesRef = power.values;
        this.cachedModelScalePct = Relic.value(power, "modelScalePct");
        this.cachedMaxHpPct = Relic.value(power, "maxHpPct");
    }
    private ensureCached(p: CDOTA_BaseNPC): boolean {
        if (IsServer()) {
            let power = this.boundPower;
            if (power === undefined) {
                power = Relic.equipped(p, "giant_tread");
                this.boundPower = power;
            }
            if (power === undefined) return false;
            if (power.values !== this.cachedValuesRef) {
                this.bindRelicPower(power);
            }
            return true;
        }
        let host = this.clientHostMod;
        if (host === undefined || host.IsNull()) {
            host = Carrier.clientCarrierModifier(p, "giant_tread") as modifier_ot_legacy_boss_relic | undefined;
            this.clientHostMod = host;
        }
        const snap = host?.snapshot ?? this.boundPower;
        if (snap === undefined) return false;
        if (snap.values !== this.cachedValuesRef) {
            this.bindRelicPower(snap);
        }
        return true;
    }
    OnCreated(): void {
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) this.ensureCached(p);
    }
    DeclareFunctions(): ModifierFunction[] {
        return (R.giantTreadFuncs ??= [
            ModifierFunction.MODEL_SCALE,
            ModifierFunction.EXTRA_HEALTH_PERCENTAGE,
        ]);
    }
    GetModifierModelScale(): number {
        const p = this.GetParent();
        if (!p || p.IsNull() || (typeof p.IsMuted === "function" && p.IsMuted())) return 0;
        return this.ensureCached(p) ? this.cachedModelScalePct : 0;
    }
    GetModifierExtraHealthPercentage(): number {
        const p = this.GetParent();
        if (!p || p.IsNull() || (typeof p.IsMuted === "function" && p.IsMuted())) return 0;
        return this.ensureCached(p) ? this.cachedMaxHpPct : 0;
    }

    OnIntervalThink(): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (
            !parent ||
            parent.IsNull() ||
            !parent.IsAlive() ||
            parent.PassivesDisabled() ||
            !R.isLiveCombatPhaseOnServer(parent)
        ) {
            return;
        }
        const item = Relic.worn(parent, "giant_tread");
        if (
            !item?.source ||
            item.source.IsNull() ||
            item.stompDamage === undefined ||
            Soa.hasEntFlag(parent, UnitFlag.DEFEATED | UnitFlag.BANISHED)
        ) {
            return;
        }
        const damage = item.stompDamage;
        const enemies = FindUnitsInRadius(
            parent.GetTeamNumber(),
            parent.GetAbsOrigin(),
            undefined,
            Relic.value(item, "pulseRadius"),
            UnitTargetTeam.ENEMY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.ANY,
            false,
        );
        const slow = Relic.value(item, "asSlow");
        const duration = Relic.value(item, "asSlowDurationSec");
        for (const enemy of enemies) {
            if (!enemy || enemy.IsNull() || !enemy.IsAlive() || Soa.hasEntFlag(enemy, UnitFlag.DEFEATED | UnitFlag.BANISHED)) {
                continue;
            }
            if (!item.source || item.source.IsNull() || parent.IsNull() || !parent.IsAlive()) break;
            Tw.dealEchoItemDamage(parent, enemy, item.source, damage, DamageTypes.MAGICAL);
            if (!item.source || parent.IsNull() || !parent.IsAlive()) break;
            if (!enemy.IsNull() && enemy.IsAlive() && duration > 0 && slow > 0) {
                enemy.AddNewModifier(parent, undefined, modifier_ot_keystone_giant_tread_slow.name, { duration, slow });
            }
        }
    }
}

/** 巨兽践踏. Snapshot the slow so its debuff can finish after the item is removed. */
@registerModifier(MOD_FILE)
export class modifier_ot_keystone_giant_tread_slow extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        return Relic.texture("giant_tread");
    }
    DeclareFunctions(): ModifierFunction[] {
        return (R.giantTreadSlowFuncs ??= [ModifierFunction.ATTACKSPEED_BONUS_CONSTANT]);
    }
    private slow = 0;
    OnDestroy(): void {
        releaseAmount(this);
        Relic.endTimedEffect(this);
    }
    OnCreated(params: { slow?: number }): void {
        if (!IsServer()) return;
        Relic.trackTimedEffect(this);
        this.slow = Math.abs(params.slow ?? 0);
        this.SetHasCustomTransmitterData(true);
    }
    OnRefresh(params: { slow?: number }): void {
        if (!IsServer()) return;
        const slow = Math.abs(params.slow ?? 0);
        if (this.slow !== slow) {
            this.slow = slow;
            queueAmountRefresh(this);
        }
    }
    AddCustomTransmitterData(): { slow: number } {
        return Wire.packTransmitterNumbers({ slow: this.slow });
    }
    HandleCustomTransmitterData(data: { slow?: number }): void {
        this.slow = Wire.unpackNumbers(data).slow ?? 0;
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        return -this.slow;
    }
}

/** 碎甲重击. Snapshot the current shred amount and retain the visible stack count. */
@registerModifier(MOD_FILE)
export class modifier_ot_keystone_armor_verdict_shred extends BaseModifier {
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        return Relic.texture("armor_verdict");
    }
    private amount = 0;
    OnDestroy(): void {
        releaseAmount(this);
        Relic.endTimedEffect(this);
    }
    OnCreated(params: { armor?: number }): void {
        if (!IsServer()) return;
        Relic.trackTimedEffect(this);
        this.amount = Math.abs(params.armor ?? 0);
        this.SetStackCount(1);
        this.SetHasCustomTransmitterData(true);
    }
    OnRefresh(params: { armor?: number; cap?: number }): void {
        if (!IsServer()) return;
        const cap = Math.max(1, Math.floor(params.cap ?? 1));
        this.SetStackCount(Math.min(cap, this.GetStackCount() + 1));
        const amount = Math.abs(params.armor ?? 0);
        if (this.amount !== amount) {
            this.amount = amount;
            queueAmountRefresh(this);
        }
    }
    AddCustomTransmitterData(): { amount: number } {
        return Wire.packTransmitterNumbers({ amount: this.amount });
    }
    HandleCustomTransmitterData(data: { amount?: number }): void {
        this.amount = Wire.unpackNumbers(data).amount ?? 0;
    }
    DeclareFunctions(): ModifierFunction[] {
        return (R.armorVerdictShredFuncs ??= [ModifierFunction.PHYSICAL_ARMOR_BONUS]);
    }
    GetModifierPhysicalArmorBonus(): number {
        return -this.amount * Math.max(1, this.GetStackCount());
    }
}

/** 怒火战躯. Equipped attack bonuses are independent of the ice cancellation meter. */
@registerModifier(MOD_FILE)
export class modifier_ot_keystone_fury_body extends BaseModifier {
    private boundPower?: Relic.RelicPower;
    private clientHostMod?: modifier_ot_legacy_boss_relic;
    private cachedValuesRef?: Record<string, number>;
    private cachedEnrageBaseAtkPct = 0;
    private cachedEnrageBatAdjust = 0;
    private appliedBatEnt?: CDOTA_BaseNPC;

    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return false;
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
    GetTexture(): string {
        return Relic.texture("fury_body");
    }
    public bindRelicPower(power: Relic.RelicPower): void {
        this.boundPower = power;
        this.cachedValuesRef = power.values;
        this.cachedEnrageBaseAtkPct = Relic.value(power, "enrageBaseAtkPct");
        this.cachedEnrageBatAdjust = Relic.value(power, "enrageBatAdjust");
        if (IsServer()) {
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const adj = -this.cachedEnrageBatAdjust;
                this.appliedBatEnt = adj !== 0 ? p : undefined;
                setUnitBatAdjust(p, this, adj, true);
            }
        }
    }
    private ensureCached(p: CDOTA_BaseNPC): boolean {
        if (IsServer()) {
            let power = this.boundPower;
            if (power === undefined) {
                power = Relic.equipped(p, "fury_body");
                this.boundPower = power;
            }
            if (power === undefined) return false;
            if (power.values !== this.cachedValuesRef) {
                this.bindRelicPower(power);
            }
            return true;
        }
        let host = this.clientHostMod;
        if (host === undefined || host.IsNull()) {
            host = Carrier.clientCarrierModifier(p, "fury_body") as modifier_ot_legacy_boss_relic | undefined;
            this.clientHostMod = host;
        }
        const snap = host?.snapshot ?? this.boundPower;
        if (snap === undefined) return false;
        if (snap.values !== this.cachedValuesRef) {
            this.bindRelicPower(snap);
        }
        return true;
    }
    OnCreated(): void {
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) this.ensureCached(p);
    }
    OnDestroy(): void {
        if (IsServer()) {
            const p = this.GetParent();
            const target = p !== undefined && !p.IsNull() ? p : this.appliedBatEnt;
            if (target !== undefined) {
                setUnitBatAdjust(target, this, 0, true);
                this.appliedBatEnt = undefined;
            }
        }
    }
    DeclareFunctions(): ModifierFunction[] {
        return (R.furyBodyFuncs ??= [ModifierFunction.BASEDAMAGEOUTGOING_PERCENTAGE]);
    }
    GetModifierBaseDamageOutgoing_Percentage(): number {
        const p = this.GetParent();
        if (!p || p.IsNull() || (typeof p.IsMuted === "function" && p.IsMuted())) return 0;
        return this.ensureCached(p) ? this.cachedEnrageBaseAtkPct : 0;
    }
}

/** 法力护盾. The damage filter absorbs hits. Unit death events restore mana. */
@registerModifier(MOD_FILE)
export class modifier_ot_keystone_mana_ward extends BaseModifier {
    IsHidden(): boolean {
        return false;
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
    GetTexture(): string {
        return Relic.texture("mana_ward");
    }

    rebindHubSubscriptions(): void {
        if (!IsServer()) return;
        const p = this.GetParent();
        const hub = R.getServerEventHub();
        if (hub !== undefined && p !== undefined && !p.IsNull()) {
            hub.subscribeAnyDeath?.(p, this, this.onCombatUnitDied);
        }
    }

    OnCreated(): void {
        if (!IsServer()) return;
        this.rebindHubSubscriptions();
    }

    OnDestroy(): void {
        if (IsServer()) {
            R.getServerEventHub()?.unsubscribeMod(this.GetParent(), this);
        }
    }

    onCombatUnitDied(deadUnit: CDOTA_BaseNPC): void {
        if (!IsServer()) return;
        const parent = this.GetParent();
        if (
            parent === undefined ||
            parent.IsNull() ||
            !parent.IsAlive() ||
            parent.PassivesDisabled() ||
            deadUnit === undefined ||
            deadUnit.IsNull() ||
            deadUnit.GetTeamNumber() === parent.GetTeamNumber()
        ) {
            return;
        }
        const maxMp = parent.GetMaxMana();
        if (maxMp > 0) {
            const item = Relic.worn(parent, "mana_ward");
            if (!item) return;
            const minRestore = Relic.value(item, "killManaRestoreMin");
            const pctRestore = Relic.value(item, "killManaRestorePct") * 0.01;
            parent.GiveMana(Math.max(minRestore, maxMp * pctRestore));
        }
    }
}

/** 攻法交错. All four bonuses are equipment properties. */
@registerModifier(MOD_FILE)
export class modifier_ot_keystone_interlaced extends BaseModifier {
    private boundPower?: Relic.RelicPower;
    private clientHostMod?: modifier_ot_legacy_boss_relic;
    private cachedValuesRef?: Record<string, number>;
    private cachedMartialSpellAmpPct = 0;
    private cachedArcaneAsBonus = 0;
    private cachedBothMsPct = 0;
    private cachedBothAllDmgPct = 0;

    IsHidden(): boolean {
        return false;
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
    GetTexture(): string {
        return Relic.texture("interlaced");
    }
    public bindRelicPower(power: Relic.RelicPower): void {
        this.boundPower = power;
        this.cachedValuesRef = power.values;
        this.cachedMartialSpellAmpPct = Relic.value(power, "martialSpellAmpPct");
        this.cachedArcaneAsBonus = Relic.value(power, "arcaneAsBonus");
        this.cachedBothMsPct = Relic.value(power, "bothMsPct");
        this.cachedBothAllDmgPct = Relic.value(power, "bothAllDmgPct");
    }
    private ensureCached(p: CDOTA_BaseNPC): boolean {
        if (IsServer()) {
            let power = this.boundPower;
            if (power === undefined) {
                power = Relic.equipped(p, "interlaced");
                this.boundPower = power;
            }
            if (power === undefined) return false;
            if (power.values !== this.cachedValuesRef) {
                this.bindRelicPower(power);
            }
            return true;
        }
        let host = this.clientHostMod;
        if (host === undefined || host.IsNull()) {
            host = Carrier.clientCarrierModifier(p, "interlaced") as modifier_ot_legacy_boss_relic | undefined;
            this.clientHostMod = host;
        }
        const snap = host?.snapshot ?? this.boundPower;
        if (snap === undefined) return false;
        if (snap.values !== this.cachedValuesRef) {
            this.bindRelicPower(snap);
        }
        return true;
    }
    OnCreated(): void {
        const p = this.GetParent();
        if (p !== undefined && !p.IsNull()) this.ensureCached(p);
    }

    DeclareFunctions(): ModifierFunction[] {
        return (R.interlacedFuncs ??= [
            ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
            ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
            ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
            ModifierFunction.TOTALDAMAGEOUTGOING_PERCENTAGE,
        ]);
    }

    GetModifierSpellAmplify_Percentage(): number {
        const p = this.GetParent();
        if (!p || p.IsNull() || (typeof p.IsMuted === "function" && p.IsMuted())) return 0;
        return this.ensureCached(p) ? this.cachedMartialSpellAmpPct : 0;
    }
    GetModifierAttackSpeedBonus_Constant(): number {
        const p = this.GetParent();
        if (!p || p.IsNull() || (typeof p.IsMuted === "function" && p.IsMuted())) return 0;
        return this.ensureCached(p) ? this.cachedArcaneAsBonus : 0;
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        const p = this.GetParent();
        if (!p || p.IsNull() || (typeof p.IsMuted === "function" && p.IsMuted())) return 0;
        return this.ensureCached(p) ? this.cachedBothMsPct : 0;
    }
    GetModifierTotalDamageOutgoing_Percentage(): number {
        const p = this.GetParent();
        if (!p || p.IsNull() || (typeof p.IsMuted === "function" && p.IsMuted())) return 0;
        return this.ensureCached(p) ? this.cachedBothAllDmgPct : 0;
    }
}

/** Mark duration is per target. The percentage is shared by both VMs. */
@registerModifier(MOD_FILE)
export class modifier_ot_focus_mark extends BaseModifier {
    private trackedEntIdx = -1;

    private stampFocusMark(): void {
        const eIdx = Soa.uEntIdx(this.GetParent());
        if (eIdx >= 0) {
            this.trackedEntIdx = eIdx;
            Soa.UnitStateSoA.focusMarkedUntil[eIdx] = GameRules.GetGameTime() + this.GetDuration();
        }
    }

    OnCreated(): void {
        if (!IsServer()) return;
        this.stampFocusMark();
    }
    OnRefresh(): void {
        if (!IsServer()) return;
        this.stampFocusMark();
    }
    OnDestroy(): void {
        if (!IsServer()) return;
        const eIdx = this.trackedEntIdx >= 0 ? this.trackedEntIdx : Soa.uEntIdx(this.GetParent());
        if (eIdx >= 0) {
            Soa.UnitStateSoA.focusMarkedUntil[eIdx] = 0;
        }
        this.trackedEntIdx = -1;
    }
    IsHidden(): boolean {
        return false;
    }
    IsDebuff(): boolean {
        return true;
    }
    IsPurgable(): boolean {
        return true;
    }
    GetTexture(): string {
        return "bounty_hunter_track";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (R.focusMarkFuncs ??= [ModifierFunction.INCOMING_DAMAGE_PERCENTAGE]);
    }
    GetModifierIncomingDamage_Percentage(): number {
        return Tune.FOCUS_MARK_AMP_PCT_GEN;
    }
}
