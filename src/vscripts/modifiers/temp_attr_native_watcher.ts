/**
 * Single shared `@both`-safe 0 Hz observer for the 9 native C++ temporary-attribute modifiers
 * across 7 abilities (`src/vscripts/modifiers/temp_attr_native_watcher.ts`).
 *
 * Hosted on `UnitEventHub`'s dummy funnel carrier. Because `server.dll` does NOT expose
 * `MODIFIER_EVENT_ON_MODIFIER_REMOVED` to Lua, cleanup is 100% event-driven via Lua-available
 * `ON_MODIFIER_ADDED` / `ON_MODIFIER_REFRESHED` / `ON_PURGE` (`OnPurged`) / `ON_DEATH` plus a
 * single earliest-deadline `StartIntervalThink(minExp - now)` timer parked at `-1` when idle.
 */

import { uEntIdx } from "../core/unit_state_soa";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";

const MOD_FILE = "modifiers/temp_attr_native_watcher.lua";

type TempAttrLedgerMod = typeof import("../core/temp_attr_ledger");

function srvRequire<T>(modName: string): T {
    return require(modName) as T;
}

let cachedLedger: TempAttrLedgerMod | undefined;
function getServerLedger(): TempAttrLedgerMod | undefined {
    if (!IsServer()) return undefined;
    if (cachedLedger === undefined) {
        cachedLedger = srvRequire<TempAttrLedgerMod>("core.temp_attr_ledger");
    }
    return cachedLedger;
}

const enum WatchedNativeKind {
    SLARK_ES_BUFF = 1,
    SLARK_ES_DEBUFF = 2,
    SILENCER_GW_BUFF = 3,
    SILENCER_GW_DEBUFF = 4,
    MAGNUS_RP_STATS = 5,
    TREANT_SUPER_BLOOM = 6,
    UNDYING_FLESH_GOLEM = 7,
    CENTAUR_DOUBLE_EDGE = 8,
    OMNIKNIGHT_REPEL = 9,
}

const WATCHED_MOD_KINDS: Readonly<Record<string, WatchedNativeKind | undefined>> = {
    modifier_slark_essence_shift_buff: WatchedNativeKind.SLARK_ES_BUFF,
    modifier_slark_essence_shift_debuff: WatchedNativeKind.SLARK_ES_DEBUFF,
    modifier_silencer_glaives_of_wisdom_buff: WatchedNativeKind.SILENCER_GW_BUFF,
    modifier_silencer_glaives_of_wisdom_debuff: WatchedNativeKind.SILENCER_GW_DEBUFF,
    modifier_magnataur_reverse_polarity_stats: WatchedNativeKind.MAGNUS_RP_STATS,
    modifier_treant_super_bloom: WatchedNativeKind.TREANT_SUPER_BLOOM,
    modifier_undying_flesh_golem: WatchedNativeKind.UNDYING_FLESH_GOLEM,
    modifier_centaur_doubleedge_buff: WatchedNativeKind.CENTAUR_DOUBLE_EDGE,
    modifier_omniknight_repel: WatchedNativeKind.OMNIKNIGHT_REPEL,
};

let watcherFuncs: ModifierFunction[] | undefined;
function getWatcherFuncs(): ModifierFunction[] {
    return (watcherFuncs ??= [
        ModifierFunction.ON_MODIFIER_ADDED,
        ModifierFunction.ON_MODIFIER_REFRESHED,
        ModifierFunction.ON_PURGE,
        ModifierFunction.ON_DEATH,
    ]);
}

function readSpecialOr(buff: CDOTA_Buff, key: string, fallback: number): number {
    const ab = buff.GetAbility();
    if (ab !== undefined && !ab.IsNull()) {
        const v = ab.GetSpecialValueFor(key);
        if (typeof v === "number" && v === v) {
            return v;
        }
    }
    return fallback;
}

function readPositiveSpecialOr(buff: CDOTA_Buff, key: string, fallback: number): number {
    const ab = buff.GetAbility();
    if (ab !== undefined && !ab.IsNull()) {
        const v = ab.GetSpecialValueFor(key);
        if (typeof v === "number" && v > 0) {
            return v;
        }
    }
    return fallback;
}

function readSlarkAgiGain(unit: CDOTA_BaseNPC, buff: CDOTA_Buff): number {
    const ab = buff.GetAbility();
    if (ab !== undefined && !ab.IsNull() && ab.GetAbilityName() === "slark_essence_shift") {
        const v = ab.GetSpecialValueFor("agi_gain");
        if (typeof v === "number" && v > 0) return v;
    }
    const esAb = unit.FindAbilityByName("slark_essence_shift");
    if (esAb !== undefined && !esAb.IsNull()) {
        const v = esAb.GetSpecialValueFor("agi_gain");
        if (typeof v === "number" && v > 0) return v;
    }
    return readPositiveSpecialOr(buff, "agi_gain", 3);
}

function readSlarkStatLoss(buff: CDOTA_Buff): number {
    const ab = buff.GetAbility();
    if (ab !== undefined && !ab.IsNull() && ab.GetAbilityName() === "slark_essence_shift") {
        const v = ab.GetSpecialValueFor("stat_loss");
        if (typeof v === "number" && v > 0) return v;
    }
    const caster = buff.GetCaster();
    if (caster !== undefined && !caster.IsNull()) {
        const esAb = caster.FindAbilityByName("slark_essence_shift");
        if (esAb !== undefined && !esAb.IsNull()) {
            const v = esAb.GetSpecialValueFor("stat_loss");
            if (typeof v === "number" && v > 0) return v;
        }
    }
    return readPositiveSpecialOr(buff, "stat_loss", 1);
}

function computeExpiresAt(buff: CDOTA_Buff, now: number): number {
    const rem = buff.GetRemainingTime();
    if (typeof rem === "number" && rem > 0) {
        const die = buff.GetDieTime();
        return typeof die === "number" && die > now ? die : now + rem;
    }
    const die = buff.GetDieTime();
    if (typeof die === "number" && die > now) {
        return die;
    }
    return 0;
}

interface WatchedHandleEntry {
    unit: CDOTA_BaseNPC;
    unitIdx: number;
    buff: CDOTA_Buff;
    key: string;
    kind: WatchedNativeKind;
    expiresAt: number;
    needsSettle: boolean;
}

@registerModifier(MOD_FILE, "modifier_ot_temp_attr_watcher")
export class modifier_ot_temp_attr_watcher extends BaseModifier {
    private activeHandles: Record<string, WatchedHandleEntry | undefined> = {};
    private dirtyGwBuff: Record<number, CDOTA_BaseNPC | undefined> = {};
    private dirtyGwDebuff: Record<number, CDOTA_BaseNPC | undefined> = {};
    private dirtyDe: Record<number, CDOTA_BaseNPC | undefined> = {};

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

    DeclareFunctions(): ModifierFunction[] {
        return IsServer() ? getWatcherFuncs() : [];
    }

    OnDestroy(): void {
        if (!IsServer()) return;
        this.StartIntervalThink(-1);
        this.activeHandles = {};
        this.dirtyGwBuff = {};
        this.dirtyGwDebuff = {};
        this.dirtyDe = {};
    }

    private syncSilencerCounter(ledger: TempAttrLedgerMod, unit: CDOTA_BaseNPC, isBuff: boolean): void {
        const key = isBuff ? "nat_glaives_int" : "nat_glaives_drain";
        if (unit.IsNull() || !unit.IsAlive()) {
            ledger.clearTempAttrSource(unit, key);
            return;
        }
        const counter = unit.FindModifierByName(
            isBuff
                ? "modifier_silencer_glaives_of_wisdom_buff_counter"
                : "modifier_silencer_glaives_of_wisdom_debuff_counter",
        );
        const stacks = counter !== undefined && !counter.IsNull() ? math.max(0, counter.GetStackCount()) : 0;
        if (stacks > 0) {
            ledger.setTempAttrSource(unit, key, 0, 0, isBuff ? stacks : -stacks);
        } else {
            ledger.clearTempAttrSource(unit, key);
        }
    }

    private syncMagnusRp(ledger: TempAttrLedgerMod, unit: CDOTA_BaseNPC, buff: CDOTA_Buff, key: string): void {
        if (unit.IsNull() || !unit.IsAlive() || buff.IsNull()) {
            ledger.clearTempAttrSource(unit, key);
            return;
        }
        const per = readSpecialOr(buff, "stats_per_stack", 0);
        const stacks = math.max(0, buff.GetStackCount());
        const val = per > 0 && stacks > 0 ? stacks * per : 0;
        if (val > 0) {
            ledger.setTempAttrSource(unit, key, val, val, val);
        } else {
            ledger.clearTempAttrSource(unit, key);
        }
    }

    private syncDoubleEdge(ledger: TempAttrLedgerMod, unit: CDOTA_BaseNPC): void {
        if (unit.IsNull() || !unit.IsAlive()) {
            ledger.clearTempAttrSource(unit, "nat_de_str");
            return;
        }
        const buff = unit.FindModifierByName("modifier_centaur_doubleedge_buff");
        if (buff === undefined || buff.IsNull()) {
            ledger.clearTempAttrSource(unit, "nat_de_str");
            return;
        }
        const ab = buff.GetAbility();
        const pct = ab !== undefined && !ab.IsNull() ? ab.GetSpecialValueFor("shard_str_pct") : 12;
        const maxStacks = readPositiveSpecialOr(buff, "shard_max_stacks", 5);
        const stacks = math.min(maxStacks, math.max(0, buff.GetStackCount()));
        const totalPct = stacks > 0 && pct > 0 ? stacks * pct : 0;
        const val =
            totalPct > 0
                ? math.floor(
                      ledger.getUnfrozenDeploymentAttrBasis(unit, "str", totalPct, "nat_de_str") *
                          totalPct *
                          0.01 +
                          0.5,
                  )
                : 0;
        if (val > 0) {
            ledger.setTempAttrSource(unit, "nat_de_str", val, 0, 0);
        } else {
            ledger.clearTempAttrSource(unit, "nat_de_str");
        }
    }

    private rescheduleNextWake(now: number): void {
        let anySettle = false;
        let minExp = math.huge;
        for (const [, rec] of pairs(this.activeHandles)) {
            if (rec === undefined) continue;
            if (rec.needsSettle) {
                anySettle = true;
                break;
            }
            if (rec.expiresAt > 0 && rec.expiresAt < minExp) {
                minExp = rec.expiresAt;
            }
        }
        if (anySettle) {
            this.StartIntervalThink(0);
        } else if (minExp < math.huge) {
            this.StartIntervalThink(math.max(0.03, minExp - now + 0.02));
        } else {
            this.StartIntervalThink(-1);
        }
    }

    private pruneAndSettle(
        now: number,
        deadUnit: CDOTA_BaseNPC | undefined,
        purgedUnit: CDOTA_BaseNPC | undefined,
        settleDue: boolean,
    ): void {
        if (next(this.activeHandles)[0] === undefined) return;
        const ledger = getServerLedger();
        if (ledger === undefined) return;

        for (const [handleId, rec] of pairs(this.activeHandles)) {
            if (rec === undefined) continue;
            const unit = rec.unit;
            const buff = rec.buff;
            const unitDeadOrNull =
                unit.IsNull() || !unit.IsAlive() || (deadUnit !== undefined && unit === deadUnit);
            let expired = unitDeadOrNull || buff.IsNull();
            if (!expired && rec.expiresAt > 0 && now >= rec.expiresAt - 0.01) {
                const freshRem = buff.GetRemainingTime();
                if (typeof freshRem === "number" && freshRem > 0.02) {
                    rec.expiresAt = now + freshRem;
                } else {
                    expired = true;
                }
            }
            if (expired) {
                this.activeHandles[handleId] = undefined;
                if (!unit.IsNull()) {
                    if (unitDeadOrNull) {
                        ledger.clearTempAttrSource(unit, rec.key);
                    } else if (rec.kind === WatchedNativeKind.SILENCER_GW_BUFF) {
                        this.dirtyGwBuff[rec.unitIdx] = unit;
                    } else if (rec.kind === WatchedNativeKind.SILENCER_GW_DEBUFF) {
                        this.dirtyGwDebuff[rec.unitIdx] = unit;
                    } else if (rec.kind === WatchedNativeKind.CENTAUR_DOUBLE_EDGE) {
                        this.dirtyDe[rec.unitIdx] = unit;
                    } else {
                        ledger.clearTempAttrSource(unit, rec.key);
                    }
                }
                continue;
            }
            if (purgedUnit !== undefined && unit === purgedUnit) {
                rec.needsSettle = true;
            } else if (settleDue && rec.needsSettle) {
                rec.needsSettle = false;
                const freshExp = computeExpiresAt(buff, now);
                if (freshExp > 0) {
                    rec.expiresAt = freshExp;
                }
                if (rec.kind === WatchedNativeKind.SILENCER_GW_BUFF) {
                    this.dirtyGwBuff[rec.unitIdx] = unit;
                } else if (rec.kind === WatchedNativeKind.SILENCER_GW_DEBUFF) {
                    this.dirtyGwDebuff[rec.unitIdx] = unit;
                } else if (rec.kind === WatchedNativeKind.MAGNUS_RP_STATS) {
                    this.syncMagnusRp(ledger, unit, buff, rec.key);
                } else if (rec.kind === WatchedNativeKind.CENTAUR_DOUBLE_EDGE) {
                    this.dirtyDe[rec.unitIdx] = unit;
                }
            }
        }

        for (const [idx, unit] of pairs(this.dirtyGwBuff)) {
            this.dirtyGwBuff[idx] = undefined;
            if (unit !== undefined) this.syncSilencerCounter(ledger, unit, true);
        }
        for (const [idx, unit] of pairs(this.dirtyGwDebuff)) {
            this.dirtyGwDebuff[idx] = undefined;
            if (unit !== undefined) this.syncSilencerCounter(ledger, unit, false);
        }
        for (const [idx, unit] of pairs(this.dirtyDe)) {
            this.dirtyDe[idx] = undefined;
            if (unit !== undefined) this.syncDoubleEdge(ledger, unit);
        }
    }

    OnIntervalThink(): void {
        if (!IsServer()) return;
        const now = GameRules.GetGameTime();
        this.pruneAndSettle(now, undefined, undefined, true);
        this.rescheduleNextWake(now);
    }

    private handleAddedOrRefreshed(event: ModifierAddedEvent): void {
        if (!IsServer() || event === undefined) return;
        const buff = event.added_buff;
        const unit = event.unit;
        if (buff === undefined || buff.IsNull() || unit === undefined || unit.IsNull()) return;
        if (typeof unit.IsRealHero !== "function" || !unit.IsRealHero() || unit.IsIllusion()) return;
        const kind = WATCHED_MOD_KINDS[buff.GetName()];
        if (kind === undefined) return;
        const ledger = getServerLedger();
        if (ledger === undefined) return;
        const unitIdx = uEntIdx(unit);
        if (unitIdx < 0) return;

        const now = GameRules.GetGameTime();
        if (next(this.activeHandles)[0] !== undefined) {
            this.pruneAndSettle(now, undefined, undefined, false);
        }

        const handleId = tostring(buff);
        const expiresAt = computeExpiresAt(buff, now);
        let key: string;
        let needsSettle = expiresAt <= 0;

        if (kind === WatchedNativeKind.SLARK_ES_BUFF) {
            key = "nat_es_" + handleId;
            const agiGain = readSlarkAgiGain(unit, buff);
            ledger.setTempAttrSource(unit, key, 0, agiGain, 0);
        } else if (kind === WatchedNativeKind.SLARK_ES_DEBUFF) {
            key = "nat_esd_" + handleId;
            const statLoss = readSlarkStatLoss(buff);
            ledger.setTempAttrSource(unit, key, -statLoss, -statLoss, -statLoss);
        } else if (kind === WatchedNativeKind.SILENCER_GW_BUFF) {
            key = "nat_glaives_int";
            needsSettle = true;
            this.syncSilencerCounter(ledger, unit, true);
        } else if (kind === WatchedNativeKind.SILENCER_GW_DEBUFF) {
            key = "nat_glaives_drain";
            needsSettle = true;
            this.syncSilencerCounter(ledger, unit, false);
        } else if (kind === WatchedNativeKind.MAGNUS_RP_STATS) {
            key = "nat_rp_" + handleId;
            needsSettle = true;
            this.syncMagnusRp(ledger, unit, buff, key);
        } else if (kind === WatchedNativeKind.TREANT_SUPER_BLOOM) {
            key = "nat_tsb_" + handleId;
            const ab = buff.GetAbility();
            const pct = ab !== undefined && !ab.IsNull() ? ab.GetSpecialValueFor("strength_bonus") : 100;
            const val =
                pct > 0
                    ? math.floor(ledger.getUnfrozenDeploymentAttrBasis(unit, "str", pct, key) * pct * 0.01 + 0.5)
                    : 0;
            if (val > 0) {
                ledger.setTempAttrSource(unit, key, val, 0, 0);
            } else {
                ledger.clearTempAttrSource(unit, key);
            }
        } else if (kind === WatchedNativeKind.UNDYING_FLESH_GOLEM) {
            key = "nat_ufg_" + handleId;
            const pct = readSpecialOr(buff, "str_percentage", 0);
            const val =
                pct > 0
                    ? math.floor(ledger.getUnfrozenDeploymentAttrBasis(unit, "str", pct, key) * pct * 0.01 + 0.5)
                    : 0;
            if (val > 0) {
                ledger.setTempAttrSource(unit, key, val, 0, 0);
            } else {
                ledger.clearTempAttrSource(unit, key);
            }
        } else if (kind === WatchedNativeKind.CENTAUR_DOUBLE_EDGE) {
            key = "nat_de_str";
            needsSettle = true;
        } else {
            key = "nat_repel_" + handleId;
            const str = readSpecialOr(buff, "bonus_str", 0);
            if (str !== 0) {
                ledger.setTempAttrSource(unit, key, str, 0, 0);
            } else {
                ledger.clearTempAttrSource(unit, key);
            }
        }

        const existing = this.activeHandles[handleId];
        if (existing !== undefined) {
            existing.unit = unit;
            existing.unitIdx = unitIdx;
            existing.buff = buff;
            existing.key = key;
            existing.kind = kind;
            existing.expiresAt = expiresAt;
            existing.needsSettle = needsSettle;
        } else {
            this.activeHandles[handleId] = {
                unit,
                unitIdx,
                buff,
                key,
                kind,
                expiresAt,
                needsSettle,
            };
        }
        this.rescheduleNextWake(now);
    }

    OnModifierAdded(event: ModifierAddedEvent): void {
        this.handleAddedOrRefreshed(event);
    }

    OnModifierRefreshed(event: ModifierAddedEvent): void {
        this.handleAddedOrRefreshed(event);
    }

    OnPurged(event: ModifierUnitEvent): void {
        if (!IsServer() || event === undefined || next(this.activeHandles)[0] === undefined) return;
        const unit = event.unit;
        if (unit === undefined || unit.IsNull()) return;
        const now = GameRules.GetGameTime();
        this.pruneAndSettle(now, undefined, unit, false);
        this.rescheduleNextWake(now);
    }

    OnDeath(event: ModifierInstanceEvent): void {
        if (!IsServer() || event === undefined || next(this.activeHandles)[0] === undefined) return;
        const unit = event.unit;
        if (unit === undefined || unit.IsNull()) return;
        const now = GameRules.GetGameTime();
        this.pruneAndSettle(now, unit, undefined, false);
        this.rescheduleNextWake(now);
    }
}
