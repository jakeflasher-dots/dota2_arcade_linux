/**
 * Zero-allocation `ot_perf_trace` & `ot_ai_probe` (`0` default) combat subsystem profiler.
 *
 * When `ot_perf_trace = 0`, hot call sites read `perfTraceEnabled` / `perfFlags.enabled` (`0` FFI calls,
 * `0` table allocations). Timing uses sub-microsecond wall-clock `Plat_FloatTime() * 1000.0` (falling back
 * to `GetSystemTimeMS()`, never virtual game `Time()`). Every `5.0s` in combat when enabled, `stepPerfTraceEmit`
 * logs `[OT_PERF]` with `simRatio = realWallSec / winGameSec`, live unit `GetModifierCount()` census, `luaMemKb`,
 * and opt-in `ot_ai_probe` tier/candidate/prune counters.
 */

declare function Plat_FloatTime(this: void): number;
declare function GetSystemTimeMS(this: void): number;

const mathMax = math.max;

export let perfTraceEnabled = false;
export let aiProbeEnabled = false;
export const perfFlags = { enabled: false, aiProbe: false };

let convarsRegistered = false;

const perfState = {
    lastConvarPollTime: -10,
    lastEmitTime: -10,
    lastEmitWallMs: -1,
    aiTickMs: 0,
    aiTickMaxMs: 0,
    aiTickCalls: 0,
    ordersIssued: 0,
    ordersBlocked: 0,
    dmgFilterMs: 0,
    dmgFilterCalls: 0,
    eventHubMs: 0,
    eventHubCalls: 0,
    soundSuppressed: 0,
    mainThinkMs: 0,
    mainThinkCalls: 0,
    netTableWrites: 0,
    aiProbeCalls: 0,
    aiProbeCandidates: 0,
    aiProbePruned: 0,
    aiTier0: 0,
    aiTier1: 0,
    aiTier2: 0,
    aiTier3: 0,
    aiTier4: 0,
    aiTier5: 0,
    aiTier6: 0,
};

function ensurePerfConvarsRegistered(): void {
    if (convarsRegistered || !IsServer()) {
        return;
    }
    convarsRegistered = true;
    if (Convars.GetInt("ot_ai_probe") === undefined) {
        Convars.RegisterConvar(
            "ot_ai_probe",
            "0",
            "1=Enable AI cast evaluator tier/candidate/prune counters in [OT_PERF]",
            0,
        );
    }
}

export function perfNowMs(): number {
    if (typeof Plat_FloatTime === "function") {
        return Plat_FloatTime() * 1000.0;
    }
    if (typeof GetSystemTimeMS === "function") {
        return GetSystemTimeMS();
    }
    return 0;
}

export function resetPerfTraceCounters(nowGameTime?: number): void {
    perfState.aiTickMs = 0;
    perfState.aiTickMaxMs = 0;
    perfState.aiTickCalls = 0;
    perfState.ordersIssued = 0;
    perfState.ordersBlocked = 0;
    perfState.dmgFilterMs = 0;
    perfState.dmgFilterCalls = 0;
    perfState.eventHubMs = 0;
    perfState.eventHubCalls = 0;
    perfState.soundSuppressed = 0;
    perfState.mainThinkMs = 0;
    perfState.mainThinkCalls = 0;
    perfState.netTableWrites = 0;
    perfState.aiProbeCalls = 0;
    perfState.aiProbeCandidates = 0;
    perfState.aiProbePruned = 0;
    perfState.aiTier0 = 0;
    perfState.aiTier1 = 0;
    perfState.aiTier2 = 0;
    perfState.aiTier3 = 0;
    perfState.aiTier4 = 0;
    perfState.aiTier5 = 0;
    perfState.aiTier6 = 0;
    if (nowGameTime !== undefined) {
        perfState.lastEmitTime = nowGameTime;
        perfState.lastEmitWallMs = perfNowMs();
    }
}

export function refreshPerfTraceConvar(nowGameTime: number): boolean {
    if (!IsServer()) {
        return false;
    }
    ensurePerfConvarsRegistered();
    if (
        nowGameTime - perfState.lastConvarPollTime >= 0.5 ||
        nowGameTime < perfState.lastConvarPollTime
    ) {
        perfState.lastConvarPollTime = nowGameTime;
        const nextEnabled = (Convars.GetInt("ot_perf_trace") ?? 0) === 1;
        const nextProbe = (Convars.GetInt("ot_ai_probe") ?? 0) === 1;
        aiProbeEnabled = nextProbe;
        perfFlags.aiProbe = nextProbe;
        if (nextEnabled !== perfTraceEnabled) {
            perfTraceEnabled = nextEnabled;
            perfFlags.enabled = nextEnabled;
            resetPerfTraceCounters(nowGameTime);
        }
    }
    return perfTraceEnabled;
}

export function setPerfTraceEnabledManual(enable: boolean, nowGameTime?: number): void {
    if (!IsServer()) {
        return;
    }
    ensurePerfConvarsRegistered();
    Convars.SetInt("ot_perf_trace", enable ? 1 : 0);
    perfTraceEnabled = enable;
    perfFlags.enabled = enable;
    const t = nowGameTime ?? GameRules.GetGameTime();
    perfState.lastConvarPollTime = t;
    resetPerfTraceCounters(t);
}

export function recordAiTick(ms: number): void {
    perfState.aiTickCalls += 1;
    if (ms > 0) {
        perfState.aiTickMs += ms;
    }
    if (ms > perfState.aiTickMaxMs) {
        perfState.aiTickMaxMs = ms;
    }
}

export function recordAiProbe(
    tierChosen: number,
    candidatesChecked: number,
    prunedCount: number,
): void {
    perfState.aiProbeCalls += 1;
    if (candidatesChecked > 0) {
        perfState.aiProbeCandidates += candidatesChecked;
    }
    if (prunedCount > 0) {
        perfState.aiProbePruned += prunedCount;
    }
    if (tierChosen === 1) perfState.aiTier1 += 1;
    else if (tierChosen === 2) perfState.aiTier2 += 1;
    else if (tierChosen === 3) perfState.aiTier3 += 1;
    else if (tierChosen === 4) perfState.aiTier4 += 1;
    else if (tierChosen === 5) perfState.aiTier5 += 1;
    else if (tierChosen === 6) perfState.aiTier6 += 1;
    else perfState.aiTier0 += 1;
}

export function recordOrderIssued(): void {
    perfState.ordersIssued += 1;
}

export function recordOrderBlocked(): void {
    perfState.ordersBlocked += 1;
}

export function recordDmgFilter(ms: number): void {
    perfState.dmgFilterCalls += 1;
    if (ms > 0) {
        perfState.dmgFilterMs += ms;
    }
}

export function recordEventHub(ms: number): void {
    perfState.eventHubCalls += 1;
    if (ms > 0) {
        perfState.eventHubMs += ms;
    }
}

export function recordSoundSuppressed(): void {
    perfState.soundSuppressed += 1;
}

export function recordMainThink(ms: number): void {
    perfState.mainThinkCalls += 1;
    if (ms > 0) {
        perfState.mainThinkMs += ms;
    }
}

export function recordNetTableWrite(count = 1): void {
    perfState.netTableWrites += count;
}

function sampleLiveModifierCensus(): LuaMultiReturn<[number, number, number]> {
    const units = FindUnitsInRadius(
        DotaTeam.NOTEAM,
        Vector(0, 0, 0),
        undefined,
        FIND_UNITS_EVERYWHERE,
        UnitTargetTeam.BOTH,
        UnitTargetType.ALL,
        UnitTargetFlags.INVULNERABLE |
            UnitTargetFlags.OUT_OF_WORLD |
            UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
        FindOrder.ANY,
        false,
    );
    let liveCount = 0;
    let modTotal = 0;
    let modMax = 0;
    for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (u !== undefined && !u.IsNull() && u.IsAlive()) {
            liveCount += 1;
            const mc = u.GetModifierCount();
            modTotal += mc;
            if (mc > modMax) {
                modMax = mc;
            }
        }
    }
    return $multi(liveCount, modTotal, modMax);
}

export function stepPerfTraceEmit(
    nowGameTime: number,
    inCombat: boolean,
    activeFxSlots: number,
    forceDump = false,
): void {
    if (!IsServer()) {
        return;
    }
    refreshPerfTraceConvar(nowGameTime);
    if (!forceDump) {
        if (!perfTraceEnabled || !inCombat) {
            return;
        }
        if (perfState.lastEmitTime < 0) {
            perfState.lastEmitTime = nowGameTime;
            perfState.lastEmitWallMs = perfNowMs();
            return;
        }
        if (nowGameTime - perfState.lastEmitTime < 5.0) {
            return;
        }
    }

    const nowWallMs = perfNowMs();
    const winGameSec =
        perfState.lastEmitTime >= 0 && nowGameTime > perfState.lastEmitTime
            ? mathMax(0.05, nowGameTime - perfState.lastEmitTime)
            : 5.0;
    const realWallSec =
        perfState.lastEmitWallMs >= 0 && nowWallMs > perfState.lastEmitWallMs
            ? mathMax(0.001, (nowWallMs - perfState.lastEmitWallMs) * 0.001)
            : winGameSec;
    const simRatio = realWallSec / winGameSec;
    const [liveUnits, modTotal, modMax] = sampleLiveModifierCensus();
    const luaMemKb = collectgarbage("count");

    const baseLine = string.format(
        "[OT_PERF] win=%.1fs wall=%.2fs simRatio=%.2f units=%d mods=%d(max=%d) aiMs=%.2f(max=%.2f,%d) mainMs=%.2f(%d) dmgMs=%.2f(%d) hubMs=%.2f(%d) ord=%d(blk=%d) fxSlots=%d sndSup=%d netWr=%d luaKB=%.1f",
        winGameSec,
        realWallSec,
        simRatio,
        liveUnits,
        modTotal,
        modMax,
        perfState.aiTickMs,
        perfState.aiTickMaxMs,
        perfState.aiTickCalls,
        perfState.mainThinkMs,
        perfState.mainThinkCalls,
        perfState.dmgFilterMs,
        perfState.dmgFilterCalls,
        perfState.eventHubMs,
        perfState.eventHubCalls,
        perfState.ordersIssued,
        perfState.ordersBlocked,
        activeFxSlots,
        perfState.soundSuppressed,
        perfState.netTableWrites,
        luaMemKb,
    );

    if (aiProbeEnabled || perfState.aiProbeCalls > 0) {
        const probeSuffix = string.format(
            " aiProbe=%d(cand=%d,pruned=%d,tiers=%d/%d/%d/%d/%d/%d,none=%d)",
            perfState.aiProbeCalls,
            perfState.aiProbeCandidates,
            perfState.aiProbePruned,
            perfState.aiTier1,
            perfState.aiTier2,
            perfState.aiTier3,
            perfState.aiTier4,
            perfState.aiTier5,
            perfState.aiTier6,
            perfState.aiTier0,
        );
        print(baseLine + probeSuffix);
    } else {
        print(baseLine);
    }

    resetPerfTraceCounters(nowGameTime);
}
