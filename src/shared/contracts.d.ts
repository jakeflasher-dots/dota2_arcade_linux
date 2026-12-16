/** Shared TypeScript contracts across Server VScript (TSTL LuaJIT) and Client Panorama UI (Panorama JS). */

type SlPhase = "PREP" | "LIVE" | "RESULT" | "RESETTING";
type SlSide = "commander" | "enemy";
type SlForm = "melee" | "ranged";
type SlPresetId = "duel" | "demo" | "full" | "clash" | "fast" | "calibration";
type SlStaminaState = "UNENROLLED" | "GUARDING" | "RECOVERING" | "EXPOSED";
type SlDefenseOutcome = "normal" | "guard" | "deflect";
type SlForcedDefenseMode = "" | SlDefenseOutcome;
type SlChanceKey = "guard" | "deflect";
type SlShieldType = "universal" | "physical" | "magical";
type SlTacticalActionId = "interrupt" | "suppress" | "spell_strike";
type SlDiagActionId =
    | "direct_magic"
    | "tagged_physical"
    | "dot_sequence"
    | "grant_universal"
    | "grant_physical"
    | "grant_magical"
    | "steal_stamina"
    | "force_break";
type SlCalProbeId =
    | "rem_10"
    | "exact_half"
    | "drain_10"
    | "drain_all"
    | "magic_100"
    | "scale_1_5"
    | "mr_20"
    | "mr_0"
    | "armor_10"
    | "armor_0"
    | "phys_supplement"
    | "cal_stun"
    | "cal_silence";
type SlDamageOrigin =
    | "ordinary_attack"
    | "tactical_spell"
    | "diag_magic"
    | "diag_physical"
    | "diag_dot"
    | "diag_on_hit"
    | "cal_magic"
    | "cal_scaled_magic"
    | "cal_physical"
    | "unknown";

type SlStage = "arena" | "fortress" | "lair";
type SlWing = "radiant" | "dire";
type SlFortressDifficulty = "base" | "mega";
type SlFortressPower = "early" | "late";
type SlFortressOptionKey =
    | "difficulty"
    | "heroPower"
    | "streakT1"
    | "streakT2"
    | "streakT3"
    | "tierDmg1"
    | "tierDmg2"
    | "tierDmg3"
    | "ourHeartHp"
    | "enemyHeartHp"
    | "missPenalty"
    | "fallbackWaveSec"
    | "cleanupAllyMult"
    | "resetDefaults";

interface SlFieldState {
    wave: number;
    kills: number;
    duration: number;
    ourHeartHp: number;
    ourHeartMaxHp: number;
    enemyHeartHp: number;
    enemyHeartMaxHp: number;
    streak: number;
    bestStreak: number;
    tier: 0 | 1 | 2 | 3;
    lastHits: number;
    denies: number;
    misses: number;
    pushConsumed: number;
    aliveAllies: number;
    aliveEnemies: number;
    lastEvent: string;
    lastEventSeq: number;
}

interface SlFortressSettings {
    difficulty: SlFortressDifficulty;
    heroPower: SlFortressPower;
    streakT1: number;
    streakT2: number;
    streakT3: number;
    tierDmg1: number;
    tierDmg2: number;
    tierDmg3: number;
    ourHeartHp: number;
    enemyHeartHp: number;
    missPenalty: number;
    fallbackWaveSec: number;
    cleanupAllyMult: number;
}

type SlControlOp =
    | "select_stage"
    | "set_fortress_option"
    | "handshake"
    | "select_preset"
    | "preview_walk"
    | "start_duel"
    | "replay_duel"
    | "reset_prep"
    | "set_selected_side"
    | "set_form"
    | "set_attack_speed"
    | "set_attack_damage"
    | "set_stamina_base_pct"
    | "set_pool_enabled"
    | "set_infinite_hp"
    | "set_seed"
    | "set_chance"
    | "reset_born_chances"
    | "arm_forced_defense"
    | "set_lock_guard"
    | "single_attack"
    | "resume_auto"
    | "tactical_action"
    | "diag_action"
    | "set_diag_on_hit"
    | "cal_probe"
    | "set_reduced_effects"
    | "set_voice_enabled";

interface SlSideSettings {
    form: SlForm;
    attackDamage: number;
    requestedAttackSpeed: number;
    effectiveAttackSpeed: number;
    secondsPerAttack: number;
    poolEnabled: 0 | 1;
    guardPct: number;
    deflectPct: number;
    chanceCapPct: number;
    chanceRemainingPct: number;
    forcedNext: SlForcedDefenseMode;
    lockGuard: 0 | 1;
    diagOnHitEnabled: 0 | 1;
    calArmor: number;
    calMagicResistPct: number;
}

interface SlRejectionNotice {
    requestId: number;
    op: string;
    code: string;
    message: string;
    gameTime: number;
}

interface SlSettingsState {
    epoch: number;
    rev: number;
    lastAcceptedRequestId: number;
    preset: SlPresetId;
    selectedSide: SlSide;
    staminaBasePct: number;
    infiniteHp: 0 | 1;
    seed: number;
    calibrationHold: 0 | 1;
    reducedEffects: 0 | 1;
    voiceEnabled: 0 | 1;
    pendingResetRequired: 0 | 1;
    commander: SlSideSettings;
    enemy: SlSideSettings;
    fortress: SlFortressSettings;
    rejection: SlRejectionNotice | null;
}

interface SlDuelState {
    stage: SlStage;
    field: SlFieldState;
    epoch: number;
    rev: number;
    phase: SlPhase;
    gameTime: number;
    duelStartTime: number;
    duelEndTime: number;
    winnerSide: "" | SlSide;
    endReason: string;
    bannerCode: string;
    bannerText: string;
    bannerTime: number;
    tacticalCooldownReadyAt: number;
    tacticalCooldownDuration: number;
    capacityExhaustedReason: string;
    commanderEntIndex: number;
    enemyEntIndex: number;
}

interface SlFighterState {
    epoch: number;
    rev: number;
    side: SlSide;
    name: string;
    form: SlForm;
    entIndex: number;
    alive: 0 | 1;
    hp: number;
    maxHp: number;
    hpCarry: number;
    enrolled: 0 | 1;
    staminaState: SlStaminaState;
    staminaCurrent: number;
    staminaCapacity: number;
    /** Current maximum Stamina as a percentage of the initial maximum. */
    capacityPct: number;
    recoveryAttemptUsed: 0 | 1;
    recoverySoftInterrupted: 0 | 1;
    stateStartTime: number;
    stateDeadlineTime: number;
    momentumStacks: number;
    momentumDeadlineTime: number;
    slowed: 0 | 1;
    stunDeadlineTime: number;
    silenceDeadlineTime: number;
    statusResistPct: number;
    effectiveAttackSpeed: number;
    secondsPerAttack: number;
    observedAttacksPerSec: number;
    calArmor: number;
    calMagicResistPct: number;
}

interface SlLastImpactTrace {
    serial: number;
    gameTime: number;
    attackerSide: SlSide;
    defenderSide: SlSide;
    origin: SlDamageOrigin;
    outcome: SlDefenseOutcome;
    forced: 0 | 1;
    rawDamage: number;
    postDefenseDamage: number;
    filterInputDamage: number;
    staminaBlocked: number;
    staminaExtraErosion: number;
    staminaSpent: number;
    hpOwed: number;
    actualHpLost: number;
    hpCarryAfter: number;
    staminaAfter: number;
    barBroken: 0 | 1;
    recoveryOpened: 0 | 1;
    note: string;
}

interface SlClashTrace {
    prevSerial: number;
    currSerial: number;
    direction: string;
    deltaSec: number;
    matched: 0 | 1;
    visualRendered: 0 | 1;
    audioPlayed: 0 | 1;
    reason: string;
}

interface SlSideTotals {
    actualHpLost: number;
    potentialHpOwed: number;
    staminaAbsorbed: number;
    staminaExtraErosion: number;
    explicitDrains: number;
    staminaRestored: number;
    staminaGranted: number;
    staminaStolenIn: number;
    staminaStolenOut: number;
    attackRecordsCreated: number;
    attackImpacts: number;
    naturalRolls: number;
    forcedOutcomes: number;
    normalHits: number;
    guards: number;
    deflects: number;
    breaksTaken: number;
    recoveriesOpened: number;
    recoveriesFull: number;
    recoveriesSoft: number;
    recoveriesCancelled: number;
    primaryCuesRendered: number;
    cuesSuppressed: number;
}

interface SlSummaryState {
    epoch: number;
    rev: number;
    clashMatches: number;
    clashVisualsRendered: number;
    clashAudioPlayed: number;
    unknownSourceCount: number;
    lastImpact: SlLastImpactTrace | null;
    lastClash: SlClashTrace | null;
    commander: SlSideTotals;
    enemy: SlSideTotals;
}

interface SlControlPayload {
    epoch: number;
    requestId: number;
    op: SlControlOp;
    side?: SlSide;
    key?: string;
    value?: number | string;
}

interface CustomNetTableDeclarations {
    sl_state: {
        settings: SlSettingsState;
        duel: SlDuelState;
        p0: SlFighterState;
        enemy: SlFighterState;
        summary: SlSummaryState;
    };
}

interface SlCameraFramePayload {
    x?: number;
    y?: number;
    z?: number;
    duration?: number;
}

interface CustomGameEventDeclarations {
    sl_control: SlControlPayload;
    sl_camera_frame: SlCameraFramePayload;
}
