export interface BaseAbility extends CDOTA_Ability_Lua {}
export class BaseAbility {}

export interface BaseItem extends CDOTA_Item_Lua {}
export class BaseItem {}

export interface BaseModifier extends CDOTA_Modifier_Lua {}
export class BaseModifier {
    public static apply<T extends typeof BaseModifier>(
        this: T,
        target: CDOTA_BaseNPC,
        caster?: CDOTA_BaseNPC,
        ability?: CDOTABaseAbility,
        modifierTable?: object,
    ): InstanceType<T> {
        return target.AddNewModifier(caster, ability, this.name, modifierTable) as any;
    }
}

export interface BaseModifierMotionHorizontal extends CDOTA_Modifier_Lua_Horizontal_Motion {}
export class BaseModifierMotionHorizontal extends BaseModifier {}

export interface BaseModifierMotionVertical extends CDOTA_Modifier_Lua_Vertical_Motion {}
export class BaseModifierMotionVertical extends BaseModifier {}

export interface BaseModifierMotionBoth extends CDOTA_Modifier_Lua_Motion_Both {}
export class BaseModifierMotionBoth extends BaseModifier {}

const g = globalThis as Record<string, any>;
// Retail Dota 2 (without `-tools`) strips `_G.debug`; provide both `getinfo` (used by TSTL `Error.lua`) and `traceback`.
if (g.debug === undefined) {
    g.debug = {
        getinfo: function (this: void) {
            return undefined;
        },
        traceback: function (this: void, err: unknown) {
            return "[VScript Runtime Error] " + tostring(err);
        },
    };
} else if (typeof g.debug === "object" && g.debug !== null && g.debug.getinfo === undefined) {
    g.debug.getinfo = function (this: void) {
        return undefined;
    };
}

const abilityBase = g.CDOTA_Ability_Lua ?? g.C_DOTA_Ability_Lua;
if (abilityBase !== undefined) {
    setmetatable(BaseAbility.prototype, { __index: abilityBase });
}
const itemBase = g.CDOTA_Item_Lua ?? g.C_DOTA_Item_Lua;
if (itemBase !== undefined) {
    setmetatable(BaseItem.prototype, { __index: itemBase });
}
const MODIFIER_PHANTOM_CALLBACKS: readonly string[] = [
    "CanParentBeAutoAttacked",
    "GetPriority",
    "IsAura",
    "IsPermanent",
    "IsHidden",
    "IsPurgable",
    "IsPurgeException",
    "AllowIllusionDuplicate",
    "RemoveOnDeath",
    "IsAuraActiveOnDeath",
    "OnIntervalThink",
    "OnCreated",
    "OnRefresh",
    "OnDestroy",
    "OnRemoved",
    "OnStackCountChanged",
    "GetCritDamage",
    "GetModifierAura",
    "GetEffectName",
    "GetEffectAttachType",
    "ShouldUseOverheadOffset",
    "GetTexture",
    "GetAttributes",
    "GetStatusEffectName",
    "StatusEffectPriority",
    "GetHeroEffectName",
    "HeroEffectPriority",
    "GetAuraSearchTeam",
    "GetAuraSearchType",
    "GetAuraSearchFlags",
    "GetAuraRadius",
    "GetAuraEntityReject",
    "PiercesDebuffImmunity",
];

function stripPhantomCallbacksFromModifierBase(baseTbl: Record<string, any> | undefined): void {
    if (typeof baseTbl !== "object" || baseTbl === null) return;
    if (rawget(baseTbl, "__otPhantomStripped") === true) {
        // A reloaded adapter owns a new prototype, even when the shared
        // engine table has already been stripped by an earlier load.
        if (g.__otModifierSuperSnapshot) setmetatable(BaseModifier.prototype, { __index: g.__otModifierSuperSnapshot });
        return;
    }
    let superSnap = g.__otModifierSuperSnapshot as Record<string, any> | undefined;
    if (superSnap === undefined) {
        superSnap = {};
        for (const k in baseTbl) {
            rawset(superSnap, k, rawget(baseTbl, k));
        }
        const baseMt = getmetatable(baseTbl);
        if (baseMt !== undefined) {
            setmetatable(superSnap, baseMt);
        }
        g.__otModifierSuperSnapshot = superSnap;
    }
    for (let i = 0; i < MODIFIER_PHANTOM_CALLBACKS.length; i++) {
        const k = MODIFIER_PHANTOM_CALLBACKS[i];
        const prev = rawget(baseTbl, k);
        if (prev !== undefined) {
            rawset(baseTbl, k, undefined);
            // Restore `Script_*` non-virtual wrapper if an ancestor (`CDOTA_Buff` / `C_DOTA_Buff`) exposes a virtual binding of the same name.
            if (baseTbl[k] !== undefined) {
                rawset(baseTbl, k, prev);
            }
        }
    }
    rawset(baseTbl, "__otPhantomStripped", true);
    setmetatable(BaseModifier.prototype, { __index: g.__otModifierSuperSnapshot ?? baseTbl });
}

const modifierBase = g.CDOTA_Modifier_Lua ?? g.C_DOTA_Modifier_Lua;
if (modifierBase !== undefined) {
    stripPhantomCallbacksFromModifierBase(modifierBase);
}
if (typeof g.ExtendInstance === "function" && g.__otOrigExtendInstance === undefined) {
    const origExtend = g.ExtendInstance as (this: void, instance: any, luaClass: any) => any;
    g.__otOrigExtendInstance = origExtend;
    g.ExtendInstance = function (this: void, instance: any, luaClass: any): any {
        const instMt = getmetatable(instance) as { __index?: Record<string, any> } | undefined;
        const clsBase = instMt?.__index;
        if (clsBase !== undefined && clsBase === (g.CDOTA_Modifier_Lua ?? g.C_DOTA_Modifier_Lua)) {
            stripPhantomCallbacksFromModifierBase(clsBase);
        }
        return origExtend(instance, luaClass);
    };
}

function acquireReloadSafeClassTable(resolvedName: string, callerEnv?: Record<string, any>): Record<string, any> {
    const existing = g[resolvedName];
    let tbl: Record<string, any>;
    if (typeof existing === "object" && existing !== null) {
        tbl = existing as Record<string, any>;
        for (const k in tbl) {
            if (k !== "__index") {
                rawset(tbl, k, undefined);
            }
        }
    } else {
        tbl = {};
    }
    if (callerEnv !== undefined) {
        callerEnv[resolvedName] = tbl;
    }
    g[resolvedName] = tbl;
    return tbl;
}

function normalizeModifierFilePath(filePath: string): string {
    const [normSlash] = string.gsub(filePath, "\\", "/");
    if (string.sub(normSlash, -3) === ".ts") {
        return string.sub(normSlash, 1, -4) + ".lua";
    }
    return normSlash;
}

// Flattening copies the nearest constructor, including an empty one from
// BaseAbility, BaseItem or BaseModifier. Keep the original callback as-is
// when it has no field initializers to run. Constructor-only subclasses
// (including inherited initializers) must still receive the engine callback.
function installInitializer(instance: Record<string, any>, callback: "Spawn" | "OnCreated"): void {
    type Init = (this: any, parameters?: any) => void;
    const init = rawget(instance, "____constructor") as Init | undefined;
    if (typeof init !== "function" ||
        init === (BaseModifier.prototype as any).____constructor ||
        init === (BaseItem.prototype as any).____constructor ||
        init === (BaseAbility.prototype as any).____constructor) return;
    const original = rawget(instance, callback) as Init | undefined;
    if (!original) {
        rawset(instance, callback, init);
        return;
    }
    rawset(instance, callback, function (this: any, parameters?: any) {
        init.call(this);
        original.call(this, parameters);
    });
}

// On the client, Dota applies the first custom transmitter packet before the
// modifier's OnCreated. Running field initializers in OnCreated would then
// reset transmitted values (BAT adjustments, amounts) to their defaults. Run
// the initializers exactly once per instance, before whichever callback comes
// first.
const MOD_INIT_DONE = "__otFieldsInit";
function installModifierInitializer(instance: Record<string, any>): void {
    type Init = (this: any, parameters?: any) => void;
    const init = rawget(instance, "____constructor") as Init | undefined;
    if (typeof init !== "function" || init === (BaseModifier.prototype as any).____constructor) return;
    const created = rawget(instance, "OnCreated") as Init | undefined;
    rawset(instance, "OnCreated", function (this: any, parameters?: any) {
        if (rawget(this, MOD_INIT_DONE) !== true) {
            rawset(this, MOD_INIT_DONE, true);
            init.call(this);
        }
        if (created) created.call(this, parameters);
    });
    const handle = rawget(instance, "HandleCustomTransmitterData") as Init | undefined;
    if (!handle) return;
    rawset(instance, "HandleCustomTransmitterData", function (this: any, data?: any) {
        if (rawget(this, MOD_INIT_DONE) !== true) {
            rawset(this, MOD_INIT_DONE, true);
            init.call(this);
        }
        handle.call(this, data);
    });
}

export const registerAbility = (name?: string) => {
    const callerEnv = getfenv(2) as Record<string, any>;
    return (ability: new () => CDOTA_Ability_Lua | CDOTA_Item_Lua, context: ClassDecoratorContext) => {
        const resolvedName = name ?? context.name;
        if (resolvedName === undefined) {
            throw "Unable to determine name of this ability class!";
        }
        (ability as any).name = resolvedName;
        const abTable = acquireReloadSafeClassTable(resolvedName, callerEnv);
        toDotaClassInstance(abTable, ability);
        installInitializer(abTable, "Spawn");
    };
};

/**
 * Reload-safe programmatic registration for data-driven `ability_lua` classes (`512` `ot_u_*` unit spells).
 * Reuses existing `_G[abilityName]` table in place on `script_reload` while preserving C++ `"__index"`.
 */
export function registerAbilityClass(abilityName: string, abilityCtor: new () => CDOTA_Ability_Lua | CDOTA_Item_Lua): void {
    const abTable = acquireReloadSafeClassTable(abilityName);
    toDotaClassInstance(abTable, abilityCtor);

    installInitializer(abTable, "Spawn");
}

/** Reload-safe `@registerModifier(filePath, name?)`: reuses `_G[resolvedName]` in place without `debug.getinfo`. */
export const registerModifier = (filePath: string, name?: string) => {
    const callerEnv = getfenv(2) as Record<string, any>;
    const normalizedPath = normalizeModifierFilePath(filePath);
    return (modifier: new () => CDOTA_Modifier_Lua, context: ClassDecoratorContext) => {
        const resolvedName = name ?? context.name;
        if (resolvedName === undefined) {
            throw "Unable to determine name of this modifier class!";
        }
        (modifier as any).name = resolvedName;
        const modTable = acquireReloadSafeClassTable(resolvedName, callerEnv);
        toDotaClassInstance(modTable, modifier);

        installModifierInitializer(modTable);

        let motionType: number = g.LUA_MODIFIER_MOTION_NONE ?? 0;
        let base = (modifier as any).____super;
        while (base) {
            if (base === BaseModifierMotionBoth) {
                motionType = g.LUA_MODIFIER_MOTION_BOTH ?? 3;
                break;
            } else if (base === BaseModifierMotionHorizontal) {
                motionType = g.LUA_MODIFIER_MOTION_HORIZONTAL ?? 1;
                break;
            } else if (base === BaseModifierMotionVertical) {
                motionType = g.LUA_MODIFIER_MOTION_VERTICAL ?? 2;
                break;
            }
            base = base.____super;
        }
        const linkFn = g.LinkLuaModifier as
            | ((this: void, className: string, path: string, motion: number) => void)
            | undefined;
        if (linkFn !== undefined) {
            linkFn(resolvedName, normalizedPath, motionType);
        }
    };
};

function toDotaClassInstance(instance: any, table: new () => any) {
    let { prototype } = table;
    while (prototype !== undefined) {
        for (const key in prototype) {
            if (key !== "__index" && key !== "constructor" && rawget(instance, key) === undefined) {
                rawset(instance, key, prototype[key]);
            }
        }
        prototype = getmetatable(prototype);
    }
}
