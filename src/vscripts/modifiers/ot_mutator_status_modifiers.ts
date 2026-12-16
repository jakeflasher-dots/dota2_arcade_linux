import { queueAmountRefresh, releaseAmount } from "../shared/amount_modifier";
import { MUTATOR_PARAMS_GEN } from "../shared/client_modifier_tuning_generated";
import { packNumbers, unpackNumbers } from "../shared/number_wire";
/**
 * `@both` (Server + Client Modifier VM; `0` server imports, `< 35` chunk locals / `< 50` frame slots)
 * Player-facing status modifiers for ability mutations.
 * Uses `SetHasCustomTransmitterData(true)` + `OnTooltip` / `OnTooltip2` for zero-jitter Client HUD tooltips.
 */

import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import { getRuntimeHost } from "../core/combat_runtime_host";

const MOD_FILE = "modifiers/ot_mutator_status_modifiers.lua";

const M = {
    ttFuncs: undefined as ModifierFunction[] | undefined,
    msSlowFuncs: undefined as ModifierFunction[] | undefined,
    o28FreezeStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    o32CarapaceFuncs: undefined as ModifierFunction[] | undefined,
    o33RootStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    harpoonEchoStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
};

export interface OtMutatorStatusTxData {
    v1?: number;
    v2?: number;
    tex?: string;
}

export interface MutatorStatusServerBridge {
    onO17BloodSealDestroy?: (mod: modifier_ot_mutator_o17_blood_seal, parent: CDOTA_BaseNPC) => void;
    onO32CarapaceAbsorb?: (
        mod: modifier_ot_mutator_o32_carapace,
        parent: CDOTA_BaseNPC,
        remStacks: number,
        attacker: CDOTA_BaseNPC | undefined,
    ) => void;
}

const STATUS_BRIDGE_KEY = "__otMutatorStatusServerBridge";

export function setMutatorStatusServerBridge(bridge: MutatorStatusServerBridge): void {
    const g = globalThis as unknown as Record<string, MutatorStatusServerBridge | undefined>;
    let cur = g[STATUS_BRIDGE_KEY];
    if (cur === undefined) {
        cur = {};
        g[STATUS_BRIDGE_KEY] = cur;
    }
    if (bridge.onO17BloodSealDestroy !== undefined) cur.onO17BloodSealDestroy = bridge.onO17BloodSealDestroy;
    if (bridge.onO32CarapaceAbsorb !== undefined) cur.onO32CarapaceAbsorb = bridge.onO32CarapaceAbsorb;
}

function getMutatorStatusServerBridge(): MutatorStatusServerBridge | undefined {
    return (globalThis as unknown as Record<string, MutatorStatusServerBridge | undefined>)[STATUS_BRIDGE_KEY];
}

export class OtMutatorStatusBase extends BaseModifier {
    protected v1 = 0;
    protected v2 = 0;
    protected tex = "";
    protected txSyncedOnce = false;
    private txScratch: { v1: number; v2: number; tex: string } = { v1: 0, v2: 0, tex: "" };

    IsHidden(): boolean {
        return false;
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
    protected defaultTexture(): string {
        return "pugna_oblivion_savant";
    }
    GetTexture(): string {
        return this.tex !== "" ? this.tex : this.defaultTexture();
    }
    OnCreated(): void {
        if (!IsServer()) return;
        this.SetHasCustomTransmitterData(true);
    }
    OnDestroy(): void { releaseAmount(this); }
    public syncStatus(stacks: number, v1: number, v2: number, tex: string): void {
        if (!IsServer()) return;
        const nextStacks = Math.max(0, Math.floor(stacks));
        if (this.GetStackCount() !== nextStacks) {
            this.SetStackCount(nextStacks);
        }
        const nv1 = typeof v1 === "number" && v1 === v1 ? v1 : 0;
        const nv2 = typeof v2 === "number" && v2 === v2 ? v2 : 0;
        const ntex = tex ?? "";
        if (!this.txSyncedOnce || this.v1 !== nv1 || this.v2 !== nv2 || this.tex !== ntex) {
            this.txSyncedOnce = true;
            this.v1 = nv1;
            this.v2 = nv2;
            this.tex = ntex;
            queueAmountRefresh(this);
        }
    }
    AddCustomTransmitterData(): { v1: number; v2: number; tex: string } {
        this.txScratch.v1 = this.v1;
        this.txScratch.v2 = this.v2;
        this.txScratch.tex = this.tex;
        return packNumbers(this.txScratch);
    }
    HandleCustomTransmitterData(data: OtMutatorStatusTxData): void {
        data = unpackNumbers(data);
        this.v1 = data.v1 ?? 0;
        this.v2 = data.v2 ?? 0;
        this.tex = typeof data.tex === "string" ? data.tex : "";
    }
    DeclareFunctions(): ModifierFunction[] {
        return (M.ttFuncs ??= [ModifierFunction.TOOLTIP, ModifierFunction.TOOLTIP2]);
    }
    OnTooltip(): number {
        return this.v1;
    }
    OnTooltip2(): number {
        return this.v2;
    }
}

/** Independent counters for owners with the same mutator on different skills. */
class OtBoundMutatorStatus extends OtMutatorStatusBase {
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.MULTIPLE | ModifierAttribute.IGNORE_INVULNERABLE;
    }
}

export class OtMutatorDebuffBase extends OtMutatorStatusBase {
    override IsDebuff(): boolean {
        return true;
    }
    override IsPurgable(): boolean {
        return true;
    }
}


@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o02_savant extends OtBoundMutatorStatus {
    private retiring = false;

    OnStackCountChanged(previous: number): void {
        if (IsServer() && !this.retiring && ((previous ^ this.GetStackCount()) & 1) !== 0) this.publishBank();
    }

    override OnDestroy(): void {
        super.OnDestroy();
        if (!IsServer()) return;
        this.retiring = true;
        this.publishBank();
    }

    /** Rebuild only this small set on an actual bank transition. Dota can
     * still return a dying modifier during OnDestroy. Key by the individual
     * spell so two simultaneous banks survive replacement of either one. */
    private publishBank(): void {
        const owner = this.GetParent();
        if (!owner || owner.IsNull() || owner !== getRuntimeHost()?.getCommander()) return;
        const ready: Record<string, number> = {};
        if (owner.IsAlive()) {
            for (const raw of owner.FindAllModifiersByName(this.GetName())) {
                const mod = raw as modifier_ot_mutator_o02_savant;
                if (mod.IsNull() || mod.retiring || (mod.GetStackCount() & 1) === 0) continue;
                const ability = mod.GetAbility();
                if (ability && !ability.IsNull()) ready[ability.GetAbilityName()] = ability.entindex();
            }
        }
        CustomNetTables.SetTableValue("ot_omg", "savant", { owner: owner.entindex(), ready });
    }

    protected override defaultTexture(): string {
        return "pugna_oblivion_savant";
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o23_metronome extends OtBoundMutatorStatus {
    protected override defaultTexture(): string {
        return "oracle_fates_edict";
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o24_spellcrit extends OtBoundMutatorStatus {
    protected override defaultTexture(): string {
        return "skywrath_mage_ancient_seal";
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o17_blood_seal extends OtMutatorDebuffBase {
    public o17Debt = 0;
    public o17ForceDetonate = false;
    public o17Detonated = false;
    public o17Gen = 0;
    public o17DriverCtx: unknown = undefined;

    protected override defaultTexture(): string {
        return "bloodseeker_bloodrage";
    }
    override OnDestroy(): void {
        super.OnDestroy();
        if (!IsServer() || this.o17Detonated) return;
        this.o17Detonated = true;
        const parent = this.GetParent();
        if (parent === undefined || parent.IsNull()) return;
        if (!this.o17ForceDetonate && parent.IsAlive() && this.GetRemainingTime() > 0.05) {
            return;
        }
        getMutatorStatusServerBridge()?.onO17BloodSealDestroy?.(this, parent);
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o20_tachyonic extends OtMutatorDebuffBase {
    protected override defaultTexture(): string { return "faceless_void_time_dilation"; }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o26_soulbind extends OtMutatorDebuffBase {
    protected override defaultTexture(): string {
        return "grimstroke_soul_chain";
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o28_rime extends OtMutatorDebuffBase {
    protected override defaultTexture(): string {
        return "ancient_apparition_cold_feet";
    }
    override DeclareFunctions(): ModifierFunction[] {
        return (M.msSlowFuncs ??= [
            ModifierFunction.TOOLTIP,
            ModifierFunction.TOOLTIP2,
            ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
        ]);
    }
    GetModifierMoveSpeedBonus_Percentage(): number {
        return -this.v1;
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o28_freeze extends OtMutatorDebuffBase {
    override IsStunDebuff(): boolean {
        return true;
    }
    override IsPurgable(): boolean {
        return false;
    }
    override IsPurgeException(): boolean {
        return true;
    }
    protected override defaultTexture(): string {
        return "ancient_apparition_ice_blast";
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (M.o28FreezeStates ??= {
            [ModifierState.STUNNED]: true,
            [ModifierState.FROZEN]: true,
        });
    }
}


@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o30_guillotine extends OtMutatorDebuffBase {

    override IsPurgable(): boolean {
        return false;
    }
    override IsPurgeException(): boolean {
        return false;
    }
    protected override defaultTexture(): string {
        return "axe_culling_blade";
    }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o32_carapace extends OtMutatorStatusBase {
    public o32Gen = 0;
    public o32NegatedRec = -1;
    public o32DriverCtx: unknown = undefined;

    override IsPurgable(): boolean {
        return false;
    }
    override IsPurgeException(): boolean {
        return false;
    }
    protected override defaultTexture(): string {
        return "templar_assassin_refraction";
    }
    GetEffectName(): string {
        return "particles/items_fx/immunity_sphere_buff.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    override DeclareFunctions(): ModifierFunction[] {
        return (M.o32CarapaceFuncs ??= [
            ModifierFunction.TOOLTIP,
            ModifierFunction.TOOLTIP2,
            ModifierFunction.INCOMING_DAMAGE_PERCENTAGE,
        ]);
    }
    GetModifierIncomingDamage_Percentage(event: ModifierAttackEvent): number {
        if (!IsServer() || event === undefined) {
            return 0;
        }
        const rec = event.record;
        if (rec !== undefined && rec > 0 && rec === this.o32NegatedRec) {
            return -1000;
        }
        const stacks = this.GetStackCount();
        if (stacks <= 0) {
            return 0;
        }
        const parent = this.GetParent();
        const att = event.attacker;
        if (
            parent === undefined ||
            parent.IsNull() ||
            !parent.IsAlive() ||
            att === undefined ||
            att.IsNull() ||
            att === parent ||
            att.GetTeamNumber() === parent.GetTeamNumber()
        ) {
            return 0;
        }
        const flags = (event as ModifierAttackEvent & { damage_flags?: number }).damage_flags ?? 0;
        if ((flags & DamageFlag.HPLOSS) !== 0) {
            return 0;
        }
        const dmgA = event.damage ?? 0;
        const dmgB = event.original_damage ?? 0;
        const effDmg = dmgA > dmgB ? dmgA : dmgB;
        const maxHp = Math.max(1, parent.GetMaxHealth());
        const minPct: number = this.txSyncedOnce ? this.v1 : MUTATOR_PARAMS_GEN.M32.minTriggerMaxHpPct;
        const minDmgFrac = Math.max(0, minPct) * 0.01;
        if (effDmg < maxHp * minDmgFrac) {
            return 0;
        }
        const rem = stacks - 1;
        this.SetStackCount(rem);
        if (rec !== undefined && rec > 0) {
            this.o32NegatedRec = rec;
        }
        if (rem <= 0) {
            this.SetDuration(0.03, false);
        }
        getMutatorStatusServerBridge()?.onO32CarapaceAbsorb?.(this, parent, rem, att);
        return -1000;
    }
}

/** Timed cast choices. The counters live on the owning slot driver. */
@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o07_link extends OtBoundMutatorStatus {
    protected override defaultTexture(): string { return "wisp_tether"; }
}

@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o31_charge extends OtBoundMutatorStatus {
    protected override defaultTexture(): string { return "oracle_fortunes_end"; }
}

/** M33 binds a unit once when it crosses a live segment. */
@registerModifier(MOD_FILE)
export class modifier_ot_mutator_o33_snare_root extends OtMutatorDebuffBase {
    protected override defaultTexture(): string {
        return "meepo_earthbind";
    }
    GetEffectName(): string {
        return "particles/items3_fx/gleipnir_root.vpcf";
    }
    GetEffectAttachType(): ParticleAttachment {
        return ParticleAttachment.ABSORIGIN_FOLLOW;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (M.o33RootStates ??= {
            [ModifierState.ROOTED]: true,
        });
    }
}

/** Crisp zero-smoke visual isolation modifier for `item_harpoon` chained attack echo phantoms (`@both`). */
@registerModifier(MOD_FILE)
export class modifier_ot_harpoon_echo_phantom extends BaseModifier {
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
    GetAttributes(): ModifierAttribute {
        return ModifierAttribute.PERMANENT + ModifierAttribute.IGNORE_INVULNERABLE;
    }
    GetStatusEffectName(): string {
        return "particles/status_fx/status_effect_ancestral_spirit.vpcf";
    }
    StatusEffectPriority(): ModifierPriority {
        return ModifierPriority.SUPER_ULTRA;
    }
    CheckState(): Partial<Record<ModifierState, boolean>> {
        return (M.harpoonEchoStates ??= {
            [ModifierState.INVULNERABLE]: true,
            [ModifierState.UNTARGETABLE]: true,
            [ModifierState.UNSELECTABLE]: true,
            [ModifierState.NO_HEALTH_BAR]: true,
            [ModifierState.NO_UNIT_COLLISION]: true,
            [ModifierState.NOT_ON_MINIMAP]: true,
            [ModifierState.OUT_OF_GAME]: true,
            [ModifierState.DISARMED]: true,
            [ModifierState.COMMAND_RESTRICTED]: true,
            [ModifierState.FLYING_FOR_PATHING_PURPOSES_ONLY]: true,
        });
    }
}
