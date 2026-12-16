/** Shared by Panorama, VScript and the client modifier VM. No engine state. */
import { BOSS_RELIC_ACTIVE_LIMIT, BOSS_RELICS, type BossRelic } from "./boss_relics_generated";

export { BOSS_RELIC_ACTIVE_LIMIT, BOSS_RELICS, type BossRelic };
export const BOSS_RELIC_BY_ITEM: Record<string, BossRelic | undefined> = {};
export const BOSS_RELIC_BY_RELIC_UID: Record<string, BossRelic | undefined> = {};
/** Boss body UID, both leader and twin. */
export const BOSS_RELIC_BY_UID: Record<string, BossRelic | undefined> = {};
for (const relic of BOSS_RELICS) {
    BOSS_RELIC_BY_RELIC_UID[relic.relicUid] = relic;
    BOSS_RELIC_BY_ITEM[relic.itemName] = relic;
    BOSS_RELIC_BY_UID[relic.bossUid] = relic;
    BOSS_RELIC_BY_UID[relic.twinUid] = relic;
}

export function isBossRelic(name: string): boolean {
    return BOSS_RELIC_BY_ITEM[name] !== undefined;
}
