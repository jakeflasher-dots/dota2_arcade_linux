/**
 * Portable Act Boss Selection & Optional Twin Boss Metadata (`core/boss_rotation.ts`).
 *
 * Twin boss partner activation is gated behind `BALANCE.combat.optionalMechanics.twinBossesEnabled`
 * (`false` by default in the trimmed build). Zero Sovereign 3-leader finale or bookmark coupling.
 */

import { BALANCE } from "../data/balance_generated";
import { BOSS_BY_UID } from "../data/units_catalog_generated";
import { BOSS_RELIC_BY_RELIC_UID, BOSS_RELIC_BY_UID, type BossRelic } from "../shared/boss_relics";
import type { AmonScalingPlan } from "./amon_director";
import { deriveSubSeed, SeededRng } from "./seeded_rng";
import type { OmgValuationContext } from "./valuation_math";

export interface BossPairLoadout {
    readonly leader: string;
    /** Empty string when `twinBossesEnabled === false`. */
    readonly twin: string;
    readonly act: number;
    readonly relics: readonly string[];
    readonly twinEnabled: boolean;
}

export interface BossBodyRecord {
    unit: CDOTA_BaseNPC;
    uid: string;
    pair: BossPairLoadout;
    plan: AmonScalingPlan;
    defeated: boolean;
}

export interface BossAttemptState {
    valuation?: OmgValuationContext;
    commanderRanged: boolean;
    openingPlan?: AmonScalingPlan;
    sequence: number;
    level: number;
    pair: BossPairLoadout;
    bodies: BossBodyRecord[];
    plans: Record<string, AmonScalingPlan | undefined>;
    failed?: boolean;
}

let cachedLeaderUids: string[] | undefined;

export function isTwinBossesEnabled(): boolean {
    return BALANCE.combat.optionalMechanics.twinBossesEnabled === true;
}

/** Deterministic sorted roster of all Act Boss leader UIDs (`combatRole === "TANK"` with a signature Boss Relic). */
export function getAllActBossLeaderUids(): readonly string[] {
    if (cachedLeaderUids === undefined) {
        const ids: string[] = [];
        for (const [uid, spec] of pairs(BOSS_BY_UID)) {
            if (spec !== undefined && spec.combatRole === "TANK" && BOSS_RELIC_BY_UID[uid] !== undefined) {
                ids.push(uid);
            }
        }
        ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        cachedLeaderUids = ids;
    }
    return cachedLeaderUids;
}

/** Builds a Boss loadout for `leaderUid`; includes `pair_uid` Twin only when `twinBossesEnabled` is `true`. */
export function buildBossPairLoadout(leaderUid: string, act = 1): BossPairLoadout | undefined {
    const relic = BOSS_RELIC_BY_UID[leaderUid];
    if (relic === undefined) return undefined;
    const twinEnabled = isTwinBossesEnabled();
    const twinUid = twinEnabled ? (relic.twinUid !== "" ? relic.twinUid : (BOSS_BY_UID[leaderUid]?.pairUid ?? "")) : "";
    return {
        leader: leaderUid,
        twin: twinUid,
        act: math.max(1, math.floor(act)),
        relics: [relic.relicUid],
        twinEnabled: twinEnabled && twinUid !== "",
    };
}

/** Deterministically selects an undefeated Act Boss (and optional Twin if enabled) for `act`. */
export function selectActBossPair(
    act: number,
    usedLeaderUids: readonly string[],
    seed: number,
): BossPairLoadout | undefined {
    const all = getAllActBossLeaderUids();
    if (all.length === 0) return undefined;
    const eligible: string[] = [];
    for (let i = 0; i < all.length; i++) {
        if (usedLeaderUids.indexOf(all[i]) < 0) {
            eligible.push(all[i]);
        }
    }
    const pool = eligible.length > 0 ? eligible : all.slice();
    const rng = new SeededRng(deriveSubSeed(seed, math.max(1, math.floor(act)) * 97 + 0x1801));
    const chosen = pool[rng.nextInt(0, pool.length - 1)];
    return buildBossPairLoadout(chosen, act);
}

/** Resolves all `BossRelic` definitions carried by a Boss pair loadout. */
export function getBossPairRelics(pair: Pick<BossPairLoadout, "leader" | "relics">): BossRelic[] {
    const out: BossRelic[] = [];
    for (let i = 0; i < pair.relics.length; i++) {
        const r = BOSS_RELIC_BY_RELIC_UID[pair.relics[i]];
        if (r !== undefined && out.indexOf(r) < 0) {
            out.push(r);
        }
    }
    return out;
}

export function findBossBody(
    attempt: BossAttemptState | undefined,
    currentMountSeq: number,
    unit: CDOTA_BaseNPC | undefined,
): BossBodyRecord | undefined {
    if (unit === undefined || attempt === undefined || attempt.sequence !== currentMountSeq) return undefined;
    for (let i = 0; i < attempt.bodies.length; i++) {
        if (attempt.bodies[i].unit === unit) return attempt.bodies[i];
    }
    return undefined;
}

export function isBossAttemptComplete(
    attempt: BossAttemptState | undefined,
    currentMountSeq: number,
): boolean {
    if (attempt === undefined) return true;
    if (attempt.failed === true || attempt.sequence !== currentMountSeq) return false;
    const expectedBodies = attempt.pair.twinEnabled ? 2 : 1;
    let defeated = 0;
    for (let i = 0; i < attempt.bodies.length; i++) {
        const b = attempt.bodies[i];
        if (!b.defeated || (!b.unit.IsNull() && (b.unit.IsAlive() || b.unit.IsReincarnating()))) {
            return false;
        }
        defeated += 1;
    }
    return defeated >= expectedBodies;
}
