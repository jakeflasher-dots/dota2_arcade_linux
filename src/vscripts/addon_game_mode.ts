/** @noSelfInFile */
/**
 * Server + Precache VM entrypoint for Stamina Lab.
 * Keeps `Precache(context)` strictly isolated from host globals and server-only modules (§7.4 #4).
 */

import { installExtendInstanceCycleGuard, repairAbilityMetatableCycles } from "./core/reload_guard";
import { SL_ABILITY_NAMES, SL_ARENA, SL_PRECACHE } from "./shared/tuning_generated";

// Guard Valve's ExtendInstance at module top-level (Precache-VM safe: exits cleanly if ExtendInstance is absent).
installExtendInstanceCycleGuard();

const SERVER_MODIFIER_MODULES: readonly string[] = [
    "modifiers.attack_records",
    "modifiers.defense",
    "modifiers.fortress_rules",
    "modifiers.stamina_display",
    "modifiers.state_effects",
    "abilities.fortress_bolt",
];

const RELOAD_EVICT_MODULES: readonly string[] = [
    "shared.tuning_generated",
    "shared.display_types",
    "core.reload_guard",
    "core.defense_attributes",
    "lab.exchange",
    "lab.fields",
    "core.combat_stamina",
    "core.combat_guard",
    "core.nodraw_lease",
    "modifiers.attack_records",
    "modifiers.defense",
    "modifiers.fortress_rules",
    "modifiers.stamina_display",
    "modifiers.state_effects",
    "abilities.fortress_bolt",
    "lab.presentation",
    "lab.actors",
    "lab.damage_filter",
    "lab.demo_controls",
    "lab.duel_host",
];

const ALL_REPAIRABLE_ABILITIES: readonly string[] = [...SL_ABILITY_NAMES, "sl_fortress_bolt"];

interface StaminaLabHostHandle {
    activate(): void;
    onScriptReload(): void;
}

interface StaminaLabGameRules extends CDOTAGameRules {
    StaminaLabHost?: StaminaLabHostHandle;
}

function Precache(this: void, context: CScriptPrecacheContext): void {
    const seenModels: Record<string, boolean | undefined> = {};
    for (let i = 0; i < SL_PRECACHE.models.length; i++) {
        const m: string = SL_PRECACHE.models[i];
        if (m !== "" && seenModels[m] !== true) {
            seenModels[m] = true;
            PrecacheResource("model", m, context);
        }
    }

    const seenParticles: Record<string, boolean | undefined> = {};
    for (let i = 0; i < SL_PRECACHE.particles.length; i++) {
        const p: string = SL_PRECACHE.particles[i];
        if (p !== "" && seenParticles[p] !== true) {
            seenParticles[p] = true;
            PrecacheResource("particle", p, context);
        }
    }

    const seenSounds: Record<string, boolean | undefined> = {};
    for (let i = 0; i < SL_PRECACHE.soundfiles.length; i++) {
        const s: string = SL_PRECACHE.soundfiles[i];
        if (s !== "" && seenSounds[s] !== true) {
            seenSounds[s] = true;
            PrecacheResource("soundfile", s, context);
        }
    }

    const seenUnits: Record<string, boolean | undefined> = {};
    for (let i = 0; i < SL_PRECACHE.units.length; i++) {
        const u: string = SL_PRECACHE.units[i];
        if (u !== "" && seenUnits[u] !== true) {
            seenUnits[u] = true;
            PrecacheUnitByNameSync(u, context, undefined);
        }
    }
    const ownerHero: string = SL_ARENA.ownershipHero;
    if (ownerHero !== "" && seenUnits[ownerHero] !== true) {
        PrecacheUnitByNameSync(ownerHero, context, undefined);
    }
}

function registerServerModifiers(): void {
    for (let i = 0; i < SERVER_MODIFIER_MODULES.length; i++) {
        require(SERVER_MODIFIER_MODULES[i]);
    }
}

function loadDuelHostModule(): typeof import("./lab/duel_host") {
    return require("./lab/duel_host") as typeof import("./lab/duel_host");
}

function evictReloadableModules(): void {
    const pkg = (globalThis as unknown as { package?: { loaded?: Record<string, unknown> } }).package;
    const loaded = pkg?.loaded;
    if (loaded === undefined) {
        return;
    }
    for (let i = 0; i < RELOAD_EVICT_MODULES.length; i++) {
        const dotKey = RELOAD_EVICT_MODULES[i];
        loaded[dotKey] = undefined;
        const [slashKey] = string.gsub(dotKey, "%.", "/");
        if (slashKey !== dotKey) {
            loaded[slashKey] = undefined;
        }
    }
}

function Activate(this: void): void {
    registerServerModifiers();
    installExtendInstanceCycleGuard();
    repairAbilityMetatableCycles(ALL_REPAIRABLE_ABILITIES);
    const mod = loadDuelHostModule();
    const rules = GameRules as StaminaLabGameRules;
    const host = new mod.StaminaLabDuelHost();
    rules.StaminaLabHost = host;
    host.activate();
}

const env = getfenv(1) as Record<string, unknown>;
env.Precache = Precache;
env.Activate = Activate;

// Script reload path (§6.4 #4): invalidate unsafe pending work and return cleanly to PREP
const g = globalThis as unknown as { GameRules?: StaminaLabGameRules };
if (g.GameRules !== undefined && g.GameRules.StaminaLabHost !== undefined) {
    evictReloadableModules();
    const guardMod = require("./core/reload_guard") as typeof import("./core/reload_guard");
    guardMod.installExtendInstanceCycleGuard();
    registerServerModifiers();
    guardMod.installExtendInstanceCycleGuard();
    guardMod.repairAbilityMetatableCycles(ALL_REPAIRABLE_ABILITIES);
    loadDuelHostModule();
    g.GameRules.StaminaLabHost.onScriptReload();
}
