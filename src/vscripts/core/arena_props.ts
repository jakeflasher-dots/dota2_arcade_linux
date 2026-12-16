/**
 * Slim Home Tavern `(0, 0, 128)` + Single Startup-Mounted Combat Arena (`ot_biome_11` at `(+10880, 0)`).
 * Mounts once via `DOTA_SpawnMapAtPosition` — NEVER calls `UnloadSpawnGroupByHandle`.
 */

import { reloadable } from "../lib/tstl-utils";

declare function DOTA_SpawnMapAtPosition(
    this: void,
    mapName: string,
    vLocation: Vector,
    bDeferCompletion: boolean,
    fnOnReadyToLaunch: (this: void, handle: number) => void,
    fnOnSpawnComplete: (this: void, handle: number) => void,
    hContext: undefined,
): number;
declare function ManuallyTriggerSpawnGroupCompletion(this: void, handle: number): void;

export const HOME_CAMERA_DIST = 1200;
export const HOME_CAM_OFFSET_Y = -240;

export const ARENA_MAP_NAME = "ot_biome_11";
export const ARENA_ORIGIN_X = 10880;
export const ARENA_ORIGIN_Y = 0;
export const ARENA_PLAYABLE_Z = 128;
/** Small-grid CHC combat pad half-extent centered on `(+10880, 0, 128)`. */
export const ARENA_COMBAT_HALF_EXTENT = 1200;
/** Full mounted submap walkable/order clamp half-extent. */
export const ARENA_MAP_ORDER_CLAMP_HALF = 4608;

@reloadable
export class ArenaPropsManager {
    private homeOriginCache?: Vector;
    private homeAnchorResolved = false;
    private arenaOriginCache?: Vector;
    private arenaMounted = false;
    private arenaMounting = false;
    private mountSeq = 0;
    private mountedGroupHandle?: number;
    private readonly readyCallbacks: (() => void)[] = [];
    private readonly fowViewers: { team: DotaTeam; id: ViewerID }[] = [];

    public GetHomeOrigin(): Vector {
        if (this.homeOriginCache !== undefined && this.homeAnchorResolved) {
            return this.homeOriginCache;
        }
        let hx = 0;
        let hy = 0;
        let hz = 128;
        if (Entities !== undefined) {
            const anchor = Entities.FindByName(undefined, "ot_home_origin");
            if (anchor !== undefined && !anchor.IsNull()) {
                const pos = anchor.GetAbsOrigin();
                hx = pos.x;
                hy = pos.y;
                hz = pos.z;
                this.homeAnchorResolved = true;
            } else if (GameRules !== undefined && GameRules.State_Get() >= GameState.CUSTOM_GAME_SETUP) {
                this.homeAnchorResolved = true;
            }
        }
        this.homeOriginCache = Vector(hx, hy, hz);
        return this.homeOriginCache;
    }

    public GetCommanderFrontlinePos(): Vector {
        const home = this.GetHomeOrigin();
        return Vector(home.x - 550, home.y - 264, home.z + 2);
    }

    public GetArenaOrigin(): Vector {
        if (this.arenaOriginCache !== undefined) {
            return this.arenaOriginCache;
        }
        let ax = ARENA_ORIGIN_X;
        let ay = ARENA_ORIGIN_Y;
        let az = ARENA_PLAYABLE_Z;
        if (this.arenaMounted && Entities !== undefined) {
            const anchor = Entities.FindByName(undefined, "ot_arena_origin_11");
            if (anchor !== undefined && !anchor.IsNull()) {
                const pos = anchor.GetAbsOrigin();
                ax = pos.x;
                ay = pos.y;
                az = pos.z;
            }
        }
        const origin = Vector(ax, ay, az);
        if (this.arenaMounted) {
            this.arenaOriginCache = origin;
        }
        return origin;
    }

    public GetArenaHalfExtent(): number {
        return ARENA_COMBAT_HALF_EXTENT;
    }

    public GetArenaOrderClamp(): { halfX: number; halfY: number } {
        return { halfX: ARENA_MAP_ORDER_CLAMP_HALF, halfY: ARENA_MAP_ORDER_CLAMP_HALF };
    }

    public GetBattlegroundOrigin(): Vector {
        return this.GetArenaOrigin();
    }

    public GetBattlegroundCommanderPos(): Vector {
        const org = this.GetArenaOrigin();
        return this.resolveGroundPos(org.x - 420, org.y, org.z);
    }

    public GetBattlegroundEnemyPos(): Vector {
        const org = this.GetArenaOrigin();
        return this.resolveGroundPos(org.x + 420, org.y, org.z);
    }

    public IsArenaMounted(): boolean {
        return this.arenaMounted;
    }

    public PrewarmArena(): void {
        if (this.arenaMounted || this.arenaMounting) return;
        const launchMount = (): void => {
            this.EnsureArenaLoaded(() => {});
        };
        if (GameRules !== undefined && GameRules.State_Get() < GameState.CUSTOM_GAME_SETUP) {
            const gmEnt = GameRules.GetGameModeEntity();
            if (gmEnt !== undefined && !gmEnt.IsNull()) {
                gmEnt.SetContextThink(
                    "ot_prewarm_single_arena",
                    () => {
                        if (GameRules.State_Get() < GameState.CUSTOM_GAME_SETUP) {
                            return 0.1;
                        }
                        launchMount();
                        return undefined;
                    },
                    0.1,
                );
                return;
            }
        }
        launchMount();
    }

    public EnsureArenaLoaded(onReady: () => void): void {
        if (this.arenaMounted || DOTA_SpawnMapAtPosition === undefined) {
            this.arenaMounted = true;
            onReady();
            return;
        }
        this.readyCallbacks.push(onReady);
        if (this.arenaMounting) return;

        this.arenaMounting = true;
        const token = ++this.mountSeq;
        let completed = false;
        let pendingHandle: number | undefined;

        const deliverCallbacks = (): void => {
            if (token !== this.mountSeq) return;
            this.arenaMounting = false;
            const cbs = this.readyCallbacks.slice();
            this.readyCallbacks.length = 0;
            for (let i = 0; i < cbs.length; i++) {
                cbs[i]();
            }
        };

        const finishMount = (hSpawn: number | undefined, timedOut: boolean): void => {
            if (completed || token !== this.mountSeq) return;
            completed = true;
            const resolvedHandle =
                hSpawn !== undefined && hSpawn !== 0
                    ? hSpawn
                    : pendingHandle !== undefined && pendingHandle !== 0
                      ? pendingHandle
                      : undefined;
            if (!timedOut && resolvedHandle !== undefined) {
                this.mountedGroupHandle = resolvedHandle;
                this.arenaMounted = true;
                this.arenaOriginCache = undefined;
                this.GetArenaOrigin();
                print(
                    string.format(
                        "[OT_ARENA] Mounted %s at (%d, %d, 0) handle=%s",
                        ARENA_MAP_NAME,
                        ARENA_ORIGIN_X,
                        ARENA_ORIGIN_Y,
                        tostring(resolvedHandle),
                    ),
                );
            } else {
                print(string.format("[OT_ARENA] ERROR mounting %s (timedOut=%s)", ARENA_MAP_NAME, tostring(timedOut)));
            }

            if (!timedOut && GameRules !== undefined) {
                const gmEnt = GameRules.GetGameModeEntity();
                if (gmEnt !== undefined && !gmEnt.IsNull()) {
                    gmEnt.SetContextThink(
                        `ot_arena_mount_settle_${token}`,
                        () => {
                            deliverCallbacks();
                            return undefined;
                        },
                        0.03,
                    );
                    return;
                }
            }
            deliverCallbacks();
        };

        const reqHandle = DOTA_SpawnMapAtPosition(
            ARENA_MAP_NAME,
            Vector(ARENA_ORIGIN_X, ARENA_ORIGIN_Y, 0),
            true,
            (hReady: number) => {
                if (token !== this.mountSeq) return;
                if (ManuallyTriggerSpawnGroupCompletion !== undefined) {
                    ManuallyTriggerSpawnGroupCompletion(hReady);
                }
            },
            (hDone: number) => {
                finishMount(hDone, false);
            },
            undefined,
        );

        if (token === this.mountSeq && !completed) {
            pendingHandle = reqHandle !== undefined && reqHandle !== 0 ? reqHandle : undefined;
            if (GameRules !== undefined) {
                const gmEnt = GameRules.GetGameModeEntity();
                if (gmEnt !== undefined && !gmEnt.IsNull()) {
                    gmEnt.SetContextThink(
                        `ot_arena_mount_watchdog_${token}`,
                        () => {
                            if (!completed && token === this.mountSeq) {
                                finishMount(undefined, true);
                            }
                            return undefined;
                        },
                        15.0,
                    );
                }
            }
        }
    }

    public GrantFullArenaVision(): void {
        this.ClearArenaVision();
        const org = this.GetArenaOrigin();
        const radius = 5000;
        const gId = AddFOWViewer(DotaTeam.GOODGUYS, org, radius, 99999.0, false);
        const bId = AddFOWViewer(DotaTeam.BADGUYS, org, radius, 99999.0, false);
        this.fowViewers.push({ team: DotaTeam.GOODGUYS, id: gId });
        this.fowViewers.push({ team: DotaTeam.BADGUYS, id: bId });
    }

    public ClearArenaVision(): void {
        for (let i = 0; i < this.fowViewers.length; i++) {
            const v = this.fowViewers[i];
            RemoveFOWViewer(v.team, v.id);
        }
        this.fowViewers.length = 0;
    }

    private resolveGroundPos(x: number, y: number, fallbackZ: number): Vector {
        if (GetGroundHeight === undefined) return Vector(x, y, fallbackZ);
        const gz = GetGroundHeight(Vector(x, y, fallbackZ + 512), undefined);
        return Vector(x, y, gz > fallbackZ - 512 && gz < fallbackZ + 1024 ? gz : fallbackZ);
    }
}
