/**
 * Single C->S `sl_control` event validator & dispatcher for Stamina Lab (§4, §5.1, §7.3).
 * Enforces Player 0 ownership, epoch, monotonic requestId, phase locks, range/step bounds,
 * chance total caps (rejecting over-cap without clamping), and calibration-only gates.
 */

import { SL_COMBAT, SL_FORTRESS_BOUNDS, SL_PRESETS } from "../shared/tuning_generated";

export interface SlDemoControlsHost {
    getEpoch(): number;
    getPhase(): SlPhase;
    getStage(): SlStage;
    selectStage(stage: SlStage): void;
    setFortressOptionInPrep(key: SlFortressOptionKey, value: number | string | undefined): void;
    getLastAcceptedRequestId(): number;
    setLastAcceptedRequestId(requestId: number): void;
    getSettings(): SlSettingsState;
    getTacticalCooldownReadyAt(): number;
    setTacticalCooldownReadyAt(readyAt: number): void;
    clearRejection(): void;
    recordRejection(requestId: number, op: string, code: string, message: string): void;
    handleHandshake(): void;
    applyPresetInPrep(preset: SlPresetId): void;
    previewWalkInPrep(): void;
    startDuel(): void;
    beginResetTransaction(target: "prep" | "replay"): void;
    setSelectedSide(side: SlSide): void;
    setFormInPrep(side: SlSide, form: SlForm): void;
    setAttackSpeed(side: SlSide, speed: number): void;
    setAttackDamage(side: SlSide, dmg: number): void;
    setStaminaBasePctInPrep(pct: number): void;
    setPoolEnabledInPrep(side: SlSide, enabled: 0 | 1): void;
    setInfiniteHp(enabled: 0 | 1): void;
    setSeedInPrep(seed: number): void;
    setChance(side: SlSide, key: SlChanceKey, value: number): void;
    resetBornChances(side: SlSide): void;
    armForcedDefense(side: SlSide, mode: SlForcedDefenseMode): void;
    setLockGuard(side: SlSide, enabled: 0 | 1): void;
    issueSingleAttack(attackerSide: SlSide): string | undefined;
    resumeAutoDuel(): void;
    executeTacticalAction(action: SlTacticalActionId, now: number): void;
    executeDiagAction(side: SlSide, action: SlDiagActionId, now: number): string | undefined;
    setDiagOnHit(side: SlSide, enabled: 0 | 1): void;
    executeCalProbe(side: SlSide, probe: SlCalProbeId, now: number): string | undefined;
    setReducedEffects(enabled: 0 | 1): void;
    setVoiceEnabled(enabled: 0 | 1): void;
}

const REJECTION_MESSAGES: Record<string, string> = {
    sl_rej_invalid_phase: "当前阶段不可修改，需重置后生效",
    sl_rej_chance_cap: "概率总和超出上限，已保留原值",
    sl_rej_cooldown: "技能冷却中",
    sl_rej_not_fresh_bar: "仅允许在完整未受损的新架势条上预设余额",
    sl_rej_unenrolled: "目标未启用架势条",
    sl_rej_exposed: "目标正处于破防状态",
    sl_rej_invalid_range: "数值超出允许范围",
    sl_rej_calibration_only: "该功能仅在校准模式下可用",
    sl_rej_stale: "操作已过期",
    sl_rej_receiver_full: "接收方架势已满，无法窃取",
    sl_rej_cannot_attack: "当前攻击方处于受控或阵亡状态，无法单击",
    sl_rej_threshold_order: "连击阶数需满足一阶 < 二阶 < 三阶",
};

function normalizeRejectCode(raw: string): string {
    if (REJECTION_MESSAGES[raw] !== undefined) {
        return raw;
    }
    if (raw === "not_fresh_bar") return "sl_rej_not_fresh_bar";
    if (raw === "unenrolled") return "sl_rej_unenrolled";
    if (
        raw === "exposed" ||
        raw === "sl_rej_donor_ineligible" ||
        raw === "sl_rej_receiver_ineligible"
    ) {
        return "sl_rej_exposed";
    }
    if (raw === "sl_rej_no_transfer") {
        return "sl_rej_receiver_full";
    }
    if (
        raw === "invalid_range" ||
        raw === "sl_rej_invalid_amount" ||
        raw === "sl_rej_exceeds_capacity" ||
        raw === "sl_rej_same_side"
    ) {
        return "sl_rej_invalid_range";
    }
    return "sl_rej_invalid_range";
}

function reject(host: SlDemoControlsHost, reqId: number, op: string, rawCode: string): void {
    const code = normalizeRejectCode(rawCode);
    const msg = REJECTION_MESSAGES[code] ?? REJECTION_MESSAGES.sl_rej_invalid_range;
    host.recordRejection(reqId, op, code, msg);
}

function isFiniteInteger(v: unknown): v is number {
    return typeof v === "number" && v === v && v !== math.huge && v !== -math.huge && math.floor(v) === v;
}

function isValidSide(v: unknown): v is SlSide {
    return v === "commander" || v === "enemy";
}

function isValidForm(v: unknown): v is SlForm {
    return v === "melee" || v === "ranged";
}

function isValidBinary(v: unknown): v is 0 | 1 {
    return v === 0 || v === 1;
}

function isValidPreset(v: unknown): v is SlPresetId {
    return typeof v === "string" && (SL_PRESETS as Record<string, unknown>)[v] !== undefined;
}

function isValidChanceKey(v: unknown): v is SlChanceKey {
    return v === "guard" || v === "deflect";
}

function isValidForcedMode(v: unknown): v is SlForcedDefenseMode {
    return v === "" || v === "normal" || isValidChanceKey(v);
}

function isValidTacticalAction(v: unknown): v is SlTacticalActionId {
    return v === "interrupt" || v === "suppress" || v === "spell_strike";
}

function isValidDiagAction(v: unknown): v is SlDiagActionId {
    return (
        v === "direct_magic" ||
        v === "tagged_physical" ||
        v === "dot_sequence" ||
        v === "grant_universal" ||
        v === "grant_physical" ||
        v === "grant_magical" ||
        v === "steal_stamina" ||
        v === "force_break"
    );
}

function isValidCalProbe(v: unknown): v is SlCalProbeId {
    return (
        v === "rem_10" ||
        v === "exact_half" ||
        v === "drain_10" ||
        v === "drain_all" ||
        v === "magic_100" ||
        v === "scale_1_5" ||
        v === "mr_20" ||
        v === "mr_0" ||
        v === "armor_10" ||
        v === "armor_0" ||
        v === "phys_supplement" ||
        v === "cal_stun" ||
        v === "cal_silence"
    );
}

function handleMatchSettingsOp(
    host: SlDemoControlsHost,
    op: SlControlOp,
    reqId: number,
    ev: SlControlPayload,
    phase: SlPhase,
): boolean {
    if (op === "select_preset") {
        if (phase !== "PREP") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        const preset = ev.key ?? ev.value;
        if (!isValidPreset(preset)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.applyPresetInPrep(preset);
        return true;
    }

    if (op === "preview_walk" || op === "start_duel") {
        if (phase !== "PREP") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        if (op === "preview_walk") host.previewWalkInPrep();
        else host.startDuel();
        return true;
    }

    if (op === "replay_duel") {
        host.beginResetTransaction("replay");
        return true;
    }

    if (op === "reset_prep") {
        host.beginResetTransaction("prep");
        return true;
    }

    if (op === "set_selected_side") {
        const side = ev.side ?? ev.value;
        if (!isValidSide(side)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setSelectedSide(side);
        return true;
    }

    if (op === "set_form") {
        if (phase !== "PREP") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        if (!isValidSide(ev.side) || !isValidForm(ev.value)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setFormInPrep(ev.side, ev.value);
        return true;
    }

    if (op === "set_attack_speed") {
        if (phase !== "PREP" && phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        const val = ev.value;
        const cfg = SL_COMBAT.attackSpeed;
        if (
            !isValidSide(ev.side) ||
            !isFiniteInteger(val) ||
            val < cfg.minTotal ||
            val > cfg.maxTotal ||
            (val - cfg.minTotal) % cfg.step !== 0
        ) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setAttackSpeed(ev.side, val);
        return true;
    }

    if (op === "set_attack_damage") {
        if (phase !== "PREP" && phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        const val = ev.value;
        if (
            !isValidSide(ev.side) ||
            !isFiniteInteger(val) ||
            val < SL_COMBAT.units.minAttackDamage ||
            val > SL_COMBAT.units.maxAttackDamage
        ) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setAttackDamage(ev.side, val);
        return true;
    }

    if (op === "set_stamina_base_pct") {
        if (phase !== "PREP") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        const val = ev.value;
        const cfg = SL_COMBAT.stamina;
        if (
            !isFiniteInteger(val) ||
            val < cfg.capacityPctMin ||
            val > cfg.capacityPctMax ||
            (val - cfg.capacityPctMin) % cfg.capacityPctStep !== 0
        ) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setStaminaBasePctInPrep(val);
        return true;
    }

    if (op === "set_pool_enabled") {
        if (phase !== "PREP") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        if (!isValidSide(ev.side) || !isValidBinary(ev.value)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setPoolEnabledInPrep(ev.side, ev.value);
        return true;
    }

    if (op === "set_infinite_hp") {
        if (phase !== "PREP" && phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        if (!isValidBinary(ev.value)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setInfiniteHp(ev.value);
        return true;
    }

    if (op === "set_seed") {
        if (phase !== "PREP") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        const val = ev.value;
        if (
            !isFiniteInteger(val) ||
            val < SL_COMBAT.rng.minSeed ||
            val > SL_COMBAT.rng.maxSeed
        ) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setSeedInPrep(val);
        return true;
    }

    return false;
}

function handleDefenseAndActionOp(
    host: SlDemoControlsHost,
    op: SlControlOp,
    reqId: number,
    ev: SlControlPayload,
    phase: SlPhase,
    now: number,
): boolean {
    const settings = host.getSettings();

    if (op === "set_chance") {
        if (phase !== "PREP" && phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        const val = ev.value;
        if (!isValidSide(ev.side) || !isValidChanceKey(ev.key) || !isFiniteInteger(val) || val < 0 || val > 100) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        const cur = settings[ev.side];
        const nextG = ev.key === "guard" ? val : cur.guardPct;
        const nextD = ev.key === "deflect" ? val : cur.deflectPct;
        const cap = cur.chanceCapPct;
        if (nextG + nextD > cap) {
            reject(host, reqId, op, "sl_rej_chance_cap");
            return true;
        }
        host.setChance(ev.side, ev.key, val);
        return true;
    }

    if (op === "reset_born_chances") {
        if (phase !== "PREP" && phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        if (!isValidSide(ev.side)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.resetBornChances(ev.side);
        return true;
    }

    // The test bench is isolated even for stale HUD packets and console calls.
    if (op === "arm_forced_defense" || op === "set_lock_guard" || op === "single_attack" ||
        op === "resume_auto" || op === "tactical_action" || op === "diag_action") {
        if (settings.preset !== "calibration") {
            reject(host, reqId, op, "sl_rej_calibration_only");
            return true;
        }
    }

    if (op === "arm_forced_defense") {
        if (phase !== "PREP" && phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        if (!isValidSide(ev.side) || !isValidForcedMode(ev.value)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.armForcedDefense(ev.side, ev.value);
        return true;
    }

    if (op === "set_lock_guard") {
        if (phase !== "PREP" && phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        if (!isValidSide(ev.side) || !isValidBinary(ev.value)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setLockGuard(ev.side, ev.value);
        return true;
    }

    if (op === "single_attack") {
        if (phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        if (!isValidSide(ev.side)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        const errCode = host.issueSingleAttack(ev.side);
        if (errCode !== undefined) {
            reject(host, reqId, op, errCode);
        }
        return true;
    }

    if (op === "resume_auto") {
        if (phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        host.resumeAutoDuel();
        return true;
    }

    if (op === "tactical_action") {
        if (phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        const action = ev.key ?? ev.value;
        if (!isValidTacticalAction(action)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        if (now < host.getTacticalCooldownReadyAt() - SL_COMBAT.stamina.epsilon) {
            reject(host, reqId, op, "sl_rej_cooldown");
            return true;
        }
        host.setTacticalCooldownReadyAt(now + SL_COMBAT.tactical.sharedCooldownSec);
        host.executeTacticalAction(action, now);
        return true;
    }

    if (op === "diag_action") {
        if (phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        const action = ev.key ?? ev.value;
        if (!isValidSide(ev.side) || !isValidDiagAction(action)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        const errCode = host.executeDiagAction(ev.side, action, now);
        if (errCode !== undefined) {
            reject(host, reqId, op, errCode);
        }
        return true;
    }

    if (op === "set_diag_on_hit") {
        if (phase !== "PREP" && phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        if (!isValidSide(ev.side) || !isValidBinary(ev.value)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setDiagOnHit(ev.side, ev.value);
        return true;
    }

    if (op === "cal_probe") {
        if (settings.preset !== "calibration") {
            reject(host, reqId, op, "sl_rej_calibration_only");
            return true;
        }
        const probe = ev.key ?? ev.value;
        if (!isValidSide(ev.side) || !isValidCalProbe(probe)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        const isDefenseSetupProbe =
            probe === "mr_20" || probe === "mr_0" || probe === "armor_10" || probe === "armor_0";
        if (isDefenseSetupProbe) {
            if (phase !== "PREP" && phase !== "LIVE") {
                reject(host, reqId, op, "sl_rej_invalid_phase");
                return true;
            }
        } else if (phase !== "LIVE") {
            reject(host, reqId, op, "sl_rej_invalid_phase");
            return true;
        }
        const errCode = host.executeCalProbe(ev.side, probe, now);
        if (errCode !== undefined) {
            reject(host, reqId, op, errCode);
        }
        return true;
    }

    if (op === "set_reduced_effects") {
        if (!isValidBinary(ev.value)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setReducedEffects(ev.value);
        return true;
    }

    if (op === "set_voice_enabled") {
        if (!isValidBinary(ev.value)) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return true;
        }
        host.setVoiceEnabled(ev.value);
        return true;
    }

    return false;
}

function isFiniteNumber(v: unknown): v is number {
    return typeof v === "number" && v === v && v !== math.huge && v !== -math.huge;
}

function handleFortressOptionOp(
    host: SlDemoControlsHost,
    op: SlControlOp,
    reqId: number,
    ev: SlControlPayload,
    phase: SlPhase,
): void {
    if (phase !== "PREP") {
        reject(host, reqId, op, "sl_rej_invalid_phase");
        return;
    }
    const key = ev.key as SlFortressOptionKey | undefined;
    const val = ev.value;
    const b = SL_FORTRESS_BOUNDS;
    const f = host.getSettings().fortress;

    if (key === "resetDefaults") {
        host.setFortressOptionInPrep("resetDefaults", undefined);
        return;
    }
    if (key === "difficulty") {
        if (val !== "base" && val !== "mega") {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return;
        }
        host.setFortressOptionInPrep(key, val);
        return;
    }
    if (key === "heroPower") {
        if (val !== "early" && val !== "late") {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return;
        }
        host.setFortressOptionInPrep(key, val);
        return;
    }
    if (key === "streakT1" || key === "streakT2" || key === "streakT3") {
        if (!isFiniteInteger(val) || val < b.streakThresholdMin || val > b.streakThresholdMax) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return;
        }
        const t1 = key === "streakT1" ? val : f.streakT1;
        const t2 = key === "streakT2" ? val : f.streakT2;
        const t3 = key === "streakT3" ? val : f.streakT3;
        if (!(t1 < t2 && t2 < t3)) {
            reject(host, reqId, op, "sl_rej_threshold_order");
            return;
        }
        host.setFortressOptionInPrep(key, val);
        return;
    }
    if (key === "tierDmg1" || key === "tierDmg2" || key === "tierDmg3") {
        if (
            !isFiniteInteger(val) ||
            val < b.streakDamageMin ||
            val > b.streakDamageMax ||
            (val - b.streakDamageMin) % b.streakDamageStep !== 0
        ) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return;
        }
        host.setFortressOptionInPrep(key, val);
        return;
    }
    if (key === "ourHeartHp") {
        if (
            !isFiniteInteger(val) ||
            val < b.ourHeartHpMin ||
            val > b.ourHeartHpMax ||
            (val - b.ourHeartHpMin) % b.heartHpStep !== 0
        ) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return;
        }
        host.setFortressOptionInPrep(key, val);
        return;
    }
    if (key === "enemyHeartHp") {
        if (
            !isFiniteInteger(val) ||
            val < b.enemyHeartHpMin ||
            val > b.enemyHeartHpMax ||
            (val - b.enemyHeartHpMin) % b.heartHpStep !== 0
        ) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return;
        }
        host.setFortressOptionInPrep(key, val);
        return;
    }
    if (key === "missPenalty") {
        if (
            !isFiniteInteger(val) ||
            val < b.missPenaltyMin ||
            val > b.missPenaltyMax ||
            (val - b.missPenaltyMin) % b.missPenaltyStep !== 0
        ) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return;
        }
        host.setFortressOptionInPrep(key, val);
        return;
    }
    if (key === "fallbackWaveSec") {
        if (
            !isFiniteInteger(val) ||
            val < b.fallbackWaveMin ||
            val > b.fallbackWaveMax ||
            (val - b.fallbackWaveMin) % b.fallbackWaveStep !== 0
        ) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return;
        }
        host.setFortressOptionInPrep(key, val);
        return;
    }
    if (key === "cleanupAllyMult") {
        if (!isFiniteNumber(val) || val < b.cleanupMultMin - 0.001 || val > b.cleanupMultMax + 0.001) {
            reject(host, reqId, op, "sl_rej_invalid_range");
            return;
        }
        const snapped = math.floor(val * 10 + 0.5) / 10;
        host.setFortressOptionInPrep(key, snapped);
        return;
    }
    reject(host, reqId, op, "sl_rej_invalid_range");
}

export function handleLabControlEvent(
    host: SlDemoControlsHost,
    raw: SlControlPayload & { PlayerID?: PlayerID },
): void {
    if (raw === undefined || raw.PlayerID !== 0) {
        return;
    }
    const op = raw.op;
    if (typeof op !== "string") {
        return;
    }

    // Handshake recovers current epoch + lastAcceptedRequestId on HUD reload or reconnect
    if (op === "handshake") {
        host.handleHandshake();
        return;
    }

    const reqId = raw.requestId;
    if (!isFiniteInteger(reqId) || reqId <= host.getLastAcceptedRequestId()) {
        reject(host, typeof reqId === "number" ? reqId : 0, op, "sl_rej_stale");
        return;
    }
    if (!isFiniteInteger(raw.epoch) || raw.epoch !== host.getEpoch()) {
        reject(host, reqId, op, "sl_rej_stale");
        return;
    }

    const phase = host.getPhase();
    if (phase === "RESETTING") {
        reject(host, reqId, op, "sl_rej_invalid_phase");
        return;
    }

    host.setLastAcceptedRequestId(reqId);
    host.clearRejection();

    const stage = host.getStage();
    if (op === "select_stage") {
        const next = raw.value;
        if (next === "arena" || next === "fortress" || next === "lair") host.selectStage(next);
        else reject(host, reqId, op, "sl_rej_invalid_range");
        return;
    }
    if (stage !== "arena") {
        if (op === "reset_prep") {
            host.beginResetTransaction("prep");
        } else if (op === "start_duel" && phase === "PREP") {
            host.startDuel();
        } else if (op === "replay_duel") {
            host.beginResetTransaction("replay");
        } else if (op === "set_fortress_option" && stage === "fortress") {
            handleFortressOptionOp(host, op, reqId, raw, phase);
        } else if (op === "set_form" && stage === "fortress") {
            if (phase !== "PREP") {
                reject(host, reqId, op, "sl_rej_invalid_phase");
            } else if (raw.side !== "commander" || !isValidForm(raw.value)) {
                reject(host, reqId, op, "sl_rej_invalid_range");
            } else {
                host.setFormInPrep("commander", raw.value);
            }
        } else if (op === "set_reduced_effects" && isValidBinary(raw.value)) {
            host.setReducedEffects(raw.value);
        } else if (op === "set_voice_enabled" && isValidBinary(raw.value)) {
            host.setVoiceEnabled(raw.value);
        } else {
            reject(host, reqId, op, "sl_rej_invalid_phase");
        }
        return;
    }

    const now = GameRules.GetGameTime();
    if (handleMatchSettingsOp(host, op, reqId, raw, phase)) {
        return;
    }
    if (handleDefenseAndActionOp(host, op, reqId, raw, phase, now)) {
        return;
    }
    reject(host, reqId, op, "sl_rej_invalid_range");
}
