import { getRuntimeHost } from "./combat_runtime_host";
import { safeRemoveEntity } from "./entity_lifecycle";
import { acquireNoDraw, releaseNoDraw } from "./nodraw_lease";
import {
    UnitFlag,
    hasEntFlag,
    hasUnitFlag,
    setUnitFlag,
    clearUnitFlag,
    isHeroTargetEligible,
    uEntIdx,
} from "./unit_state_soa";
import { cleanupUnitAttachments, dressSpawnedIllusionOrClone, syncUnitVisibility } from "../units/unit_dresser";

const FUR_ARMY_PARK_OFFSET_X = 0;
const FUR_ARMY_PARK_OFFSET_Y = -4864;
const FUR_ARMY_PARK_OFFSET_Z = 0;

function resolveFurArmyParkCoords(): LuaMultiReturn<[number, number, number]> {
    const host = getRuntimeHost();
    if (host !== undefined) {
        const home = host.getHomeOrigin();
        return $multi(
            home.x + FUR_ARMY_PARK_OFFSET_X,
            home.y + FUR_ARMY_PARK_OFFSET_Y,
            home.z + FUR_ARMY_PARK_OFFSET_Z,
        );
    }
    return $multi(0, -4864, 128);
}

function resolveLiveFurArmyHost(fallback?: FurArmyHostLike): FurArmyHostLike | undefined {
    const host = getRuntimeHost();
    if (host !== undefined) {
        return { phase: host.getPhase(), commanderHero: host.getCommander() };
    }
    return fallback;
}

const MOD_FUR_SOLDIER = "modifier_monkey_king_fur_army_soldier";
const MOD_FUR_IN_POS = "modifier_monkey_king_fur_army_soldier_in_position";
const MOD_FUR_HIDDEN = "modifier_monkey_king_fur_army_soldier_hidden";
const MOD_FUR_INACTIVE = "modifier_monkey_king_fur_army_soldier_inactive";
const MOD_FUR_THINKER = "modifier_monkey_king_fur_army_thinker";

export interface FurArmyHostLike {
    readonly phase: string;
    readonly commanderHero?: CDOTA_BaseNPC_Hero;
}

interface FurArmyGuardGlobalState {
    soldiers: Record<number, CDOTA_BaseNPC | undefined>;
    ownerOf: Record<number, CDOTA_BaseNPC | undefined>;
    thinkerUntilByOwner: Record<number, number | undefined>;
    pendingGcBySoldier: Record<number, { soldier: CDOTA_BaseNPC; owner: CDOTA_BaseNPC; removeAt: number } | undefined>;
    lastAttackAtBySoldier: Record<number, number | undefined>;
    gcThinkScheduled: boolean;
    attackDriverScheduled: boolean;
}

function getGuardState(): FurArmyGuardGlobalState {
    const g = globalThis as unknown as { __otFurArmyGuard?: FurArmyGuardGlobalState };
    if (g.__otFurArmyGuard === undefined) {
        g.__otFurArmyGuard = {
            soldiers: {},
            ownerOf: {},
            thinkerUntilByOwner: {},
            pendingGcBySoldier: {},
            lastAttackAtBySoldier: {},
            gcThinkScheduled: false,
            attackDriverScheduled: false,
        };
    } else {
        g.__otFurArmyGuard.lastAttackAtBySoldier ??= {};
        g.__otFurArmyGuard.attackDriverScheduled ??= false;
    }
    return g.__otFurArmyGuard;
}

function safeRemoveSoldierEntity(soldier: CDOTA_BaseNPC): void {
    if (soldier.IsNull()) return;
    const sIdx = uEntIdx(soldier);
    const st = getGuardState();
    if (sIdx >= 0) {
        st.soldiers[sIdx] = undefined;
        st.ownerOf[sIdx] = undefined;
        st.pendingGcBySoldier[sIdx] = undefined;
        st.lastAttackAtBySoldier[sIdx] = undefined;
    }
    soldier.AddNoDraw();
    safeRemoveEntity(soldier, true);
}

export function isFurArmyModifierName(modName: string | undefined): boolean {
    return (
        modName === MOD_FUR_HIDDEN ||
        modName === MOD_FUR_INACTIVE ||
        modName === MOD_FUR_IN_POS ||
        modName === MOD_FUR_SOLDIER
    );
}

export function isDormantFurArmyModifierName(modName: string | undefined): boolean {
    return modName === MOD_FUR_HIDDEN || modName === MOD_FUR_INACTIVE;
}

export function hasAnyFurArmyModifier(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull()) return false;
    return (
        u.HasModifier(MOD_FUR_HIDDEN) ||
        u.HasModifier(MOD_FUR_INACTIVE) ||
        u.HasModifier(MOD_FUR_IN_POS) ||
        u.HasModifier(MOD_FUR_SOLDIER)
    );
}

export function hasDormantFurArmyModifier(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull()) return false;
    return u.HasModifier(MOD_FUR_HIDDEN) || u.HasModifier(MOD_FUR_INACTIVE);
}

export function isFurArmySoldierUnit(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull()) return false;
    if (hasAnyFurArmyModifier(u)) return true;
    const sIdx = uEntIdx(u);
    return sIdx >= 0 && getGuardState().soldiers[sIdx] === u;
}

function stampSoldierOwner(sIdx: number, owner: CDOTA_BaseNPC): void {
    if (sIdx < 0) return;
    const oIdx = uEntIdx(owner);
    if (oIdx < 0) return;
    if (hasUnitFlag(oIdx, UnitFlag.IS_COMMANDER | UnitFlag.COMMANDER_OWNED)) {
        setUnitFlag(sIdx, UnitFlag.COMMANDER_OWNED);
    } else {
        clearUnitFlag(sIdx, UnitFlag.COMMANDER_OWNED);
    }
}

// Native entity slots are reused. Old ownership and scheduled removals
// must never follow an index to a different body.
function bindSoldier(st: FurArmyGuardGlobalState, sIdx: number, soldier: CDOTA_BaseNPC): void {
    if (st.soldiers[sIdx] === soldier) return;
    st.soldiers[sIdx] = soldier;
    st.ownerOf[sIdx] = undefined;
    st.pendingGcBySoldier[sIdx] = undefined;
    st.lastAttackAtBySoldier[sIdx] = undefined;
}

function resolveSoldierOwner(
    soldier: CDOTA_BaseNPC,
    explicitCasterIdx?: number,
): CDOTA_BaseNPC | undefined {
    if (soldier.IsNull()) return undefined;
    const sIdx = uEntIdx(soldier);
    const st = getGuardState();
    if (sIdx >= 0) {
        bindSoldier(st, sIdx, soldier);
    }

    if (explicitCasterIdx !== undefined && explicitCasterIdx > 0) {
        const expEnt = EntIndexToHScript(explicitCasterIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
        if (expEnt !== undefined && !expEnt.IsNull() && expEnt !== soldier) {
            if (sIdx >= 0) st.ownerOf[sIdx] = expEnt;
            stampSoldierOwner(sIdx, expEnt);
            return expEnt;
        }
    }

    if (sIdx >= 0) {
        const saved = st.ownerOf[sIdx];
        // An older script_reload snapshot can still hold a numeric index.
        if (saved && typeof saved !== "number" && !saved.IsNull()) {
            stampSoldierOwner(sIdx, saved);
            return saved;
        }
        st.ownerOf[sIdx] = undefined;
    }

    const own = (soldier.GetOwnerEntity() ?? soldier.GetOwner()) as CDOTA_BaseNPC | undefined;
    if (own !== undefined && !own.IsNull() && own !== soldier) {
        if (sIdx >= 0) st.ownerOf[sIdx] = own;
        stampSoldierOwner(sIdx, own);
        return own;
    }

    for (const mName of [MOD_FUR_HIDDEN, MOD_FUR_SOLDIER, MOD_FUR_IN_POS, MOD_FUR_INACTIVE]) {
        const m = soldier.FindModifierByName(mName);
        if (m !== undefined && !m.IsNull()) {
            const caster = m.GetCaster() as CDOTA_BaseNPC | undefined;
            if (caster !== undefined && !caster.IsNull() && caster !== soldier) {
                if (sIdx >= 0) st.ownerOf[sIdx] = caster;
                stampSoldierOwner(sIdx, caster);
                return caster;
            }
        }
    }
    return undefined;
}

export function parkAndHideDormantSoldier(soldier: CDOTA_BaseNPC | undefined): void {
    if (soldier === undefined || soldier.IsNull()) return;
    const sIdx = uEntIdx(soldier);
    if (sIdx >= 0) {
        const st = getGuardState();
        bindSoldier(st, sIdx, soldier);
        st.lastAttackAtBySoldier[sIdx] = undefined;
    }
    acquireNoDraw(soldier, "fur_army_hidden");
    soldier.AddNoDraw();
    cleanupUnitAttachments(soldier);
    syncUnitVisibility(soldier, true);
    soldier.SetIdleAcquire(false);
    soldier.SetForceAttackTarget(undefined);
    const cur = soldier.GetAbsOrigin();
    const [parkX, parkY, parkZ] = resolveFurArmyParkCoords();
    if (math.abs(cur.x - parkX) > 48 || math.abs(cur.y - parkY) > 48) {
        soldier.SetAbsOrigin(Vector(parkX, parkY, parkZ));
    }
}

function isHostOwnedUnit(gmHost: FurArmyHostLike | undefined, u: CDOTA_BaseNPC): boolean {
    return u === gmHost?.commanderHero;
}

function shouldAllowActiveFurArmySoldier(
    gmHost: FurArmyHostLike | undefined,
    owner: CDOTA_BaseNPC | undefined,
): boolean {
    if (owner === undefined || owner.IsNull() || !owner.IsAlive()) return false;
    if (hasEntFlag(owner, UnitFlag.DEFEATED | UnitFlag.BANISHED)) return false;
    if (gmHost === undefined) return false;
    if (gmHost.phase === "COMBAT" || gmHost.phase === "MILESTONE_COMBAT") {
        return true;
    }
    // Outside combat (`PREP` / Sanctuary), only allow active Fur Army soldiers when Commander manually casts Wukong's Command (creates ring thinker); suppress passive Aghs spawns on Sanctuary court.
    if (owner === gmHost.commanderHero) {
        const oIdx = owner.entindex() as number;
        const now = GameRules.GetGameTime();
        if ((getGuardState().thinkerUntilByOwner[oIdx] ?? 0) >= now) {
            return true;
        }
    }
    return false;
}

export function syncFurArmySoldierState(
    gmHost: FurArmyHostLike | undefined,
    soldier: CDOTA_BaseNPC | undefined,
): void {
    if (soldier === undefined || soldier.IsNull()) return;
    if (isHostOwnedUnit(gmHost, soldier)) return;

    const owner = resolveSoldierOwner(soldier);
    const dormant = hasDormantFurArmyModifier(soldier) || (!soldier.HasModifier(MOD_FUR_SOLDIER) && !soldier.HasModifier(MOD_FUR_IN_POS));
    if (dormant || !shouldAllowActiveFurArmySoldier(gmHost, owner)) {
        parkAndHideDormantSoldier(soldier);
        return;
    }

    // Active combat / manual practice cast soldier: reveal and match owner's dressed hero visuals.
    releaseNoDraw(soldier, "post_spawn_hero");
    releaseNoDraw(soldier, "fur_army_hidden");
    dressSpawnedIllusionOrClone(soldier, owner, gmHost?.commanderHero);
    syncUnitVisibility(soldier, false);
    const sIdx = uEntIdx(soldier);
    const isCmdOwnedSoldier =
        owner !== undefined &&
        !owner.IsNull() &&
        (owner === gmHost?.commanderHero ||
            hasEntFlag(owner, UnitFlag.IS_COMMANDER) ||
            (sIdx >= 0 && hasUnitFlag(sIdx, UnitFlag.COMMANDER_OWNED)));
    if (isCmdOwnedSoldier) {
        if (sIdx >= 0) {
            setUnitFlag(sIdx, UnitFlag.COMMANDER_OWNED);
        }
        (globalThis as unknown as { __otSyncPakItemHooks?: (u: CDOTA_BaseNPC) => void }).__otSyncPakItemHooks?.(
            soldier,
        );
    }
    ensureSoldierAttackDriverScheduled();
}

function pickNearestCreatureHeroForSoldier(
    soldier: CDOTA_BaseNPC,
    ownerPos: Vector,
    leadershipRadSq: number,
    atkRange: number,
): CDOTA_BaseNPC | undefined {
    const sPos = soldier.GetAbsOrigin();
    const enemies = FindUnitsInRadius(
        soldier.GetTeamNumber(),
        sPos,
        undefined,
        atkRange,
        UnitTargetTeam.ENEMY,
        UnitTargetType.HERO + UnitTargetType.BASIC,
        UnitTargetFlags.MAGIC_IMMUNE_ENEMIES,
        FindOrder.CLOSEST,
        false,
    );
    let best: CDOTA_BaseNPC | undefined;
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (
            e === undefined ||
            e.IsNull() ||
            !e.IsAlive() ||
            e.IsInvulnerable() ||
            e.IsAttackImmune() ||
            e.IsOutOfGame() ||
            hasEntFlag(
                e,
                UnitFlag.DEFEATED |
                    UnitFlag.BANISHED |
                    UnitFlag.COSMETIC_PROP |
                    UnitFlag.OMG_PROXY,
            )
        ) {
            continue;
        }
        // Native C++ Fur Army already strikes `IsRealHero()` targets inside soldier reach:
        if (e.IsRealHero()) {
            return undefined;
        }
        if (best === undefined && isHeroTargetEligible(e)) {
            const ep = e.GetAbsOrigin();
            const dx = ep.x - ownerPos.x;
            const dy = ep.y - ownerPos.y;
            if (dx * dx + dy * dy <= leadershipRadSq) {
                best = e;
            }
        }
    }
    return best;
}

function stepActiveFurArmySoldierAttacks(): boolean {
    const st = getGuardState();
    const liveGm = resolveLiveFurArmyHost();
    const now = GameRules.GetGameTime();
    let anyActive = false;

    for (const key in st.soldiers) {
        const sIdx = tonumber(key);
        if (sIdx === undefined) continue;
        const s = st.soldiers[sIdx];
        if (s === undefined || s.IsNull()) {
            st.soldiers[sIdx] = undefined;
            st.ownerOf[sIdx] = undefined;
            st.lastAttackAtBySoldier[sIdx] = undefined;
            continue;
        }
        if (hasDormantFurArmyModifier(s) || !s.IsAlive()) {
            continue;
        }
        const inPos = s.HasModifier(MOD_FUR_IN_POS);
        if (!inPos && !s.HasModifier(MOD_FUR_SOLDIER)) {
            continue;
        }
        const owner = resolveSoldierOwner(s);
        if (!shouldAllowActiveFurArmySoldier(liveGm, owner) || owner === undefined || owner.IsNull()) {
            continue;
        }
        anyActive = true;
        if (!inPos || s.IsStunned() || s.IsDisarmed()) {
            continue;
        }
        const ultAb = owner.FindAbilityByName("monkey_king_wukongs_command");
        const rawRate = ultAb !== undefined && !ultAb.IsNull() ? ultAb.GetSpecialValueFor("attack_speed") : 0;
        const atkInterval = rawRate > 0.35 ? rawRate : 1.1;
        if (now - (st.lastAttackAtBySoldier[sIdx] ?? -10) < atkInterval) {
            continue;
        }
        const rawLeadRad = ultAb !== undefined && !ultAb.IsNull() ? ultAb.GetSpecialValueFor("leadership_radius") : 0;
        const leadRad = (rawLeadRad > 100 ? rawLeadRad : 750) + 140;
        const atkRange = math.max(300, s.Script_GetAttackRange()) + 40;
        const best = pickNearestCreatureHeroForSoldier(s, owner.GetAbsOrigin(), leadRad * leadRad, atkRange);
        if (best !== undefined) {
            st.lastAttackAtBySoldier[sIdx] = now;
            s.FaceTowards(best.GetAbsOrigin());
            s.StartGesture(GameActivity.DOTA_ATTACK);
            s.PerformAttack(best, true, true, true, false, false, false, false);
        }
    }
    return anyActive;
}

function ensureSoldierAttackDriverScheduled(): void {
    const st = getGuardState();
    if (st.attackDriverScheduled) return;
    const mode = GameRules.GetGameModeEntity();
    if (mode === undefined || mode.IsNull()) return;
    st.attackDriverScheduled = true;
    mode.SetContextThink(
        "OtFurArmyCreatureAttackDriver",
        () => {
            if (stepActiveFurArmySoldierAttacks()) {
                return 0.25;
            }
            getGuardState().attackDriverScheduled = false;
            return undefined;
        },
        0.25,
    );
}

function scheduleDeferredGcThink(delay = 0.06): void {
    const st = getGuardState();
    if (st.gcThinkScheduled) return;
    const mode = GameRules.GetGameModeEntity();
    if (mode === undefined || mode.IsNull()) return;
    st.gcThinkScheduled = true;
    mode.SetContextThink(
        "OtFurArmyGcThink",
        () => {
            const cur = getGuardState();
            cur.gcThinkScheduled = false;
            const now = GameRules.GetGameTime();
            const pendingKeys: number[] = [];
            for (const key in cur.pendingGcBySoldier) {
                const nKey = tonumber(key);
                if (nKey !== undefined && cur.pendingGcBySoldier[nKey] !== undefined) {
                    pendingKeys.push(nKey);
                }
            }
            let earliestRemaining = 0;
            for (let i = 0; i < pendingKeys.length; i++) {
                const sIdx = pendingKeys[i];
                const job = cur.pendingGcBySoldier[sIdx];
                if (!job || typeof job === "number") {
                    cur.pendingGcBySoldier[sIdx] = undefined;
                    continue;
                }
                const rem = (job.removeAt ?? 0) - now;
                if (rem > 0.001) {
                    if (earliestRemaining === 0 || rem < earliestRemaining) {
                        earliestRemaining = rem;
                    }
                    continue;
                }
                cur.pendingGcBySoldier[sIdx] = undefined;
                const ent = job.soldier;
                if (cur.soldiers[sIdx] !== ent) continue;
                if (ent.IsNull()) {
                    cur.soldiers[sIdx] = undefined;
                    cur.ownerOf[sIdx] = undefined;
                    cur.lastAttackAtBySoldier[sIdx] = undefined;
                    continue;
                }
                const currentOwner = cur.ownerOf[sIdx];
                if (currentOwner && currentOwner !== job.owner) continue;
                if (job.owner.IsNull() || !job.owner.HasAbility("monkey_king_wukongs_command")) {
                    safeRemoveSoldierEntity(ent);
                }
            }
            if (earliestRemaining > 0) {
                scheduleDeferredGcThink(math.max(0.03, earliestRemaining));
            }
            return undefined;
        },
        math.max(0.03, delay),
    );
}

export function onModifierGainedFilter(
    gmHost: FurArmyHostLike | undefined,
    ev: ModifierGainedFilterEvent,
): void {
    const modName = ev.name_const;
    const casterIdx = (ev.entindex_caster_const ?? -1) as number;
    if (modName === MOD_FUR_THINKER) {
        if (casterIdx > 0) {
            getGuardState().thinkerUntilByOwner[casterIdx] = GameRules.GetGameTime() + 18.0;
        }
        ensureSoldierAttackDriverScheduled();
        return;
    }
    if (!isFurArmyModifierName(modName)) return;

    const parentIdx = (ev.entindex_parent_const ?? -1) as number;
    if (parentIdx <= 0) return;
    const parent = EntIndexToHScript(parentIdx as EntityIndex) as CDOTA_BaseNPC | undefined;
    if (parent === undefined || parent.IsNull() || isHostOwnedUnit(gmHost, parent)) return;

    const owner = resolveSoldierOwner(parent, casterIdx);
    const dormantIncoming = isDormantFurArmyModifierName(modName);
    if (dormantIncoming || !shouldAllowActiveFurArmySoldier(gmHost, owner)) {
        acquireNoDraw(parent, "fur_army_hidden");
        parent.AddNoDraw();
        syncUnitVisibility(parent, true);
    }

    parent.SetContextThink(
        "OtFurArmyModSync",
        () => {
            if (parent.IsNull()) return undefined;
            const liveGm = resolveLiveFurArmyHost(gmHost);
            syncFurArmySoldierState(liveGm, parent);
            return undefined;
        },
        0.03,
    );
}

/**
 * Checks a freshly spawned `npc_dota_hero_monkey_king` before its soldier modifiers finish binding.
 * Returns `true` when already positively identified as a Fur Army soldier on spawn tick `0`.
 */
export function inspectSpawnedMonkeyKing(
    gmHost: FurArmyHostLike,
    npc: CDOTA_BaseNPC,
): boolean {
    if (npc.IsNull() || npc.GetUnitName() !== "npc_dota_hero_monkey_king") return false;
    if (isHostOwnedUnit(gmHost, npc)) return false;

    const own = (npc.GetOwnerEntity() ?? npc.GetOwner()) as CDOTA_BaseNPC | undefined;
    const hasFurMod = hasAnyFurArmyModifier(npc);
    const hasExternalOwner =
        own !== undefined &&
        !own.IsNull() &&
        own !== npc &&
        !npc.IsIllusion() &&
        !npc.IsTempestDouble();

    if (hasFurMod || hasExternalOwner) {
        resolveSoldierOwner(npc, hasExternalOwner ? (own.entindex() as number) : undefined);
        if (hasDormantFurArmyModifier(npc) || !shouldAllowActiveFurArmySoldier(gmHost, own)) {
            parkAndHideDormantSoldier(npc);
        }
        npc.SetContextThink(
            "OtFurArmySpawnSync",
            () => {
                if (!npc.IsNull()) {
                    const liveGm = resolveLiveFurArmyHost(gmHost);
                    syncFurArmySoldierState(liveGm, npc);
                }
                return undefined;
            },
            0.03,
        );
        return true;
    }

    // `CDOTA_Ability_MonkeyKing_FurArmy` sometimes attaches `_hidden` / owner after `npc_spawned` returns:
    npc.SetContextThink(
        "OtFurArmySpawnVerify",
        () => {
            if (npc.IsNull()) return undefined;
            const liveGm = resolveLiveFurArmyHost(gmHost);
            if (isHostOwnedUnit(liveGm, npc)) return undefined;
            if (isFurArmySoldierUnit(npc)) {
                syncFurArmySoldierState(liveGm, npc);
            }
            return undefined;
        },
        0.03,
    );
    return false;
}

function collectOwnerSoldiers(
    owner: CDOTA_BaseNPC,
    out: CDOTA_BaseNPC[],
): void {
    const seen: Record<number, true | undefined> = {};
    const pushUnique = (u: CDOTA_BaseNPC): void => {
        const sIdx = uEntIdx(u);
        if (sIdx < 0 || seen[sIdx]) return;
        seen[sIdx] = true;
        out.push(u);
    };

    const st = getGuardState();
    for (const key in st.soldiers) {
        const sIdx = tonumber(key);
        if (sIdx === undefined) continue;
        const s = st.soldiers[sIdx];
        if (s === undefined || s.IsNull()) {
            st.soldiers[sIdx] = undefined;
            st.ownerOf[sIdx] = undefined;
            continue;
        }
        if (st.ownerOf[sIdx] === owner || s.GetOwnerEntity() === owner || s.GetOwner() === owner) {
            pushUnique(s);
        }
    }

    const mkList = Entities.FindAllByClassname("npc_dota_hero_monkey_king") as CDOTA_BaseNPC[];
    for (let i = 0; i < mkList.length; i++) {
        const s = mkList[i];
        if (s === undefined || s.IsNull() || s === owner) continue;
        if (!hasAnyFurArmyModifier(s) && st.soldiers[uEntIdx(s)] !== s) continue;
        if (resolveSoldierOwner(s) === owner) {
            pushUnique(s);
        }
    }
}

/**
 * Strips `monkey_king_wukongs_command` from a hero/unit that is about to be deleted,
 * hides its Fur Army soldiers immediately on tick `0`, and schedules C++-safe `UTIL_Remove`
 * `0.06s` later once C++ finishes tearing down `CDOTA_Ability_MonkeyKing_FurArmy`.
 */
export function onOwnerEntityWillBeRemoved(owner: CBaseEntity | undefined): void {
    if (owner === undefined || owner.IsNull()) return;
    const ownerNpc = owner as CDOTA_BaseNPC;
    if (typeof ownerNpc.GetUnitName !== "function") return;
    const ownerIdx = owner.entindex() as number;
    const st = getGuardState();
    const ab = ownerNpc.FindAbilityByName("monkey_king_wukongs_command");
    // All soldier spawn paths register before resolving an owner. Keep
    // the fallback scan for late attachments and already-removed abilities.
    if ((!ab || ab.IsNull()) && st.thinkerUntilByOwner[ownerIdx] === undefined &&
        next(st.soldiers)[0] === undefined && !ownerNpc.HasModifier(MOD_FUR_THINKER)) return;
    st.thinkerUntilByOwner[ownerIdx] = undefined;

    const owned: CDOTA_BaseNPC[] = [];
    collectOwnerSoldiers(ownerNpc, owned);
    const removeAt = GameRules.GetGameTime() + 0.06;
    for (let i = 0; i < owned.length; i++) {
        const s = owned[i];
        const sIdx = uEntIdx(s);
        parkAndHideDormantSoldier(s);
        if (sIdx >= 0) {
            st.pendingGcBySoldier[sIdx] = { soldier: s, owner: ownerNpc, removeAt };
        }
    }

    if (ab !== undefined && !ab.IsNull()) {
        ab.SetActivated(false);
        ab.SetLevel(0);
        ownerNpc.RemoveAbilityByHandle(ab);
    }
    ownerNpc.RemoveModifierByName(MOD_FUR_THINKER);

    if (owned.length > 0) {
        scheduleDeferredGcThink();
    }
}

/** Hides & queues GC for a still-living owner whose `monkey_king_wukongs_command` is being replaced in OMG. */
export function onOwnerAbilityRemoving(owner: CDOTA_BaseNPC | undefined): void {
    if (owner === undefined || owner.IsNull()) return;
    const ownerIdx = owner.entindex() as number;
    const st = getGuardState();
    st.thinkerUntilByOwner[ownerIdx] = undefined;
    owner.RemoveModifierByName(MOD_FUR_THINKER);

    const owned: CDOTA_BaseNPC[] = [];
    collectOwnerSoldiers(owner, owned);
    const removeAt = GameRules.GetGameTime() + 0.06;
    for (let i = 0; i < owned.length; i++) {
        const s = owned[i];
        const sIdx = uEntIdx(s);
        parkAndHideDormantSoldier(s);
        if (sIdx >= 0) {
            st.pendingGcBySoldier[sIdx] = { soldier: s, owner, removeAt };
        }
    }
    if (owned.length > 0) {
        scheduleDeferredGcThink();
    }
}

export function scheduleOwnerFurArmyGC(owner: CDOTA_BaseNPC | undefined): void {
    onOwnerAbilityRemoving(owner);
}

/** Sweeps orphaned soldiers (whose owner is dead/missing or lost `monkey_king_wukongs_command`) and hides/parks all dormant soldiers. */
export function sweepAndHideAllFurArmySoldiers(gmHost: FurArmyHostLike): void {
    const st = getGuardState();
    const isCombat = gmHost.phase === "COMBAT" || gmHost.phase === "MILESTONE_COMBAT";
    if (!isCombat) {
        for (const k in st.thinkerUntilByOwner) {
            const n = tonumber(k);
            if (n !== undefined) st.thinkerUntilByOwner[n] = undefined;
        }
    }

    const mkList = Entities.FindAllByClassname("npc_dota_hero_monkey_king") as CDOTA_BaseNPC[];
    for (let i = 0; i < mkList.length; i++) {
        const s = mkList[i];
        if (s === undefined || s.IsNull()) continue;
        if (isHostOwnedUnit(gmHost, s)) continue;
        if (!isFurArmySoldierUnit(s)) continue;

        const sIdx = uEntIdx(s);
        const pendingJob = sIdx >= 0 ? st.pendingGcBySoldier[sIdx] : undefined;
        if (pendingJob !== undefined && pendingJob.soldier === s) {
            parkAndHideDormantSoldier(s);
            scheduleDeferredGcThink(math.max(0.03, (pendingJob.removeAt ?? 0) - GameRules.GetGameTime()));
            continue;
        }
        const owner = resolveSoldierOwner(s);
        const ownerHasUlt =
            owner !== undefined && !owner.IsNull() && owner.HasAbility("monkey_king_wukongs_command");
        const ownerStillRegistered =
            owner !== undefined && !owner.IsNull() && isHostOwnedUnit(gmHost, owner);

        if (owner === undefined || owner.IsNull() || !ownerHasUlt) {
            safeRemoveSoldierEntity(s);
        } else if (!isCombat && !ownerStillRegistered) {
            onOwnerEntityWillBeRemoved(owner);
        } else {
            parkAndHideDormantSoldier(s);
        }
    }
}
