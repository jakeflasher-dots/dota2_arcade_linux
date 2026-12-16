/** @noSelfInFile */
import { SCENERY } from "./scenery_generated";

type Decoration = Record<string, string> & { model: string; DefaultAnim: string };
export interface Environment {
    emitters: string;
    props: Decoration[];
    lamps: Record<string, string>[];
}

const scenery: CBaseEntity[] = [];
let live: Environment | undefined;

export function precacheEnvironments(context: CScriptPrecacheContext): void {
    // Baked emitters already own their particle resources.
    const seen: Record<string, boolean> = {};
    for (const [_, biome] of pairs(SCENERY)) {
        for (const prop of biome.props) {
            if (!seen[prop.model]) PrecacheResource("model", prop.model, context);
            seen[prop.model] = true;
        }
    }
}

// One owner per act. No thinkers, area triggers or hidden ambient NPCs.
// All handles here are non-combat props or lamps. Native map emitters stay inert between visits.
export function leaveEnvironment(): void {
    if (!live) return;
    const mode = GameRules.GetGameModeEntity();
    DoEntFire(live.emitters, "DestroyImmediately", "", 0, mode, mode);
    live = undefined;
    for (const ent of scenery) {
        if (!ent.IsNull()) ent.RemoveSelf();
    }
    scenery.length = 0;
}

export function enterEnvironment(name: string): void {
    const scene = SCENERY[name];
    const mode = GameRules.GetGameModeEntity();
    live = scene;
    DoEntFire(scene.emitters, "Start", "", 0, mode, mode);
    for (const kv of scene.props) {
        const prop = SpawnEntityFromTableSynchronous("prop_dynamic", {
            ...kv, solid: "0", CreateNavObstacle: "0", AnimateOnServer: "0", randomizecycle: "1",
            animationloopmode: "ANIM_LOOP_MODE_LOOPING", idleanim: kv.DefaultAnim,
            idleanimationloopmode: "ANIM_LOOP_MODE_LOOPING",
        }) as CBaseAnimatingActivity;
        if (prop && !prop.IsNull()) {
            prop.ResetSequence(kv.DefaultAnim);
            scenery.push(prop);
        } else print("[Lotus] Failed decoration " + kv.model);
    }
    const props = scenery.length;
    for (const kv of scene.lamps) {
        const lamp = SpawnEntityFromTableSynchronous("env_deferred_light", kv);
        if (lamp && !lamp.IsNull()) scenery.push(lamp);
        else print("[Lotus] Failed local lamp");
    }
    print("[Lotus] Environment " + name + " props " + props + " lamps " + (scenery.length-props)
        + " emitters " + Entities.FindAllByName(scene.emitters).length);
}
