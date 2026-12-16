/** @noSelfInFile */
import { CATALOG, STAGES } from "./route_generated";

// Only the four-act caravan translates the surveyed coordinates.
// Leave the canonical catalog untouched when revisiting a mountain.
export function sitesForStage(mountain: string, stage: number): RouteStop[] {
    const stops = CATALOG[mountain].stops;
    const x = stage > 0 ? STAGES[stage-1].x : 0;
    return x !== 0 ? stops.map(p => ({ ...p, x: p.x+x })) : stops;
}
