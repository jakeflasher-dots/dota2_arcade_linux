/**
 * Narrow, portable host boundary (`combat_runtime_host.ts`) separating reusable gameplay modules
 * (`core/*`, `items/*`, `omg/*`, `units/*`) from the top-level match shell (`GameMode.ts` or future `lotus_ascent`).
 * Also hosts pure combat-flag, reincarnation, wraith-delay, and timed-modifier purge helpers.
 */

import { UnitStateSoA, uEntIdx } from "./unit_state_soa";
import type { HeroPrecacheQueue } from "./hero_precache_queue";

export interface CombatRuntimeHost {
    readonly playerID: PlayerID;
    readonly runSeed: number;
    isCombatActive(): boolean;
    getPhase(): string;
    getCommander(): CDOTA_BaseNPC_Hero | undefined;
    isCommanderReady(): boolean;
    getSelectedCommanderUid(): string;
    getRound(): number;
    getAct(): number;
    getGold(): number;
    grantGold(amount: number, reason?: string): void;
    spendGold(amount: number): boolean;
    markNetDirty(mask: number): void;
    sendToast(msg: string, isError?: boolean): void;
    getPrecacheQueue(): HeroPrecacheQueue | undefined;
    getArenaCenter(): Vector;
    getHomeOrigin(): Vector;
    getSpawnedEnemies(): readonly CDOTA_BaseNPC[];
    getActiveBoss(): CDOTA_BaseNPC | undefined;
    isMirageDuelActive(): boolean;
    isManualControl(): boolean;
    getSelectedRpgAlloc(): unknown;
    onPermanentBuildCommitted?(): void;
    onOmgLoadoutMutated?(): void;
    invalidateSelectedUnit?(entIdx?: number): void;
    requestSelectedEffectsPush?(): void;
}

const hostBox = ((globalThis as { __otCombatRuntimeHostBox?: { host?: CombatRuntimeHost } }).__otCombatRuntimeHostBox ??=
    {});

export function registerRuntimeHost(host: CombatRuntimeHost): void {
    hostBox.host = host;
}

export function getRuntimeHost(): CombatRuntimeHost | undefined {
    return hostBox.host;
}

export function isCombatActive(): boolean {
    return (globalThis as { __otCombatActive?: boolean }).__otCombatActive === true;
}

export function setCombatActiveRaw(active: boolean): void {
    (globalThis as { __otCombatActive?: boolean }).__otCombatActive = active;
}

export function isProtectedUnitModifierName(modName: string): boolean {
    return (
        modName.indexOf("mod_ot_u_") === 0 ||
        modName === "modifier_kez_katana" ||
        modName === "modifier_kez_sai"
    );
}

/** Destroys every timed (`GetDuration() > 0`) combat modifier on `cmd`, preserving permanent passives/blessings and phase pulses. */
export function purgeCommanderTimedCombatModifiers(cmd: CDOTA_BaseNPC | undefined): void {
    if (cmd === undefined || cmd.IsNull()) return;
    if (cmd.HasModifier("modifier_slark_dark_pact")) {
        const dpAb = cmd.FindAbilityByName("slark_dark_pact");
        if (dpAb !== undefined && !dpAb.IsNull() && dpAb.GetLevel() <= 0) {
            dpAb.SetLevel(1);
        }
    }
    for (let pass = 0; pass < 2; pass++) {
        const mods = cmd.FindAllModifiers();
        let destroyedAny = false;
        for (let i = 0; i < mods.length; i++) {
            const m = mods[i];
            if (m === undefined || m.IsNull()) continue;
            if (pass === 0) {
                const icdMod = m as CDOTA_Buff & { resetRefreshablePassiveIcd?: () => void };
                if (typeof icdMod.resetRefreshablePassiveIcd === "function") {
                    icdMod.resetRefreshablePassiveIcd();
                }
            }
            if (m.IsNull() || m.GetDuration() <= 0) continue;
            const nm = m.GetName();
            if (nm === "" || nm === "modifier_ot_phase_pulse" || isProtectedUnitModifierName(nm)) {
                continue;
            }
            m.Destroy();
            destroyedAny = true;
        }
        if (!destroyedAny) break;
    }
}

export function isHeroReincarnating(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull() || u.IsAlive()) {
        return false;
    }
    const eIdx = uEntIdx(u);
    const lastDeathAt = eIdx >= 0 ? (UnitStateSoA.lastDeathFrameTime[eIdx] ?? -99) : -99;
    const now = GameRules.GetGameTime();
    if (u.IsReincarnating()) {
        return lastDeathAt <= 0 || now - lastDeathAt <= 6.5;
    }
    if (eIdx < 0) {
        return false;
    }
    if (lastDeathAt <= 0 || now - lastDeathAt > 0.15) {
        return false;
    }
    if (u.HasModifier("modifier_skeleton_king_reincarnation_scepter_active")) {
        return false;
    }
    const willReinc = (u as CDOTA_BaseNPC_Hero & { WillReincarnate?: () => boolean }).WillReincarnate;
    if (typeof willReinc !== "function" || willReinc.call(u) !== true) {
        return false;
    }
    if (u.HasModifier("modifier_item_aegis")) {
        return true;
    }
    const dirgeAb = u.FindAbilityByName("undying_ceaseless_dirge");
    if (dirgeAb !== undefined && !dirgeAb.IsNull() && dirgeAb.GetLevel() > 0 && dirgeAb.IsCooldownReady()) {
        return true;
    }
    const wkAb = u.FindAbilityByName("skeleton_king_reincarnation");
    if (
        wkAb !== undefined &&
        !wkAb.IsNull() &&
        wkAb.GetLevel() > 0 &&
        wkAb.IsCooldownReady() &&
        u.GetMana() >= wkAb.GetManaCost(-1)
    ) {
        return true;
    }
    return false;
}

export function isUnitInWraithDelay(u: CDOTA_BaseNPC | undefined): boolean {
    if (u === undefined || u.IsNull() || !u.IsAlive()) {
        return false;
    }
    return (
        u.HasModifier("modifier_skeleton_king_reincarnation_scepter_active") ||
        u.HasModifier("modifier_ot_helm_wraith") ||
        u.HasModifier("mod_ot_u_wraith_soul_form")
    );
}

export function stripWraithDelayModifiers(u: CDOTA_BaseNPC | undefined): void {
    if (u === undefined || u.IsNull()) {
        return;
    }
    if (u.HasModifier("mod_ot_u_wraith_soul_form")) {
        const wMod = u.FindModifierByName("mod_ot_u_wraith_soul_form") as
            | (CDOTA_Buff & { suppressDestroyBurst?: boolean })
            | undefined;
        if (wMod !== undefined && !wMod.IsNull()) {
            wMod.suppressDestroyBurst = true;
        }
        u.RemoveModifierByName("mod_ot_u_wraith_soul_form");
    }
    if (u.HasModifier("modifier_skeleton_king_reincarnation_scepter_active")) {
        u.RemoveModifierByName("modifier_skeleton_king_reincarnation_scepter_active");
    }
    if (u.HasModifier("modifier_ot_helm_wraith")) {
        u.RemoveModifierByName("modifier_ot_helm_wraith");
    }
}

export function clearArray<T>(arr: T[]): void {
    while (arr.length > 0) {
        arr.pop();
    }
}
