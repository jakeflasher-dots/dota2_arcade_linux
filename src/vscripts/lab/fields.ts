/**
 * Two isolated PvE encounters:
 * - Stage 2 · Fortress (`双城堡垒`): Twin-Heart Last-Hit & 100%-HP Deny Streak over Dark Carnival `my_last_hit`.
 * - Stage 3 · Lair (`兽巢`): Timed survival gauntlet.
 * Only waves, native deaths, tracking bolts, and player orders advance them (zero polling).
 */
import { acquireNoDraw } from "../core/nodraw_lease";
import { deriveSubSeed, SeededRng } from "../core/seeded_rng";
import {
    FieldActor,
    resetUnitSoA,
    SlCreepRole,
    SlFieldSide,
    SlStructure,
    UnitStateSoA,
} from "../core/unit_state_soa";
import { reloadable } from "../lib/tstl-utils";
import { FORTRESS_MODIFIER_NAMES } from "../modifiers/fortress_rules";
import { SL_ARENA, SL_ENCOUNTERS as RULES, SL_FORTRESS_VFX, SL_STRUCTURES } from "../shared/tuning_generated";

type Field = Exclude<SlStage, "arena">;
type Point = readonly [number, number, number];
type Wave = typeof RULES.lair.waves[number];
type Monster = NonNullable<FieldActor["monster"]>;
type Garrison = Partial<Record<SlStructure, CDOTA_BaseNPC>>;

const WINGS: readonly SlWing[] = ["radiant", "dire"];
const STRUCTURES: readonly SlStructure[] = ["tower", "heart"];
const HEART_POINTS: readonly [number, string][] = [
    [1, "attach_window"],
    [2, "attach_heart_energy"],
    [3, "attach_root_energy"],
    [11, "attach_pipe_back"],
    [12, "attach_pipe_mid_b"],
    [13, "attach_pipe_front"],
];
const MAP = SL_ARENA.stages;
const FORTRESS_FOW_RADIUS = 1800;
const DEAD_SOA_RETENTION_SEC = 2.0;

export function defaultFortressSettings(difficulty: SlFortressDifficulty = "base"): SlFortressSettings {
    const cfg = RULES.fortress;
    const diff = cfg[difficulty];
    return {
        difficulty,
        heroPower: "early",
        streakT1: cfg.streak_thresholds[0],
        streakT2: cfg.streak_thresholds[1],
        streakT3: cfg.streak_thresholds[2],
        tierDmg1: cfg.streak_tier_damage[0],
        tierDmg2: cfg.streak_tier_damage[1],
        tierDmg3: cfg.streak_tier_damage[2],
        ourHeartHp: diff.our_heart_hp,
        enemyHeartHp: diff.enemy_heart_hp,
        missPenalty: diff.miss_penalty,
        fallbackWaveSec: diff.fallback_wave_sec,
        cleanupAllyMult: cfg.cleanup_ally_atk_mult,
    };
}

export function freshProgress(stage: SlStage, fortCfg?: SlFortressSettings): SlFieldState {
    const fc = fortCfg ?? defaultFortressSettings("base");
    return {
        wave: 0,
        kills: 0,
        duration: stage === "lair" ? RULES.lair.duration : 0,
        ourHeartHp: stage === "fortress" ? fc.ourHeartHp : 0,
        ourHeartMaxHp: stage === "fortress" ? fc.ourHeartHp : 0,
        enemyHeartHp: stage === "fortress" ? fc.enemyHeartHp : 0,
        enemyHeartMaxHp: stage === "fortress" ? fc.enemyHeartHp : 0,
        streak: 0,
        bestStreak: 0,
        tier: 0,
        lastHits: 0,
        denies: 0,
        misses: 0,
        pushConsumed: 0,
        aliveAllies: 0,
        aliveEnemies: 0,
        lastEvent: "",
        lastEventSeq: 0,
    };
}

export function fieldPoint(stage: Field, xyz: Point): Vector {
    return Vector(MAP[stage].offset + xyz[0], xyz[1], xyz[2]);
}

function structureArt(wing: SlWing, kind: SlStructure) {
    return SL_STRUCTURES[(wing + "_" + kind) as keyof typeof SL_STRUCTURES];
}

function extinguish(actor: FieldActor): void {
    const id = actor.ambient;
    if (id === undefined) return;
    actor.ambient = undefined;
    ParticleManager.DestroyParticle(id, true);
    ParticleManager.ReleaseParticleIndex(id);
}

function demolish(actor: FieldActor, wing: SlWing, kind: SlStructure): ParticleID {
    const body = actor.unit;
    const system = structureArt(wing, kind).death;
    const fx = ParticleManager.CreateParticle(system, ParticleAttachment.WORLDORIGIN, undefined);
    ParticleManager.SetParticleControl(fx, 0, body.GetAbsOrigin());
    ParticleManager.SetParticleControlForward(fx, 0, body.GetForwardVector());
    if (kind !== "heart") ParticleManager.SetParticleControl(fx, 4, Vector(255, 255, 255));
    acquireNoDraw(body, "reset");
    return fx;
}

export interface FieldHost {
    getEpoch(): number;
    getFortressSettings(): SlFortressSettings;
    isVoiceEnabled(): boolean;
    fieldChanged(): void;
    finishField(win: boolean, reason: string, at: number): void;
    panCameraTo(pos: Vector, duration: number): void;
    issueInternalOrder(fn: () => void): void;
}

@reloadable
export class FieldEncounter {
    private stage: Field = "fortress";
    private commander!: CDOTA_BaseNPC;
    private fort: Record<SlWing, Garrison> = { radiant: {}, dire: {} };
    private alive = { ally: 0, enemy: 0, lair: 0 };
    private deadAtByEnt: Record<number, number | undefined> = {};
    private progress!: SlFieldState;
    private active = false;
    private ending = false;
    private pendingOurHp = 0;
    private pendingEnemyHp = 0;
    private inFlightOurDamage = 0;
    private run = 0;
    private started = 0;
    private views: { team: DotaTeam; viewer: ViewerID }[] = [];
    private debris: ParticleID[] = [];
    private tier = -1;
    private packRng!: SeededRng;

    constructor(private host: FieldHost) {}

    public isEnding(): boolean {
        return this.ending;
    }

    public getAliveEnemyCreeps(): number {
        return this.alive.enemy;
    }

    public prepare(stage: Field, commander: CDOTA_BaseNPC, progress: SlFieldState): void {
        // Idempotent cleanup so PREP knob toggles never leak duplicate structures or FOW viewers.
        this.stop(true);
        this.progress = progress;
        this.stage = stage;
        this.commander = commander;
        this.fort = { radiant: {}, dire: {} };
        this.alive = { ally: 0, enemy: 0, lair: 0 };
        this.deadAtByEnt = {};
        this.ending = false;
        this.inFlightOurDamage = 0;

        if (stage === "fortress") {
            const fm = MAP.fortress;
            const fowPoints: readonly Point[] = [
                fm.clash,
                fm.radiant.tower,
                fm.dire.tower,
                fm.radiant.heart,
                fm.dire.heart,
            ];
            for (const pt of fowPoints) {
                const pos = fieldPoint("fortress", pt);
                for (const team of [DotaTeam.GOODGUYS, DotaTeam.BADGUYS]) {
                    this.views.push({
                        team,
                        viewer: AddFOWViewer(team, pos, FORTRESS_FOW_RADIUS, 99999, false),
                    });
                }
            }
            const fc = this.host.getFortressSettings();
            this.pendingOurHp = fc.ourHeartHp;
            this.pendingEnemyHp = fc.enemyHeartHp;
            this.progress.ourHeartHp = fc.ourHeartHp;
            this.progress.ourHeartMaxHp = fc.ourHeartHp;
            this.progress.enemyHeartHp = fc.enemyHeartHp;
            this.progress.enemyHeartMaxHp = fc.enemyHeartHp;

            for (const wing of WINGS) {
                for (const kind of STRUCTURES) this.build(wing, kind, fc);
            }
        } else {
            const map = MAP[stage];
            const center = Vector(map.offset, 0, map.commander[2]);
            const radius = math.ceil(math.sqrt(map.width * map.width + map.height * map.height) / 2);
            for (const team of [DotaTeam.GOODGUYS, DotaTeam.BADGUYS]) {
                this.views.push({ team, viewer: AddFOWViewer(team, center, radius, 99999, false) });
            }
        }
    }

    private spawn(
        unitKey: string,
        position: Vector,
        hull: number,
        team: DotaTeam,
        building?: SlStructure,
        wing?: SlWing,
    ): FieldActor {
        const unit = CreateUnitByName("npc_sl_" + unitKey, position, !building, undefined, undefined, team);
        const id = unit.entindex();
        resetUnitSoA(id);
        const actor: FieldActor = { unit, building, wing, delta: 0 };
        UnitStateSoA.field[id] = actor;
        unit.SetUnitCanRespawn(false);
        unit.SetHullRadius(hull);
        unit.SetIdleAcquire(false);
        return actor;
    }

    private build(wing: SlWing, kind: SlStructure, fc: SlFortressSettings): void {
        const at = fieldPoint("fortress", MAP.fortress[wing][kind]);
        const team = wing === "radiant" ? DotaTeam.GOODGUYS : DotaTeam.BADGUYS;
        const actor = this.spawn(wing + "_" + kind, at, RULES.unit[kind].hull, team, kind, wing);
        const unit = actor.unit;
        this.fort[wing][kind] = unit;
        const art = structureArt(wing, kind);
        unit.SetAngles(0, art.yaw, 0);

        if (kind === "tower") {
            actor.shots = {};
            unit.ResetSequence("idle_multi_aim");
            unit.AddNewModifier(unit, undefined, FORTRESS_MODIFIER_NAMES.towerWard, {});
            return;
        }

        // Heart: dynamic configurable HP, 0 regen, permanent Client+Server Heart Ward, leveled sl_fortress_bolt
        const heartHp = wing === "radiant" ? fc.ourHeartHp : fc.enemyHeartHp;
        unit.SetBaseMaxHealth(heartHp);
        unit.SetMaxHealth(heartHp);
        unit.SetHealth(heartHp);
        unit.SetBaseHealthRegen(0);
        unit.AddNewModifier(unit, undefined, FORTRESS_MODIFIER_NAMES.heartWard, {});

        const boltAb = unit.FindAbilityByName("sl_fortress_bolt");
        if (boltAb && !boltAb.IsNull()) {
            const [ok, lvl] = pcall(() => boltAb.GetLevel());
            if (ok && typeof lvl === "number" && lvl < 1) {
                boltAb.SetLevel(1);
            }
        }

        const fx = ParticleManager.CreateParticle(art.ambient, ParticleAttachment.ABSORIGIN_FOLLOW, unit);
        actor.ambient = fx;
        for (const [cp, attachment] of HEART_POINTS) {
            ParticleManager.SetParticleControlEnt(fx, cp, unit, ParticleAttachment.POINT_FOLLOW, attachment, at, true);
        }
    }

    public start(now: number, seed: number): void {
        this.started = now;
        this.active = true;
        this.ending = false;
        this.tier = -1;
        this.inFlightOurDamage = 0;
        this.commander.SetIdleAcquire(true);

        if (this.stage === "fortress") {
            const fc = this.host.getFortressSettings();
            this.pendingOurHp = fc.ourHeartHp;
            this.pendingEnemyHp = fc.enemyHeartHp;
            for (const wing of WINGS) {
                const tower = this.fort[wing].tower;
                if (tower && !tower.IsNull()) {
                    tower.SetIdleAcquire(true);
                }
            }
        } else {
            this.packRng = new SeededRng(deriveSubSeed(seed, RULES.lair.seed_salt));
            this.atDeadline("SlLastStand", RULES.lair.duration, () => this.finish(true, "survived"));
        }
        this.wave();
    }

    private atDeadline(key: string, elapsed: number, fn: () => void): void {
        const generation = this.run;
        const end = this.started + elapsed;
        const next = () => {
            if (!this.active || this.ending || this.run !== generation) return undefined;
            const remaining = end - GameRules.GetGameTime();
            if (remaining > 0.005) return math.max(0.01, remaining);
            fn();
            return undefined;
        };
        GameRules.GetGameModeEntity().SetContextThink(key, next, math.max(0.01, end - GameRules.GetGameTime()));
    }

    /** Single authoritative wave think key ("SlWave"): atomically replaces any pending fallback or full-clear timer. */
    private scheduleWaveIn(delaySec: number): void {
        if (!this.active || this.ending) return;
        const generation = this.run;
        const targetAt = GameRules.GetGameTime() + math.max(0.01, delaySec);
        GameRules.GetGameModeEntity().SetContextThink(
            "SlWave",
            () => {
                if (!this.active || this.ending || this.run !== generation) return undefined;
                const remaining = targetAt - GameRules.GetGameTime();
                if (remaining > 0.005) return math.max(0.01, remaining);
                this.wave();
                return undefined;
            },
            math.max(0.01, delaySec),
        );
    }

    public allowOrder(event: ExecuteOrderFilterEvent): boolean {
        const type = event.order_type;
        if (type === UnitOrder.MOVE_TO_POSITION || (this.active && type === UnitOrder.ATTACK_MOVE)) {
            const map = MAP[this.stage];
            const x = event.position_x;
            const y = event.position_y;
            const margin = this.commander.GetHullRadius();
            if (
                typeof x !== "number" ||
                typeof y !== "number" ||
                !(math.abs(x - map.offset) <= map.width / 2 - margin && math.abs(y) <= map.height / 2 - margin)
            ) {
                return false;
            }
            return true;
        }

        if (this.active && this.stage === "fortress" && type === UnitOrder.MOVE_TO_TARGET) {
            const actor = UnitStateSoA.field[event.entindex_target];
            if (actor && !actor.dead && !actor.building && actor.creepSide === "ally") {
                // In-place order rewrite guarantees 1-click right-click 100%-HP deny under default Dota settings.
                event.order_type = UnitOrder.ATTACK_TARGET;
                event.queue = 0;
                return true;
            }
            return false;
        }

        if (this.active && type === UnitOrder.ATTACK_TARGET) {
            const actor = UnitStateSoA.field[event.entindex_target];
            if (!actor || actor.dead) return false;
            if (actor.building === "heart" || actor.building === "tower") return false;
            return true;
        }

        return type === UnitOrder.STOP || type === UnitOrder.HOLD_POSITION;
    }

    private setThreat(unit: CDOTA_BaseNPC, role: Monster, wave: Wave): void {
        const cfg = RULES.unit[role];
        const damage = math.max(1, math.floor(cfg.damage * wave.damage));
        unit.SetBaseDamageMin(damage);
        unit.SetBaseDamageMax(damage);
        unit.SetBaseMoveSpeed(math.max(1, math.floor(cfg.speed * wave.speed)));
        unit.SetBaseAttackTime(cfg.interval / wave.speed);
    }

    private spawnLairMonster(role: Monster, at: Vector, wave: Wave): void {
        const cfg = RULES.unit[role];
        const actor = this.spawn(role, at, cfg.hull, DotaTeam.BADGUYS);
        if ("projectile_speed" in cfg) actor.shots = {};
        const unit = actor.unit;
        const hp = math.max(1, math.floor(cfg.hp * wave.life));
        actor.monster = role;
        unit.SetBaseMaxHealth(hp);
        unit.SetMaxHealth(hp);
        unit.SetHealth(hp);
        this.setThreat(unit, role, wave);
        this.alive.lair++;
        unit.SetIdleAcquire(true);
        unit.SetForceAttackTarget(this.commander);
        unit.MoveToTargetToAttack(this.commander);
    }

    private spawnFortressCreep(
        difficulty: SlFortressDifficulty,
        wing: SlWing,
        role: SlCreepRole,
        at: Vector,
    ): void {
        const creepSide: SlFieldSide = wing === "radiant" ? "ally" : "enemy";
        const team = wing === "radiant" ? DotaTeam.GOODGUYS : DotaTeam.BADGUYS;
        const hull = role === "ranged" ? RULES.unit.ranged.hull : RULES.unit.melee.hull;
        const key = "fortress_" + difficulty + "_" + wing + "_" + role;
        const actor = this.spawn(key, at, hull, team, undefined, wing);
        actor.creepRole = role;
        actor.creepSide = creepSide;
        actor.retainUntilCleanup = true;
        if (role === "ranged") {
            actor.shots = {};
        }

        const unit = actor.unit;
        if (creepSide === "ally") {
            unit.AddNewModifier(unit, undefined, FORTRESS_MODIFIER_NAMES.allyDeniable, {});
        }
        const hasteDur =
            wing === "radiant" ? RULES.fortress.radiant_spawn_haste_sec : RULES.fortress.dire_spawn_haste_sec;
        if (hasteDur > 0) {
            const hasteMod = unit.AddNewModifier(unit, undefined, FORTRESS_MODIFIER_NAMES.spawnHaste, {
                duration: hasteDur,
            });
            if (hasteMod && !hasteMod.IsNull()) {
                hasteMod.SetStackCount(RULES.fortress.spawn_haste_ms);
            }
        }

        this.alive[creepSide]++;
        unit.SetIdleAcquire(true);

        // Two-leg ATTACK_MOVE: river clash center -> opposing Carnival T1 tower.
        const clashPos = fieldPoint("fortress", MAP.fortress.clash);
        const enemyTowerWing: SlWing = wing === "radiant" ? "dire" : "radiant";
        const enemyTowerPos = fieldPoint("fortress", MAP.fortress[enemyTowerWing].tower);
        const uid = unit.entindex();
        this.host.issueInternalOrder(() => {
            ExecuteOrderFromTable({
                UnitIndex: uid,
                OrderType: UnitOrder.ATTACK_MOVE,
                Position: clashPos,
                Queue: false,
            });
            ExecuteOrderFromTable({
                UnitIndex: uid,
                OrderType: UnitOrder.ATTACK_MOVE,
                Position: enemyTowerPos,
                Queue: true,
            });
        });
    }

    private sweepExpiredDeadCreepSoA(now: number): void {
        for (const [id, diedAt] of pairs(this.deadAtByEnt)) {
            if (diedAt !== undefined && now - diedAt >= DEAD_SOA_RETENTION_SEC) {
                this.deadAtByEnt[id] = undefined;
                const actor = UnitStateSoA.field[id];
                if (actor && actor.dead && !actor.building) {
                    resetUnitSoA(id);
                }
            }
        }
    }

    private wave(): void {
        if (!this.active || this.ending) return;
        const now = GameRules.GetGameTime();
        const elapsed = now - this.started;

        if (this.stage === "fortress") {
            this.sweepExpiredDeadCreepSoA(now);
            const fc = this.host.getFortressSettings();
            const diffCfg = RULES.fortress[fc.difficulty];
            const maxSide = RULES.fortress.max_alive_per_side;
            const spacing = RULES.fortress.spacing;
            const before = this.alive.ally + this.alive.enemy;

            // Perpendicular to the SW->NE midlane axis so melee ranks spawn cleanly abreast.
            const perpX = -0.57;
            const perpY = 0.82;

            for (const wing of WINGS) {
                const creepSide: SlFieldSide = wing === "radiant" ? "ally" : "enemy";
                const meleeOrigin = fieldPoint("fortress", MAP.fortress[wing].melee_spawn);
                const rangedOrigin = fieldPoint("fortress", MAP.fortress[wing].ranged_spawn);

                const frontRoles: SlCreepRole[] = [];
                for (let i = 0; i < diffCfg.melee_count; i++) frontRoles.push("melee");
                for (let i = 0; i < diffCfg.flagbearer_count; i++) frontRoles.push("flagbearer");

                for (let i = 0; i < frontRoles.length && this.alive[creepSide] < maxSide; i++) {
                    const lateral = (i - (frontRoles.length - 1) / 2) * spacing;
                    const pos = Vector(
                        meleeOrigin.x + perpX * lateral,
                        meleeOrigin.y + perpY * lateral,
                        meleeOrigin.z,
                    );
                    this.spawnFortressCreep(fc.difficulty, wing, frontRoles[i], pos);
                }

                for (let i = 0; i < diffCfg.ranged_count && this.alive[creepSide] < maxSide; i++) {
                    const lateral = (i - (diffCfg.ranged_count - 1) / 2) * spacing;
                    const pos = Vector(
                        rangedOrigin.x + perpX * lateral,
                        rangedOrigin.y + perpY * lateral,
                        rangedOrigin.z,
                    );
                    this.spawnFortressCreep(fc.difficulty, wing, "ranged", pos);
                }
            }

            this.progress.aliveAllies = this.alive.ally;
            this.progress.aliveEnemies = this.alive.enemy;
            if (this.alive.ally + this.alive.enemy > before) {
                this.progress.wave++;
                this.host.fieldChanged();
            }
            this.scheduleWaveIn(fc.fallbackWaveSec);
            return;
        }

        // Stage 3 · Lair
        const cfg = RULES.lair;
        if (elapsed >= cfg.duration) return;
        const before = this.alive.lair;
        let index = 0;
        while (index + 1 < cfg.waves.length && elapsed >= cfg.waves[index + 1].at) index++;
        const wave = cfg.waves[index];
        if (index !== this.tier) {
            this.tier = index;
            for (const [, actor] of pairs(UnitStateSoA.field)) {
                if (actor?.monster && !actor.dead && !actor.unit.IsNull()) {
                    this.setThreat(actor.unit, actor.monster, wave);
                }
            }
        }
        const entrances = MAP.lair.spawns;
        const startGate = this.packRng.nextInt(0, entrances.length - 1);
        for (let i = 0; i < wave.pack.length && this.alive.lair < wave.limit; i++) {
            const gate = (startGate + math.floor((i * entrances.length) / wave.pack.length)) % entrances.length;
            this.spawnLairMonster(wave.pack[i], fieldPoint("lair", entrances[gate]), wave);
        }
        if (this.alive.lair > before) {
            this.progress.wave++;
            this.host.fieldChanged();
        }
        const nextElapsed = math.min(elapsed + wave.interval, cfg.waves[index + 1]?.at ?? cfg.duration);
        if (nextElapsed < cfg.duration) {
            this.scheduleWaveIn(math.max(0.05, nextElapsed - elapsed));
        }
    }

    private isPlayerAttributed(attackerIdx: EntityIndex | undefined): boolean {
        if (attackerIdx === undefined || attackerIdx < 0) return false;
        if (attackerIdx === this.commander.entindex()) return true;
        if (UnitStateSoA.field[attackerIdx] !== undefined) return false;
        const ent = EntIndexToHScript(attackerIdx) as CDOTA_BaseNPC | undefined;
        if (!ent || ent.IsNull()) return false;
        if (ent.GetOwner() === this.commander) return true;
        const [ok, pid] = pcall(() => ent.GetPlayerOwnerID());
        if (ok && pid === 0) return true;
        return false;
    }

    private recordEvent(kind: string): void {
        this.progress.lastEvent = kind;
        this.progress.lastEventSeq++;
    }

    private syncOurHeartVisualHp(maxHp: number): void {
        const visibleHp = math.max(1, math.min(maxHp, math.floor(this.pendingOurHp + this.inFlightOurDamage)));
        const ourHeart = this.fort.radiant.heart;
        if (ourHeart && !ourHeart.IsNull() && ourHeart.IsAlive()) {
            ourHeart.SetHealth(visibleHp);
        }
        this.progress.ourHeartHp = visibleHp;
    }

    private spawnStreakFeedback(
        victim: CDOTA_BaseNPC,
        deadPos: Vector,
        streak: number,
        tier: 0 | 1 | 2 | 3,
        fc: SlFortressSettings,
    ): void {
        const overheadPos = Vector(deadPos.x, deadPos.y, deadPos.z + 150);
        const digits = streak < 10 ? 1 : 2;
        const streakRgb =
            tier === 0
                ? Vector(245, 245, 245)
                : tier === 1
                  ? Vector(120, 225, 255)
                  : tier === 2
                    ? Vector(255, 215, 105)
                    : Vector(255, 115, 78);
        const streakFx = ParticleManager.CreateParticle(
            SL_FORTRESS_VFX.streak,
            ParticleAttachment.OVERHEAD_FOLLOW,
            victim,
        );
        ParticleManager.SetParticleControl(streakFx, 0, overheadPos);
        ParticleManager.SetParticleControl(streakFx, 1, Vector(0, math.min(99, streak), 0));
        ParticleManager.SetParticleControl(streakFx, 2, Vector(digits, 0, 0));
        ParticleManager.SetParticleControl(streakFx, 15, streakRgb);
        ParticleManager.SetParticleControl(streakFx, 16, Vector(1, 0, 0));
        ParticleManager.ReleaseParticleIndex(streakFx);

        // Tier callout & exact-threshold announcer stings (never spam on every subsequent kill).
        if (streak === fc.streakT1 || streak === fc.streakT2 || streak === fc.streakT3) {
            const msgIdx = tier === 1 ? 2 : tier === 2 ? 3 : 4;
            const size = tier === 1 ? 70 : tier === 2 ? 85 : 100;
            const msgFx = ParticleManager.CreateParticle(
                SL_FORTRESS_VFX.message,
                ParticleAttachment.OVERHEAD_FOLLOW,
                victim,
            );
            ParticleManager.SetParticleControl(msgFx, 0, overheadPos);
            ParticleManager.SetParticleControl(msgFx, 1, Vector(msgIdx, size, 0));
            ParticleManager.SetParticleControl(msgFx, 15, streakRgb);
            ParticleManager.SetParticleControl(msgFx, 16, Vector(1, 0, 0));
            ParticleManager.ReleaseParticleIndex(msgFx);
        }

        if (this.host.isVoiceEnabled()) {
            if (streak === fc.streakT1) {
                EmitAnnouncerSound("announcer_killing_spree_announcer_kill_spree_01");
            } else if (streak === fc.streakT2) {
                EmitAnnouncerSound("announcer_killing_spree_announcer_kill_dominate_01");
            } else if (streak === fc.streakT3) {
                EmitAnnouncerSound("announcer_killing_spree_announcer_kill_mega_01");
            } else if (streak === fc.streakT3 + 3) {
                EmitAnnouncerSound("announcer_killing_spree_announcer_kill_unstop_01");
            } else if (streak === fc.streakT3 + 6) {
                EmitAnnouncerSound("announcer_killing_spree_announcer_kill_godlike_01");
            }
        }
    }

    private launchHeartBolt(
        targetWing: SlWing,
        deadPos: Vector,
        damage: number,
        effectName: string,
        lethal: boolean,
    ): void {
        const targetHeart = this.fort[targetWing].heart;
        const casterWing: SlWing = targetWing === "dire" ? "radiant" : "dire";
        const casterHeart = this.fort[casterWing].heart;
        const boltAbility =
            casterHeart && !casterHeart.IsNull() ? casterHeart.FindAbilityByName("sl_fortress_bolt") : undefined;

        if (
            !targetHeart ||
            targetHeart.IsNull() ||
            !targetHeart.IsAlive() ||
            !casterHeart ||
            casterHeart.IsNull() ||
            !boltAbility ||
            boltAbility.IsNull()
        ) {
            this.applyHeartBoltImpact(targetWing, damage, lethal);
            return;
        }

        ProjectileManager.CreateTrackingProjectile({
            Target: targetHeart,
            Source: casterHeart,
            Ability: boltAbility,
            EffectName: effectName,
            iMoveSpeed: RULES.fortress.projectile_speed,
            vSourceLoc: Vector(deadPos.x, deadPos.y, deadPos.z + 72),
            bDodgeable: false,
            bProvidesVision: false,
            bVisibleToEnemies: true,
            ExtraData: {
                epoch: this.host.getEpoch(),
                run: this.run,
                targetWing,
                damage,
                lethal: lethal ? 1 : 0,
            },
        });
    }

    public onBoltHit(
        _target: CDOTA_BaseNPC | undefined,
        _location: Vector,
        extraData: Record<string, unknown> | undefined,
    ): void {
        if (!this.active || this.stage !== "fortress" || extraData === undefined) {
            return;
        }
        const evEpoch = tonumber(extraData.epoch);
        const evRun = tonumber(extraData.run);
        if (evEpoch !== this.host.getEpoch() || evRun !== this.run) {
            return;
        }
        const targetWing = extraData.targetWing;
        if (targetWing !== "radiant" && targetWing !== "dire") {
            return;
        }
        const damage = tonumber(extraData.damage) ?? 0;
        const lethal = tonumber(extraData.lethal) === 1;
        this.applyHeartBoltImpact(targetWing, damage, lethal);
    }

    private applyHeartBoltImpact(targetWing: SlWing, damage: number, lethal: boolean): void {
        const fc = this.host.getFortressSettings();
        if (targetWing === "radiant") {
            // Decrement inFlightOurDamage BEFORE updating visual Heart HP so Flagbearer heals stay exact.
            this.inFlightOurDamage = math.max(0, this.inFlightOurDamage - damage);
            if (lethal) {
                this.progress.ourHeartHp = 0;
                this.demolishAndFinishHeart("radiant", false, "no_rewards");
                return;
            }
            this.syncOurHeartVisualHp(fc.ourHeartHp);
            this.host.fieldChanged();
            return;
        }

        if (lethal) {
            this.progress.enemyHeartHp = 0;
            this.demolishAndFinishHeart("dire", true, "heart");
            return;
        }

        const enemyHeart = this.fort.dire.heart;
        if (enemyHeart && !enemyHeart.IsNull() && enemyHeart.IsAlive()) {
            const nextHp = math.max(1, math.floor(enemyHeart.GetHealth() - damage));
            enemyHeart.SetHealth(nextHp);
            this.progress.enemyHeartHp = nextHp;
        }
        this.host.fieldChanged();
    }

    private demolishAndFinishHeart(wing: SlWing, win: boolean, reason: string): void {
        const now = GameRules.GetGameTime();
        const heart = this.fort[wing].heart;
        const heartPos =
            heart && !heart.IsNull() ? heart.GetAbsOrigin() : fieldPoint("fortress", MAP.fortress[wing].heart);
        const heartActor = heart && !heart.IsNull() ? UnitStateSoA.field[heart.entindex()] : undefined;

        // Flip active=false BEFORE ForceKill so nested entity_killed never re-enters or double-demolishes.
        this.active = false;
        this.ending = true;

        if (heart && !heart.IsNull() && heartActor) {
            this.fort[wing].heart = undefined;
            heartActor.dead = true;
            extinguish(heartActor);
            this.debris.push(demolish(heartActor, wing, "heart"));
            heart.RemoveModifierByName(FORTRESS_MODIFIER_NAMES.heartWard);
            heart.RemoveModifierByName("modifier_invulnerable");
            heart.ForceKill(false);
            resetUnitSoA(heart.entindex());
        }

        this.host.panCameraTo(heartPos, 0.55);
        this.stop(false);
        this.host.finishField(win, reason, now);
    }

    public killed(idx: number, attackerIdx?: EntityIndex, _inflictorIdx?: EntityIndex): void {
        if (!this.active || this.ending) return;
        if (idx === this.commander.entindex()) {
            if (this.stage === "lair") {
                const survived = GameRules.GetGameTime() >= this.started + RULES.lair.duration;
                this.finish(survived, survived ? "survived" : "death");
            } else {
                this.finish(false, "no_rewards");
            }
            return;
        }
        const actor = UnitStateSoA.field[idx];
        if (!actor || actor.dead || actor.building) return;
        actor.dead = true;
        extinguish(actor);

        if (this.stage === "lair") {
            this.alive.lair = math.max(0, this.alive.lair - 1);
            this.progress.kills++;
            if (!actor.shots || next(actor.shots)[0] === undefined) resetUnitSoA(idx);
            this.host.fieldChanged();
            return;
        }

        // Stage 2 · Fortress lane creep death — single source of truth for LH / Deny / Push / Miss.
        this.deadAtByEnt[idx] = GameRules.GetGameTime();
        const isAlly = actor.creepSide === "ally";
        const isFlagbearer = actor.creepRole === "flagbearer";
        if (isAlly) {
            this.alive.ally = math.max(0, this.alive.ally - 1);
        } else {
            this.alive.enemy = math.max(0, this.alive.enemy - 1);
        }
        this.progress.aliveAllies = this.alive.ally;
        this.progress.aliveEnemies = this.alive.enemy;

        const deadPos = actor.unit.IsNull() ? fieldPoint("fortress", MAP.fortress.clash) : actor.unit.GetAbsOrigin();
        const fc = this.host.getFortressSettings();
        const diffCfg = RULES.fortress[fc.difficulty];
        const playerKill = this.isPlayerAttributed(attackerIdx);
        const attackerActor = attackerIdx !== undefined ? UnitStateSoA.field[attackerIdx] : undefined;
        const direTowerKill =
            attackerActor !== undefined && attackerActor.building === "tower" && attackerActor.wing === "dire";

        if (playerKill) {
            this.progress.kills++;
            this.progress.streak++;
            if (this.progress.streak > this.progress.bestStreak) {
                this.progress.bestStreak = this.progress.streak;
            }
            if (isAlly) {
                this.progress.denies++;
                if (!actor.unit.IsNull()) {
                    SendOverheadEventMessage(undefined, OverheadAlert.DENY, actor.unit, 0, undefined);
                }
            } else {
                this.progress.lastHits++;
                const p0 = PlayerResource.GetPlayer(0);
                if (p0 && !p0.IsNull()) {
                    EmitSoundOnClient("General.Coins", p0);
                }
            }

            const s = this.progress.streak;
            let tier: 0 | 1 | 2 | 3 = 0;
            let boltDmg = 0;
            if (s >= fc.streakT3) {
                tier = 3;
                boltDmg = fc.tierDmg3;
            } else if (s >= fc.streakT2) {
                tier = 2;
                boltDmg = fc.tierDmg2;
            } else if (s >= fc.streakT1) {
                tier = 1;
                boltDmg = fc.tierDmg1;
            }
            this.progress.tier = tier;

            if (!actor.unit.IsNull()) {
                this.spawnStreakFeedback(actor.unit, deadPos, s, tier, fc);
            }

            let healed = false;
            if (isFlagbearer && fc.difficulty === "mega") {
                if (tier >= 1) {
                    boltDmg += diffCfg.flagbearer_bonus_bolt;
                }
                const heal = diffCfg.flagbearer_heal_our_heart;
                if (heal > 0 && this.pendingOurHp > 0) {
                    this.pendingOurHp = math.min(fc.ourHeartHp, this.pendingOurHp + heal);
                    this.syncOurHeartVisualHp(fc.ourHeartHp);
                    healed = true;
                }
            }

            if (boltDmg > 0) {
                this.pendingEnemyHp = math.max(0, this.pendingEnemyHp - boltDmg);
                const lethal = this.pendingEnemyHp <= 0;
                if (lethal) {
                    this.ending = true;
                    GameRules.GetGameModeEntity().SetContextThink("SlWave", undefined, -1);
                }
                const effect =
                    tier === 1
                        ? SL_FORTRESS_VFX.tier1Bolt
                        : tier === 2
                          ? SL_FORTRESS_VFX.tier2Bolt
                          : SL_FORTRESS_VFX.tier3Bolt;
                this.launchHeartBolt("dire", deadPos, boltDmg, effect, lethal);
                this.recordEvent(healed ? "heal" : "bolt");
            } else {
                this.recordEvent(healed ? "heal" : isAlly ? "deny" : "lh");
            }
        } else if (isAlly && direTowerKill && this.alive.enemy === 0) {
            // Anti-wave-drag Push-Reaper: neutral ONLY when all enemy lane creeps are dead.
            this.progress.pushConsumed++;
            this.recordEvent("push");
        } else {
            // Missed last-hit or missed deny: reset streak to 0 and fire crimson Crack Bolt to Our Heart.
            this.progress.misses++;
            this.progress.streak = 0;
            this.progress.tier = 0;
            const penalty =
                isFlagbearer && fc.difficulty === "mega"
                    ? fc.missPenalty === diffCfg.miss_penalty
                        ? diffCfg.flagbearer_miss_penalty
                        : fc.missPenalty * 2
                    : fc.missPenalty;
            if (penalty > 0) {
                this.pendingOurHp = math.max(0, this.pendingOurHp - penalty);
                this.inFlightOurDamage += penalty;
                const lethal = this.pendingOurHp <= 0;
                if (lethal) {
                    this.ending = true;
                    GameRules.GetGameModeEntity().SetContextThink("SlWave", undefined, -1);
                }
                this.launchHeartBolt("radiant", deadPos, penalty, SL_FORTRESS_VFX.missBolt, lethal);
            }
            this.recordEvent("miss");
        }

        // Dynamic wave chaining: immediately replace fallback timer with 0.4s full-clear delay.
        if (!this.ending && this.alive.ally === 0 && this.alive.enemy === 0) {
            this.scheduleWaveIn(RULES.fortress.full_clear_delay_sec);
        }

        this.host.fieldChanged();
    }

    private finish(win: boolean, reason: string): void {
        const now = reason === "survived" ? this.started + RULES.lair.duration : GameRules.GetGameTime();
        this.stop(false);
        this.host.finishField(win, reason, now);
    }

    /** Invalidate pending callbacks before ForceKill emits nested death events.
     * Living structures stay visible during RESULT; leaving strips all wards before ForceKill. */
    public stop(leaving: boolean): void {
        this.run++;
        this.active = false;
        this.ending = false;
        this.inFlightOurDamage = 0;
        this.deadAtByEnt = {};

        if (leaving) {
            for (const fx of this.debris) {
                ParticleManager.DestroyParticle(fx, true);
                ParticleManager.ReleaseParticleIndex(fx);
            }
            this.debris = [];
            for (const v of this.views) RemoveFOWViewer(v.team, v.viewer);
            this.views = [];
        }

        const mode = GameRules.GetGameModeEntity();
        for (const key of ["SlLastStand", "SlWave"]) {
            mode.SetContextThink(key, undefined, -1);
        }

        for (const [id, actor] of pairs(UnitStateSoA.field)) {
            if (!actor) continue;
            if (actor.dead || actor.unit.IsNull()) {
                extinguish(actor);
                resetUnitSoA(id);
                continue;
            }
            const u = actor.unit;
            u.SetIdleAcquire(false);
            if (!actor.building) u.SetForceAttackTarget(undefined);
            u.Stop();
            if (leaving || !actor.building) {
                extinguish(actor);
                const idx = u.entindex();
                acquireNoDraw(u, "reset");
                u.RemoveModifierByName("modifier_invulnerable");
                u.RemoveModifierByName(FORTRESS_MODIFIER_NAMES.towerWard);
                u.RemoveModifierByName(FORTRESS_MODIFIER_NAMES.heartWard);
                u.ForceKill(false);
                resetUnitSoA(idx);
            }
        }
        this.alive = { ally: 0, enemy: 0, lair: 0 };
        if (leaving) {
            this.fort = { radiant: {}, dire: {} };
        }
    }
}
