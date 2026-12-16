/** @noSelfInFile */
import { FIGURES, CATALOG, STAGES, CENTER, ROSTER } from "./shared/route_generated";
import { enterEnvironment, leaveEnvironment, precacheEnvironments } from "./environment";
import { sitesForStage } from "./shared/terrain";
import { INTRO_SECONDS, figureKey, isEnemy } from "./shared/intro";
import { COMMANDERS, INITIAL_CM } from "./shared/climbers_generated";
import { OUTFITS } from "./data/outfits_generated";

// These registrations need server globals. The map also loads this file in
// the isolated resource-precache VM where they must never execute.
const SERVER_TIMEWARPED_ITEM_MODULES: readonly string[] = [
    "items.item_ambient_vfx",
    "items.ot_timewarped_common",
    "items.ot_timewarped_items_a",
    "items.ot_timewarped_items_b",
    "items.ot_timewarped_items_c",
    "items.ot_timewarped_items_d",
    "items.ot_timewarped_items_e",
    "items.ot_timewarped_items_f",
    "items.ot_timewarped_items_g",
    "items.ot_forge_path_items",
    "items.ot_relic_core",
    "items.ot_boss_relics",
    "items.ot_boss_relic_modifiers",
    "items.ot_relic_openers",
    "items.ot_relic_vault",
    "items.ot_relic_outlands",
    "items.ot_relic_crossroads",
    "units.abilities.ability_barrier",
    "modifiers.temp_attr_native_watcher",
];

let STOPS: RouteStop[];
let ROUTE: Mountain["route"];
let mountain: string;
let stage = 0;
let pooled = false;
let hybrid = false;
let actCount = 0;
const PARKED = "models/props_gameplay/dummy/dummy_large.vmdl";

const PLAYER: PlayerID = 0;
const LIGHT = "particles/lotus_ascent/choice.vpcf";
const BLINK_OUT = "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_start_fallrewardline_2025.vpcf";
const BLINK_IN = "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_end_fallrewardline_2025.vpcf";
let selected = "";
let step = 1;
let reflection: CBaseAnimatingActivity | undefined;
const KINDS = ["C", "L", "N", "NM", "H", "B", "E"] as const;

function Precache(context: CScriptPrecacheContext): void {
    const map = GetMapName();
    if (map === "lotus_caravan") precacheEnvironments(context);
    if (map === "lotus_caravan" || map === "lotus_pool") PrecacheResource("model", PARKED, context);
    // The map already owns the baked models. Load each replacement once.
    const models: Record<string, boolean> = {};
    function model(path: string): void {
        if (models[path]) return;
        models[path] = true;
        PrecacheResource("model", path, context);
    }
    for (const kind of KINDS) {
        if (kind === "C" || kind === "L" || kind === "N" || kind === "NM" || ROSTER[kind].custom) {
            model(FIGURES[kind].live.model);
        }
        model(FIGURES[kind].cleared.model);
    }
    for (const fx of [LIGHT, BLINK_OUT, BLINK_IN]) PrecacheResource("particle", fx, context);
    PrecacheResource("soundfile", "soundevents/game_sounds_items.vsndevts", context);
}

function position(id: number): Vector {
    const p = STOPS[id];
    return Vector(p.x, p.y, p.z + ROUTE.seat);
}

// In the optional caravan, each prop keeps its original entity name through
// all four acts. Other scenes can resolve just the stops the player visits.
function actorAt(pool: CBaseAnimatingActivity[], id: number): CBaseAnimatingActivity | undefined {
    let prop = pool[id];
    if (!prop || prop.IsNull()) {
        const stop = pooled ? CATALOG[CENTER].stops[id] : STOPS[id];
        const prefix = stage > 0 && !pooled && mountain !== CENTER ? mountain : "lotus";
        prop = Entities.FindByName(undefined, prefix + "_stop_" + stop.id) as CBaseAnimatingActivity;
        if (!prop || prop.IsNull()) {
            print("[Lotus] Missing display at stop " + id);
            return;
        }
        pool[id] = prop;
    }
    return prop;
}

type FigureState = "live" | "active" | "cleared";

// The surveyed throne has no baked actor. Reuse a single non-solid copy of
// the selected outfit across acts, independent of the variable-sized cast pool.
function showMirror(stop: RouteStop, state: FigureState): void {
    const outfit = OUTFITS[selected];
    if (!reflection || reflection.IsNull()) {
        reflection = SpawnEntityFromTableSynchronous("prop_dynamic", {
            model: outfit.model, origin: Vector(stop.x, stop.y, stop.z + ROUTE.seat),
            solid: "0", CreateNavObstacle: "0", AnimateOnServer: "0",
            DefaultAnim: outfit.idle, idleanim: outfit.idle, animationloopmode: "ANIM_LOOP_MODE_LOOPING",
        }) as CBaseAnimatingActivity;
        if (!reflection || reflection.IsNull()) {
            print("[Lotus] Missing throne Mirror for " + selected);
            return;
        }
        reflection.SetModelScale(outfit.scale);
    }
    if (state === "live") {
        reflection.SetRenderColor(255, 255, 255);
        if (outfit.idle !== "") reflection.ResetSequence(outfit.idle);
        DoEntFireByInstanceHandle(reflection, "SetPlaybackRate", "1", 0, reflection, reflection);
    } else if (state === "cleared") {
        reflection.StopAnimation();
        reflection.SetRenderColor(95, 131, 156);
    }
    // The Commander stays on the left even after the Mirror turns to stone.
    const shift = state === "live" ? 0 : stop.radius;
    reflection.SetAbsOrigin(Vector(stop.x + 0.32*shift, stop.y + 0.14*shift, stop.z + ROUTE.seat));
    reflection.SetAbsAngles(0, state === "live" ? -90 : -138, 0);
}

function showFigure(pool: CBaseAnimatingActivity[], id: number, state: FigureState): void {
    const stop = STOPS[id];
    if (stop.kind === "S") return;
    if (stop.kind === "M") return showMirror(stop, state);
    const prop = actorAt(pool, id);
    if (!prop) return;
    const pair = FIGURES[figureKey(stop.kind, stop.mega)];
    const spec = state === "cleared" ? pair.cleared : pair.live;
    // Share the seat only while the hero is here. Leave the live idle running.
    const shift = state === "active" ? stop.radius : 0;
    if (state !== "active") {
        prop.SetModel(spec.model);
        prop.SetModelScale(state === "live" ? spec.scale * stop.scale : spec.scale);
        if (spec.idle !== "") prop.ResetSequence(spec.idle);
    }
    prop.SetAbsOrigin(Vector(stop.x + 0.32*shift, stop.y + 0.14*shift, stop.z + ROUTE.seat + spec.lift));
    const turn = state === "active" ? -48 : state === "live" ? stop.facing : 0;
    prop.SetAbsAngles(0, spec.yaw + turn, 0);
}

function beginJourney(hero: CDOTA_BaseNPC_Hero, api: typeof import("./commander")): void {
    const mode = GameRules.GetGameModeEntity();
    let figuresByStop: CBaseAnimatingActivity[] = [];
    const lights: ParticleID[] = [];
    const path = [0];
    let current = 0;
    let cleared = 0;
    let revision = 0;
    let introUntil = 0;

    function transferOpen(): boolean {
        if (stage === 0) return false;
        if (!hybrid && current === 0) return true;
        return (!hybrid || stage < actCount) && cleared === ROUTE.encounters;
    }

    function display(): void {
        if (cleared === ROUTE.encounters) print("[Lotus] Summit " + mountain + " cleared " + cleared);
        ++revision;
        const next = transferOpen() ? STAGES[stage % actCount].map : "";
        step = math.min(cleared + 1, ROUTE.encounters);
        CustomNetTables.SetTableValue("lotus_route", "journey", { commander: selected, mountain, stage, actCount,
            next, rev: revision, current, cleared, trail: path.join(",") });
        for (const fx of lights) {
            ParticleManager.DestroyParticle(fx, true);
            ParticleManager.ReleaseParticleIndex(fx);
        }
        lights.length = 0;
        for (const id of STOPS[current].to) {
            const fx = ParticleManager.CreateParticle(LIGHT, ParticleAttachment.WORLDORIGIN, undefined);
            ParticleManager.SetParticleControl(fx, 0, position(id));
            lights.push(fx);
        }
    }

    // There is no outgoing blink from the throne. Settle its encounter once
    // on dismissal, even if the client reconnects or the skip arrives late.
    function finishMirror(arrival: number): void {
        if (arrival !== revision || STOPS[current].kind !== "M" || cleared === ROUTE.encounters) return;
        introUntil = 0;
        showFigure(figuresByStop, current, "cleared");
        ++cleared;
        display();
    }

    function blink(id: number): void {
        if (Time() < introUntil) return;
        // Only a listed edge to the immediately following row can move the hero.
        const from = STOPS[current];
        if (!from.to.includes(id) || STOPS[id].row !== from.row + 1) return;
        const to = STOPS[id];
        const departure = ParticleManager.CreateParticle(BLINK_OUT, ParticleAttachment.WORLDORIGIN, undefined);
        ParticleManager.SetParticleControl(departure, 0, hero.GetAbsOrigin());
        ParticleManager.ReleaseParticleIndex(departure);
        showFigure(figuresByStop, id, "active");
        hero.SetAbsOrigin(Vector(to.x - 0.4*to.radius, to.y - 0.22*to.radius, to.z + ROUTE.seat));
        hero.SetForwardVector(Vector(2, 1, 0).Normalized());
        // All encounters through the Act Boss clear on departure.
        if (from.kind !== "S") {
            showFigure(figuresByStop, current, "cleared");
            ++cleared;
        }
        current = id;
        if (isEnemy(to.kind)) introUntil = Time() + INTRO_SECONDS;
        path.push(id);
        const arrival = ParticleManager.CreateParticle(BLINK_IN, ParticleAttachment.ABSORIGIN_FOLLOW, hero);
        ParticleManager.ReleaseParticleIndex(arrival);
        EmitSoundOn("DOTA_Item.BlinkDagger.Activate", hero);
        display();
        if (to.kind === "M") {
            const arrivalRevision = revision;
            mode.SetContextThink("LotusMirror", () => {
                finishMirror(arrivalRevision);
                return undefined;
            }, INTRO_SECONDS);
        }
    }

    function start(): void {
        showFigure(figuresByStop, STOPS.length - 1, "live");
        // Resolve the ground at the ferry on a full-map reset. A raw origin
        // change can leave the client's selection ring above the landing.
        FindClearSpaceForUnit(hero, position(0), true);
        hero.SetForwardVector(Vector(0, 1, 0));
        display();
    }

    CustomGameEventManager.RegisterListener("lotus_blink", (_, ev) => {
        if (ev.PlayerID === PLAYER && ev.rev === revision) blink(ev.destination);
    });
    CustomGameEventManager.RegisterListener("lotus_skip", (_, ev) => {
        if (ev.PlayerID !== PLAYER || ev.rev !== revision) return;
        introUntil = 0;
        finishMirror(ev.rev);
    });
    function resetPath(restore: boolean): void {
        introUntil = 0;
        if (restore) for (const id of path) {
            if (STOPS[id].kind !== "M") showFigure(figuresByStop, id, "live");
        }
        path.length = 1;
        current = 0;
        cleared = 0;
    }
    CustomGameEventManager.RegisterListener("lotus_restart", (_, ev) => {
        if (ev.PlayerID !== PLAYER || ev.rev !== revision || current === 0) return;
        if (hybrid && stage === actCount && cleared === ROUTE.encounters) {
            changeAct(1);
            return;
        }
        resetPath(true);
        start();
    });
    function moveCast(before: number): void {
        const after = STOPS.length-2;
        for (let i = 1; i <= math.max(before, after); ++i) {
            if (i > after) {
                // Remove the animated skeleton from unused slots as well as hiding the mesh.
                const prop = actorAt(figuresByStop, i);
                if (prop) {
                    prop.AddEffects(EntityEffects.EF_NODRAW);
                    prop.SetModel(PARKED);
                }
            } else {
                if (i > before) actorAt(figuresByStop, i)?.RemoveEffects(EntityEffects.EF_NODRAW);
                showFigure(figuresByStop, i, "live");
            }
        }
    }
    function changeAct(target: number): void {
        resetPath(!pooled);
        const before = STOPS.length-2;
        if (!pooled) figuresByStop = [];
        stage = target;
        mountain = STAGES[stage-1].map;
        STOPS = sitesForStage(mountain, stage);
        ROUTE = CATALOG[mountain].route;
        if (pooled) moveCast(before);
        else replaceBakedFigures();
        if (hybrid) {
            // The camera crosses the gap before settling at the new ferry.
            // Separate cast moves, shutdown and arrival across that one cut.
            mode.SetContextThink("LotusDeparture", () => {
                leaveEnvironment();
                return undefined;
            }, 0.06);
            mode.SetContextThink("LotusArrival", () => {
                enterEnvironment(mountain);
                return undefined;
            }, 0.14);
        }
        start();
        print("[Lotus] Entered act " + stage + " " + mountain);
    }
    if (stage > 0) CustomGameEventManager.RegisterListener("lotus_next", (_, ev) => {
        if (ev.PlayerID !== PLAYER || ev.rev !== revision || !transferOpen()) return;
        changeAct(stage % actCount + 1);
    });

    function replaceBakedFigures(): void {
        for (let id = 1; id < STOPS.length-1; ++id) {
            const stop = STOPS[id];
            if (stop.kind === "S" || stop.kind === "M") continue;
            const key = figureKey(stop.kind, stop.mega);
            if (key === "C" || key === "L" || key === "N" || key === "NM" || ROSTER[key].custom) {
                showFigure(figuresByStop, id, "live");
            }
        }
    }
    GameRules.SetTimeOfDay(0.5);
    PlayerResource.SetCameraTarget(PLAYER, undefined);
    hero.Stop();
    hero.AddNewModifier(hero, undefined, "modifier_lotus_traveler", {});
    if (hybrid) enterEnvironment(mountain);
    if (pooled && mountain !== CENTER) moveCast(CATALOG[CENTER].stops.length-2);
    else replaceBakedFigures();
    start();
    // Native ground clicks on the pads and stepping stones also work when the HUD
    // is reloading. Cancel the underlying walk order so it can't pull the hero back.
    mode.SetExecuteOrderFilter((order) => {
        if (order.issuer_player_id_const < 0) return true;
        if (order.issuer_player_id_const !== PLAYER) return false;
        if (order.order_type === UnitOrder.MOVE_ITEM) {
            api.moveItem(hero, order.entindex_ability, order.entindex_target);
            return false;
        }
        // The ascent is route-only. Ability and item casts must never skip a branch.
        if (order.order_type !== UnitOrder.MOVE_TO_POSITION) return false;
        const here = STOPS[current];
        const x = order.position_x - here.x, y = order.position_y - here.y;
        let best = -1, distance = math.huge;
        if (x*x + y*y <= here.radius ** 2 || y <= 0) return false;
        for (const id of here.to) {
            const dest = STOPS[id];
            const dx = dest.x - here.x, dy = dest.y - here.y;
            if (dest.id === "T" && (x-dx)**2 + (y-dy-ROUTE.throneOffset)**2 <= ROUTE.throneRadius**2) {
                best = id;
                break;
            }
            const t = math.min(1, math.max(0, (x*dx + y*dy) / (dx*dx + dy*dy)));
            const d = (x - t*dx - 4*here.bow*t*(1-t))**2 + (y - t*dy)**2;
            if (d <= dest.radius**2 && d < distance) {
                best = id;
                distance = d;
            }
        }
        if (best >= 0) blink(best);
        return false;
    }, mode);
    print("[Lotus] " + selected + " ready at the trailhead");
}

function Activate(): void {
    if (!IsServer()) return;
    const name = GetMapName();
    hybrid = name === "lotus_caravan";
    pooled = hybrid || name === "lotus_pool";
    actCount = pooled || name === "lotus_all" ? STAGES.length : name === "lotus_resident" ? 3 : 0;
    stage = actCount > 0 ? 1 : 0;
    mountain = stage > 0 ? STAGES[0].map : CATALOG[name] ? name : "lotus_ascent";
    STOPS = sitesForStage(mountain, stage);
    ROUTE = CATALOG[mountain].route;
    LinkLuaModifier("modifier_lotus_traveler", "modifier_lotus_traveler.lua", LuaModifierMotionType.NONE);
    GameRules.SetCustomGameTeamMaxPlayers(DotaTeam.GOODGUYS, 1);
    GameRules.SetCustomGameTeamMaxPlayers(DotaTeam.BADGUYS, 0);
    GameRules.LockCustomGameSetupTeamAssignment(true);
    GameRules.SetCustomGameSetupAutoLaunchDelay(0.2);
    GameRules.EnableCustomGameSetupAutoLaunch(true);
    // Let the player finish editing both RPG pools before locking the pick.
    GameRules.SetHeroSelectionTime(999999);
    GameRules.SetHeroSelectPenaltyTime(0);
    GameRules.SetStrategyTime(0);
    GameRules.SetShowcaseTime(0);
    GameRules.SetPreGameTime(0.25);
    GameRules.SetStartingGold(0);
    GameRules.SetUseUniversalShopMode(true);
    GameRules.SetCreepSpawningEnabled(false);
    GameRules.SetGoldPerTick(0);

    const mode = GameRules.GetGameModeEntity();
    mode.SetFreeCourierModeEnabled(false);
    mode.SetAnnouncerDisabled(true);
    mode.SetUseDefaultDOTARuneSpawnLogic(false);
    mode.SetDaynightCycleDisabled(true);
    mode.SetWeatherEffectsDisabled(true);
    mode.SetFogOfWarDisabled(true);
    mode.SetUnseenFogOfWarEnabled(false);
    mode.SetCameraDistanceOverride(-1);
    mode.SetCameraZRange(0, 10000);

    for (const module of SERVER_TIMEWARPED_ITEM_MODULES) require(module);
    const api = require("commander") as typeof import("./commander");
    api.initialize(() => position(0), () => math.max(0, stage-1), () => step);
    let loading = false;
    let traveler: CDOTA_BaseNPC_Hero | undefined;
    function publishStats(hero: CDOTA_BaseNPC_Hero): void {
        const stats = api.snapshot(hero);
        if (stats) CustomNetTables.SetTableValue("lotus_route", "stats", stats);
    }

    function bindTraveler(): undefined {
        if (traveler || selected === "" || GameRules.State_Get() < GameState.PRE_GAME) return;
        const outfit = OUTFITS[selected];
        const hero = PlayerResource.GetSelectedHeroEntity(PLAYER) ?? PlayerResource.GetPlayer(PLAYER)?.GetAssignedHero();
        if (!hero || hero.IsNull() || hero.GetUnitName() !== outfit.heroNpc || !hero.IsRealHero()) return;
        traveler = hero;
        api.bind(hero, outfit.custom ? outfit : undefined);
        publishStats(hero);
        beginJourney(hero, api);
    }

    function scheduleBinding(): void {
        mode.SetContextThink("LotusStart", bindTraveler, 0);
        if (GameRules.State_Get() === GameState.GAME_IN_PROGRESS) {
            mode.SetContextThink("LotusLateAssignment", () => {
                if (!traveler && selected !== "") {
                    api.recover();
                    bindTraveler();
                }
                return undefined;
            }, 2.5);
        }
    }

    function choose(uid: string, alloc?: OtRpgAllocWire): void {
        const pick = OUTFITS[uid];
        if (selected !== "" || loading || !pick) return;
        loading = true;
        CustomNetTables.SetTableValue("lotus_route", "pick", { uid, locked: 1, error: "" });
        api.prepare(uid, alloc, ok => {
            loading = false;
            const player = PlayerResource.GetPlayer(PLAYER);
            if (!ok || !player || player.IsNull()) {
                CustomNetTables.SetTableValue("lotus_route", "pick", {
                    uid, locked: 0, error: "Couldn’t load this Commander. Try again.",
                });
                return;
            }
            selected = uid;
            if ((PlayerResource.GetSelectedHeroName(PLAYER) ?? "") === "") player.SetSelectedHero(pick.heroNpc);
            scheduleBinding();
        });
    }

    CustomGameEventManager.RegisterListener("lotus_choose", (_, ev) => {
        if (ev.PlayerID !== PLAYER || GameRules.State_Get() !== GameState.HERO_SELECTION ||
            typeof ev.uid !== "string" || !OUTFITS[ev.uid]) return;
        choose(ev.uid, ev.alloc);
    });
    function onState(): void {
        const state = GameRules.State_Get();
        if (traveler) return;
        if (state === GameState.CUSTOM_GAME_SETUP || state === GameState.HERO_SELECTION) {
            if (PlayerResource.IsValidPlayerID(PLAYER)) PlayerResource.SetCustomTeamAssignment(PLAYER, DotaTeam.GOODGUYS);
            return;
        }
        // A direct tools launch can skip the entire pregame picker. Only
        // accept a native pick that has a corresponding Commander record.
        if (state >= GameState.STRATEGY_TIME && !loading && selected === "") {
            const native = PlayerResource.GetSelectedHeroName(PLAYER);
            choose(COMMANDERS.find(cm => cm.heroNpc === native)?.uid ?? INITIAL_CM);
        }
        if (state < GameState.PRE_GAME) return;
        scheduleBinding();
    }
    ListenToGameEvent("game_rules_state_change", onState, undefined);
    ListenToGameEvent("player_reconnected", onState, undefined);
    ListenToGameEvent("npc_spawned", ev => {
        if (traveler || selected === "") return;
        const unit = EntIndexToHScript(ev.entindex) as CDOTA_BaseNPC | undefined;
        if (unit && !unit.IsNull() && unit.GetUnitName() === OUTFITS[selected].heroNpc && unit.IsRealHero()) {
            mode.SetContextThink("LotusStart", bindTraveler, 0);
        }
    }, undefined);
    ListenToGameEvent("dota_player_gained_level", ev => {
        if (!traveler || (ev.hero_entindex && ev.hero_entindex !== traveler.entindex())) return;
        if (api.progress(traveler)) publishStats(traveler);
    }, undefined);
    ListenToGameEvent("dota_player_learned_ability", ev => {
        if (traveler && ev.PlayerID === PLAYER && api.progress(traveler, ev.abilityname)) publishStats(traveler);
    }, undefined);
    onState();
    print("[Lotus] Route loaded " + mountain);
}

// Dota loads this entry point first in a separate precache VM.
const env = getfenv(1) as Record<string, unknown>;
env.Precache = Precache;
env.Activate = Activate;
