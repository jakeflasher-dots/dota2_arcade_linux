/**
 * Function-identity-guarded ExtendInstance cycle protector and metatable repair helper.
 * Safe in Server, Client, and Precache VMs (zero lab/ or tuning imports).
 */

const g = globalThis as Record<string, any>;

function isLuaTable(x: unknown): x is Record<string, any> {
    return typeof x === "object" && x !== null;
}

function hasMetatableTarget(start: unknown, target: unknown): boolean {
    if (start === undefined || target === undefined) {
        return false;
    }
    let cur: unknown = start;
    for (let hops = 0; hops < 8; hops++) {
        const mt = getmetatable(cur as any) as unknown;
        if (!isLuaTable(mt)) {
            return false;
        }
        const next = rawget(mt, "__index") as unknown;
        if (next === target) {
            return true;
        }
        if (next === undefined || next === cur) {
            return false;
        }
        cur = next;
    }
    return false;
}

function pickRepairBase(instance: unknown, luaClass: unknown): object | undefined {
    if (isLuaTable(instance)) {
        const instBase = rawget(instance, "BaseClass") as unknown;
        if (
            instBase !== undefined &&
            instBase !== null &&
            instBase !== luaClass &&
            !hasMetatableTarget(instBase, luaClass) &&
            !hasMetatableTarget(instBase, instBase)
        ) {
            return instBase as object;
        }
    }
    const modBase = (g.__otModifierSuperSnapshot ?? g.CDOTA_Modifier_Lua ?? g.C_DOTA_Modifier_Lua) as
        | object
        | undefined;
    const abBase = (g.CDOTA_Ability_Lua ?? g.C_DOTA_Ability_Lua) as object | undefined;
    const isMod =
        (modBase !== undefined && hasMetatableTarget(instance, modBase)) ||
        (g.CDOTA_Modifier_Lua !== undefined && hasMetatableTarget(instance, g.CDOTA_Modifier_Lua)) ||
        (g.C_DOTA_Modifier_Lua !== undefined && hasMetatableTarget(instance, g.C_DOTA_Modifier_Lua)) ||
        (isLuaTable(luaClass) &&
            (rawget(luaClass, "DeclareFunctions") !== undefined ||
                rawget(luaClass, "IsHidden") !== undefined));
    return isMod ? (modBase ?? abBase) : (abBase ?? modBase);
}

/**
 * Re-wraps global `ExtendInstance` whenever Valve's `init.lua` clobbers it on `script_reload`,
 * preventing self-referential `__index` cycles when `dota_ts_adapter` reuses class tables in place.
 */
export function installExtendInstanceCycleGuard(): void {
    if (typeof g.ExtendInstance !== "function" || g.ExtendInstance === g.__slWrappedExtendInstance) {
        return;
    }
    const prevExtend = g.ExtendInstance as (this: void, instance: any, luaClass: any) => any;
    const wrapped = function (this: void, instance: any, luaClass: any): any {
        if (instance !== undefined && luaClass !== undefined) {
            let base: object | undefined = undefined;
            if (isLuaTable(luaClass) && hasMetatableTarget(luaClass, luaClass)) {
                base = pickRepairBase(instance, luaClass);
                if (base !== undefined) {
                    setmetatable(luaClass, { __index: base });
                }
            }
            if (instance === luaClass || hasMetatableTarget(instance, luaClass)) {
                if (isLuaTable(luaClass) && getmetatable(luaClass) === undefined) {
                    if (base === undefined) {
                        base = pickRepairBase(instance, luaClass);
                    }
                    if (base !== undefined) {
                        setmetatable(luaClass, { __index: base });
                    }
                }
                if (isLuaTable(instance) && rawget(instance, "BaseClass") === luaClass) {
                    if (base === undefined) {
                        base = pickRepairBase(instance, luaClass);
                    }
                    if (base !== undefined) {
                        rawset(instance, "BaseClass", base);
                    }
                }
                return instance;
            }
        }
        return prevExtend(instance, luaClass);
    };
    g.__slWrappedExtendInstance = wrapped;
    g.ExtendInstance = wrapped;
}

export function repairAbilityMetatableCycles(abilityNames: readonly string[]): void {
    const abBase = g.CDOTA_Ability_Lua ?? g.C_DOTA_Ability_Lua;
    if (abBase === undefined) {
        return;
    }
    for (let i = 0; i < abilityNames.length; i++) {
        const cls = g[abilityNames[i]] as unknown;
        if (isLuaTable(cls) && hasMetatableTarget(cls, cls)) {
            setmetatable(cls, { __index: abBase });
        }
    }
}
