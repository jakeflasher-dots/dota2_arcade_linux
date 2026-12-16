/**
 * Standalone Passive 3-Slot Boss Relic Controller (`core/boss_relic_controller.ts`).
 * Manages owned Boss Relic IDs, 3 active passive slots (`0..2`, no 3D sanctuary pillars or 10-set switcher),
 * legacy-keystone combat flags, Rubick rune cast history, pulse ticks, and `ot_relics.commander` NetTable sync.
 */

import { BALANCE, BODY_FORGE_KEYSTONE_MAP } from "../data/balance_generated";
import { pulseLegacyRelic } from "../items/ot_boss_relic_modifiers";
import { bindBossRelics, releaseBossRelics } from "../items/ot_boss_relics";
import { reloadable } from "../lib/tstl-utils";
import { BOSS_RELICS, BOSS_RELIC_ACTIVE_LIMIT, BOSS_RELIC_BY_ITEM, BOSS_RELIC_BY_RELIC_UID, type BossRelic } from "../shared/boss_relics";
import { lookupItemPotencyKeySpec } from "../shared/item_potency_specials_shared";
import * as Relic from "../shared/legacy_relics";
import * as ForgeCat from "./body_forge_catalog";
import { getRuntimeHost, isCombatActive } from "./combat_runtime_host";
import { publishTable } from "./numeric_text";
import * as PerfTrace from "./perf_trace";
import { UnitFlag, UnitStateSoA, hasEntFlag, uEntIdx } from "./unit_state_soa";

export interface BossRelicsNetPayload {
    rev: number;
    owned: string[];
    slots: [string, string, string];
}

const RUNE_HISTORY_CAP = math.max(
    BODY_FORGE_KEYSTONE_MAP.rubick_legacy.params.maxRunes!,
    lookupItemPotencyKeySpec("item_ot_boss_rubick_legacy", "maxRunes", true)?.cap ?? 0,
);

const RELIC_HUD_PARAM_KEYS = [
    "spellAmpPerRunePct",
    "cdrPerRunePct",
    "maxRunes",
    "baseDrPct",
    "cycleDrPct",
    "evasionBonusPct",
    "maxHpPct",
    "bothAllDmgPct",
] as const;

function clampNum(v: number, lo: number, hi: number): number {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

function combineEvasionPct(aPct: number, bPct: number): number {
    const rules = BALANCE.bodyForge;
    const a = clampNum(aPct, 0, rules.singleEvasionCapPct);
    const b = clampNum(bPct, 0, rules.singleEvasionCapPct);
    return math.min(rules.combinedEvasionCapPct, a + ((100 - a) * b) / 100);
}

function makeZeroKeystones(): Record<OtBodyForgeKeystoneId, 0 | 1> {
    const out = {} as Record<OtBodyForgeKeystoneId, 0 | 1>;
    for (let i = 0; i < ForgeCat.KEYSTONE_SPECS.length; i++) {
        out[ForgeCat.KEYSTONE_SPECS[i].id] = 0;
    }
    return out;
}

function resolveBossRelicByAnyId(idOrName: string): BossRelic | undefined {
    if (idOrName === "") return undefined;
    const byUid = BOSS_RELIC_BY_RELIC_UID[idOrName];
    if (byUid !== undefined) return byUid;
    const byItem = BOSS_RELIC_BY_ITEM[idOrName];
    if (byItem !== undefined) return byItem;
    const byPrefixed = BOSS_RELIC_BY_ITEM["item_ot_boss_" + idOrName];
    if (byPrefixed !== undefined) return byPrefixed;
    for (let i = 0; i < BOSS_RELICS.length; i++) {
        if (BOSS_RELICS[i].id === idOrName) return BOSS_RELICS[i];
    }
    return undefined;
}

@reloadable
export class BossRelicController {
    private rev = 0;
    private owned: string[] = [];
    private slots: [string, string, string] = ["", "", ""];
    private keystones: Record<OtBodyForgeKeystoneId, 0 | 1> = makeZeroKeystones();
    private equippedRelicsCsv = "";
    private cachedKsFlagsMask = 0;
    private combatCastSet: Record<string, boolean | undefined> = {};
    private pendingRuneCasts: Record<string, boolean | undefined> = {};
    private rubickRuneCount = 0;
    private relicCombatStart = 0;
    private nextFuryPulseAt = 0;
    private nextAegisPulseAt = 0;
    private hudRelics?: Record<string, number>;

    public ResetForNewRun(): void {
        this.owned = [];
        this.slots = ["", "", ""];
        for (let i = 0; i < ForgeCat.KEYSTONE_SPECS.length; i++) {
            this.keystones[ForgeCat.KEYSTONE_SPECS[i].id] = 0;
        }
        this.equippedRelicsCsv = "";
        this.cachedKsFlagsMask = 0;
        this.combatCastSet = {};
        this.pendingRuneCasts = {};
        this.rubickRuneCount = 0;
        this.relicCombatStart = 0;
        this.nextFuryPulseAt = 0;
        this.nextAegisPulseAt = 0;
        this.hudRelics = undefined;
        this.rev += 1;
    }

    public InvalidateHudCache(): void {
        this.hudRelics = undefined;
    }

    public GetOwnedRelicUids(): readonly string[] {
        return this.owned;
    }

    public GetActiveSlotUids(): readonly [string, string, string] {
        return this.slots;
    }

    public GetEquippedRelics(): BossRelic[] {
        const out: BossRelic[] = [];
        for (let i = 0; i < BOSS_RELIC_ACTIVE_LIMIT; i++) {
            const uid = this.slots[i];
            if (uid === "") continue;
            const relic = BOSS_RELIC_BY_RELIC_UID[uid];
            if (relic !== undefined) out.push(relic);
        }
        return out;
    }

    public GetEquippedRelicNames(): string[] {
        return this.GetEquippedRelics().map((r) => r.itemName);
    }

    public GetEquippedRelicsCsv(): string {
        return this.equippedRelicsCsv;
    }

    public HasKeystone(id: OtBodyForgeKeystoneId): boolean {
        return this.keystones[id] === 1;
    }

    public GetKeystoneFlagsMask(): number {
        return this.cachedKsFlagsMask;
    }

    public GetRubickRuneCount(): number {
        return this.rubickRuneCount;
    }

    public GetRuneHistoryCap(): number {
        return RUNE_HISTORY_CAP;
    }

    public GrantBossRelic(relicIdOrName: string, autoEquip = true): boolean {
        const relic = resolveBossRelicByAnyId(relicIdOrName);
        if (relic === undefined) return false;
        const uid = relic.relicUid;
        if (this.owned.indexOf(uid) < 0) {
            this.owned.push(uid);
        }
        if (autoEquip && this.slots.indexOf(uid) < 0) {
            for (let i = 0; i < BOSS_RELIC_ACTIVE_LIMIT; i++) {
                if (this.slots[i] === "") {
                    this.slots[i] = uid;
                    break;
                }
            }
        }
        this.hudRelics = undefined;
        this.rev += 1;
        return true;
    }

    public AwardBossRelics(relics: readonly BossRelic[]): string {
        const names: string[] = [];
        for (let i = 0; i < relics.length; i++) {
            const r = relics[i];
            if (this.GrantBossRelic(r.relicUid, true)) {
                names.push(r.nameZh);
            }
        }
        return names.join("、");
    }

    public EquipBossRelic(relicUid: string, slotIdx: number, cmd?: CDOTA_BaseNPC_Hero, allowAutoGrant = false): boolean {
        if (slotIdx < 0 || slotIdx >= BOSS_RELIC_ACTIVE_LIMIT || slotIdx !== math.floor(slotIdx)) {
            return false;
        }
        if (isCombatActive()) {
            getRuntimeHost()?.sendToast("Relics are locked during combat.", true);
            return false;
        }
        if (relicUid === "") {
            if (this.slots[slotIdx] === "") return true;
            this.slots[slotIdx] = "";
            this.hudRelics = undefined;
            this.rev += 1;
            const target = cmd ?? getRuntimeHost()?.getCommander();
            return this.SyncEquippedRelics(target);
        }
        const relic = resolveBossRelicByAnyId(relicUid);
        if (relic === undefined) return false;
        const canonUid = relic.relicUid;
        if (this.owned.indexOf(canonUid) < 0) {
            if (!allowAutoGrant) return false;
            this.owned.push(canonUid);
        }
        const prevSlot = this.slots.indexOf(canonUid);
        if (prevSlot === slotIdx) {
            return true;
        }
        const displaced = this.slots[slotIdx];
        if (prevSlot >= 0) {
            this.slots[prevSlot] = displaced;
        }
        this.slots[slotIdx] = canonUid;
        this.hudRelics = undefined;
        this.rev += 1;
        const target = cmd ?? getRuntimeHost()?.getCommander();
        return this.SyncEquippedRelics(target);
    }

    public ReleaseCommanderRelics(cmd?: CDOTA_BaseNPC_Hero): void {
        const target = cmd ?? getRuntimeHost()?.getCommander();
        if (target !== undefined && !target.IsNull()) {
            releaseBossRelics(target);
        }
    }

    public SyncEquippedRelics(cmd?: CDOTA_BaseNPC_Hero): boolean {
        const target = cmd ?? getRuntimeHost()?.getCommander();
        const equipped = target !== undefined && !target.IsNull() ? this.GetEquippedRelics() : [];
        if (target !== undefined && !target.IsNull() && !bindBossRelics(target, equipped)) {
            getRuntimeHost()?.sendToast("Relic failed to activate. Equip it again.", true);
            return false;
        }
        this.hudRelics = undefined;
        const ids = equipped
            .filter((r) => r.legacy)
            .map((r) => r.id as OtBodyForgeKeystoneId)
            .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const csv = ids.join(",");
        if (csv === this.equippedRelicsCsv) return true;
        this.equippedRelicsCsv = csv;
        this.cachedKsFlagsMask = 0;
        for (let i = 0; i < ForgeCat.KEYSTONE_SPECS.length; i++) {
            const spec = ForgeCat.KEYSTONE_SPECS[i];
            const active = ids.indexOf(spec.id) >= 0;
            this.keystones[spec.id] = active ? 1 : 0;
            if (active) this.cachedKsFlagsMask |= Relic.FLAGS[spec.id];
        }
        return true;
    }

    public PopulateUpgradesNetTableFields(target: OtOmgUpgradesNetTable): void {
        target.ks_flags_mask = this.cachedKsFlagsMask;
        target.rubick_runes = this.rubickRuneCount;
    }

    public OnCommanderAbilityCast(abName: string, casterUnit?: CDOTA_BaseNPC): boolean {
        const cmd = getRuntimeHost()?.getCommander();
        if (
            !casterUnit ||
            casterUnit !== cmd ||
            casterUnit.IsNull() ||
            abName === "" ||
            abName.indexOf("item_") === 0
        ) {
            return false;
        }
        if (!isCombatActive() || this.combatCastSet[abName]) return false;
        if (this.pendingRuneCasts[abName]) return false;
        if (this.rubickRuneCount >= RUNE_HISTORY_CAP) return false;
        const ab = casterUnit.FindAbilityByName(abName);
        if (!Relic.isRuneCast(abName, ab)) return false;
        this.pendingRuneCasts[abName] = true;
        return true;
    }

    public SettleRuneCasts(survived: boolean): boolean {
        const pending = this.pendingRuneCasts;
        this.pendingRuneCasts = {};
        if (!survived) return false;
        const before = this.rubickRuneCount;
        for (const name in pending) {
            if (this.rubickRuneCount >= RUNE_HISTORY_CAP) break;
            if (pending[name] && !this.combatCastSet[name]) {
                this.combatCastSet[name] = true;
                this.rubickRuneCount++;
            }
        }
        if (this.rubickRuneCount !== before) {
            this.hudRelics = undefined;
            return true;
        }
        return false;
    }

    public OnCombatRoundResetTimers(now: number): void {
        this.pendingRuneCasts = {};
        this.relicCombatStart = now;
        this.nextFuryPulseAt = 0;
        this.nextAegisPulseAt = 0;
    }

    public TickActiveCombatPulses(cmd: CDOTA_BaseNPC_Hero | undefined, now: number): void {
        if (cmd === undefined || cmd.IsNull() || !cmd.IsAlive()) return;
        if (hasEntFlag(cmd, UnitFlag.DEFEATED | UnitFlag.BANISHED)) return;
        if (this.HasKeystone("fury_body")) {
            this.nextFuryPulseAt = this.tickPulse(cmd, "fury_body", now, this.nextFuryPulseAt);
        }
        if (this.HasKeystone("aegis_body")) {
            this.nextAegisPulseAt = this.tickPulse(cmd, "aegis_body", now, this.nextAegisPulseAt);
        }
    }

    private tickPulse(cmd: CDOTA_BaseNPC, id: "fury_body" | "aegis_body", now: number, when: number): number {
        if (when > now) return when;
        const item = Relic.worn(cmd, id);
        if (!item) return when;
        if (when <= 0) {
            when = this.relicCombatStart + Relic.value(item, "firstPulseDelaySec");
            if (when > now) return when;
        }
        pulseLegacyRelic(cmd, item, id);
        return now + math.max(BALANCE.bodyForge.minPulseIntervalSec, Relic.value(item, "pulseIntervalSec"));
    }

    public ResolveCommanderRelicStatBonuses(
        cmd: CDOTA_BaseNPC_Hero,
        forgeEvasionPct: number,
    ): { relicDr: number; relicSp: number; relicEva: number } {
        const triad = this.HasKeystone("triad_immunity") ? Relic.equipped(cmd, "triad_immunity") : undefined;
        const runes = this.HasKeystone("rubick_legacy") ? Relic.equipped(cmd, "rubick_legacy") : undefined;
        const feather = this.HasKeystone("featherward") ? Relic.equipped(cmd, "featherward") : undefined;
        const totalEva = combineEvasionPct(forgeEvasionPct, Relic.value(feather, "evasionBonusPct"));
        return {
            relicDr: clampNum(Relic.triadReduction(triad), 0, BALANCE.bodyForge.combinedDrCapPct),
            relicSp:
                Relic.value(runes, "spellAmpPerRunePct") *
                math.min(this.rubickRuneCount, Relic.value(runes, "maxRunes")),
            relicEva: math.max(0, totalEva - forgeEvasionPct),
        };
    }

    public BuildKeystonesMap(): Record<string, 0 | 1> {
        const out: Record<string, 0 | 1> = {};
        for (let i = 0; i < ForgeCat.KEYSTONE_SPECS.length; i++) {
            const id = ForgeCat.KEYSTONE_SPECS[i].id;
            out[id] = this.keystones[id];
        }
        return out;
    }

    public BuildRelicHudValues(cmd?: CDOTA_BaseNPC_Hero): Record<string, number> {
        if (this.hudRelics !== undefined) return this.hudRelics;
        const values: Record<string, number> = {};
        const target = cmd ?? getRuntimeHost()?.getCommander();
        if (target === undefined || target.IsNull()) return values;
        for (let i = 0; i < ForgeCat.KEYSTONE_SPECS.length; i++) {
            const spec = ForgeCat.KEYSTONE_SPECS[i];
            if (!this.HasKeystone(spec.id)) continue;
            const item = Relic.equipped(target, spec.id);
            if (!item) continue;
            for (let k = 0; k < RELIC_HUD_PARAM_KEYS.length; k++) {
                const key = RELIC_HUD_PARAM_KEYS[k];
                if (spec.params[key] !== undefined) values[key] = Relic.value(item, key);
            }
        }
        this.hudRelics = values;
        return values;
    }

    public HasArmorBreakCounter(): boolean {
        return this.keystones.armor_verdict === 1;
    }

    public HasPurePenCounter(): boolean {
        return this.keystones.armor_verdict === 1;
    }

    public HasBarrierOrDrCounter(): boolean {
        return (
            this.keystones.aegis_body === 1 ||
            this.keystones.triad_immunity === 1 ||
            this.keystones.mana_ward === 1 ||
            this.keystones.featherward === 1
        );
    }

    public HasCritOrBarrageCounter(): boolean {
        return this.keystones.armor_verdict === 1;
    }

    public HasSpellAmpCounter(cmd?: CDOTA_BaseNPC_Hero): boolean {
        if (
            this.keystones.rubick_legacy === 1 ||
            this.keystones.arcane_strike === 1 ||
            this.keystones.interlaced === 1
        ) {
            return true;
        }
        const idx = uEntIdx(cmd);
        return idx >= 0 && (UnitStateSoA.attrSpellAmpFrac[idx] ?? 0) >= BALANCE.bodyForge.spellCounterPct / 100;
    }

    public BuildRelicsNetTable(): OtRelicsPayload {
        return {
            rev: this.rev,
            owned: [...this.owned],
            slots: [this.slots[0], this.slots[1], this.slots[2]],
        };
    }

    public SyncNetTable(): void {
        this.rev += 1;
        if (PerfTrace.perfTraceEnabled) PerfTrace.recordNetTableWrite();
        publishTable("ot_relics", "commander", this.BuildRelicsNetTable());
    }
}
