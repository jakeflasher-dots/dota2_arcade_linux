/**
 * Bounded 4-slot duel body lifecycle + inert stock ownership hero manager for Stamina Lab.
 * Never calls raw UTIL_Remove; reuses fallen bodies via RespawnUnit and hides parked bodies via nodraw_lease.
 */

import { acquireNoDraw, releaseNoDraw } from "../core/nodraw_lease";
import { resetUnitSoA, uEntIdx, UnitStateSoA } from "../core/unit_state_soa";
import { reloadable } from "../lib/tstl-utils";
import { SL_DISPLAY_STATE_ENUM, SL_MODIFIER_NAMES } from "../shared/display_types";
import { SL_ABILITY_NAMES, SL_ARENA, SL_COMBAT } from "../shared/tuning_generated";

type AnchorKey = keyof typeof SL_ARENA.anchors;

interface StaminaDisplayModifierHandle extends CDOTA_Buff {
    syncDisplay(
        current: number,
        max: number,
        state: number,
        barIndex: number,
        rev: number,
        forceNow: boolean,
    ): void;
}

interface CalibrationDefensesModifierHandle extends CDOTA_Buff {
    setCalibrationDefenses(armor: number, magicResistPct: number): void;
}

const TRANSIENT_MODIFIER_NAMES: readonly string[] = [
    SL_MODIFIER_NAMES.momentum,
    SL_MODIFIER_NAMES.deflectSlow,
    SL_MODIFIER_NAMES.stun,
    SL_MODIFIER_NAMES.silence,
    SL_MODIFIER_NAMES.exposed,
    SL_MODIFIER_NAMES.recovery,
];

export interface CommanderBodyOverrides {
    maxHp?: number;
    bat?: number;
    moveSpeed?: number;
    facing?: Vector;
}

const ALL_SIDES: readonly SlSide[] = ["commander", "enemy"];
const ALL_FORMS: readonly SlForm[] = ["melee", "ranged"];

function getUnitIdForSlot(side: SlSide, form: SlForm): string {
    if (side === "commander") {
        return form === "melee"
            ? SL_COMBAT.units.commander.meleeUnitId
            : SL_COMBAT.units.commander.rangedUnitId;
    }
    return form === "melee"
        ? SL_COMBAT.units.enemy.meleeUnitId
        : SL_COMBAT.units.enemy.rangedUnitId;
}

function getHoldAnchorKey(side: SlSide, form: SlForm): AnchorKey {
    if (side === "commander") {
        return form === "melee" ? "holdCommanderMelee" : "holdCommanderRanged";
    }
    return form === "melee" ? "holdEnemyMelee" : "holdEnemyRanged";
}

@reloadable
export class SlActorManager {
    private parkedHero: CDOTA_BaseNPC_Hero | undefined;
    private parkedHeroEntIdx = -1;

    private slots: Record<SlSide, Record<SlForm, CDOTA_BaseNPC | undefined>> = {
        commander: { melee: undefined, ranged: undefined },
        enemy: { melee: undefined, ranged: undefined },
    };

    private slotEntIdx: Record<SlSide, Record<SlForm, number>> = {
        commander: { melee: -1, ranged: -1 },
        enemy: { melee: -1, ranged: -1 },
    };

    private activeUnit: Record<SlSide, CDOTA_BaseNPC | undefined> = {
        commander: undefined,
        enemy: undefined,
    };

    private activeForm: Record<SlSide, SlForm> = {
        commander: "melee",
        enemy: "melee",
    };

    private anchorCache: Record<string, Vector | undefined> = {};
    private selectionPulseSeq = 0;
    private cameraSnapPending = false;

    public resolveAnchors(): void {
        const anchors = SL_ARENA.anchors;
        for (const key in anchors) {
            const spec = anchors[key as AnchorKey];
            const ent = Entities.FindByName(undefined, spec.name);
            if (ent !== undefined && !ent.IsNull()) {
                this.anchorCache[key] = ent.GetAbsOrigin();
            } else {
                this.anchorCache[key] = Vector(spec.pos[0], spec.pos[1], spec.pos[2]);
            }
        }
    }

    public getAnchorPos(key: AnchorKey): Vector {
        const cached = this.anchorCache[key];
        if (cached !== undefined) {
            return cached;
        }
        const spec = SL_ARENA.anchors[key];
        const v = Vector(spec.pos[0], spec.pos[1], spec.pos[2]);
        this.anchorCache[key] = v;
        return v;
    }

    public bindAndParkOwnershipHero(hero: CDOTA_BaseNPC_Hero): boolean {
        if (hero.IsNull() || this.isKnownLabBody(hero)) {
            return false;
        }
        const idx = uEntIdx(hero);
        if (idx < 0) {
            return false;
        }
        this.parkedHero = hero;
        this.parkedHeroEntIdx = idx;

        UnitStateSoA.isParked[idx] = true;
        UnitStateSoA.defenseByEnt[idx] = undefined;
        UnitStateSoA.isDuelist[idx] = false;
        UnitStateSoA.sideByEnt[idx] = undefined;
        UnitStateSoA.idleHold[idx] = true;

        hero.Stop();
        hero.SetIdleAcquire(false);
        hero.SetAbilityPoints(0);
        hero.SetDayTimeVisionRange(0);
        hero.SetNightTimeVisionRange(0);
        for (let slot = 0; slot <= 16; slot++) {
            const item = hero.GetItemInSlot(slot);
            if (item !== undefined && !item.IsNull()) {
                hero.RemoveItem(item);
            }
        }
        const holdPos = this.getAnchorPos("holdHero");
        FindClearSpaceForUnit(hero, holdPos, true);
        hero.SetAbsOrigin(holdPos);
        if (!hero.HasModifier(SL_MODIFIER_NAMES.parkedInert)) {
            hero.AddNewModifier(hero, undefined, SL_MODIFIER_NAMES.parkedInert, {});
        }
        acquireNoDraw(hero, "parked");

        PlayerResource.SetGold(0, 0, true);
        PlayerResource.SetGold(0, 0, false);

        // Attach ownership to any already-created Commander bodies
        for (let f = 0; f < ALL_FORMS.length; f++) {
            const cmd = this.slots.commander[ALL_FORMS[f]];
            if (cmd !== undefined && !cmd.IsNull()) {
                cmd.SetOwner(hero);
                cmd.SetControllableByPlayer(0, true);
            }
        }
        return true;
    }

    public isParkedHero(entIdx: number): boolean {
        return entIdx >= 0 && entIdx === this.parkedHeroEntIdx;
    }

    public isKnownLabBody(unit: CDOTA_BaseNPC): boolean {
        if (unit.IsNull()) {
            return false;
        }
        const idx = uEntIdx(unit);
        for (let s = 0; s < ALL_SIDES.length; s++) {
            const side = ALL_SIDES[s];
            for (let f = 0; f < ALL_FORMS.length; f++) {
                const form = ALL_FORMS[f];
                if (this.slotEntIdx[side][form] === idx && idx >= 0) {
                    return true;
                }
            }
        }
        return false;
    }

    public getActiveUnit(side: SlSide): CDOTA_BaseNPC | undefined {
        const u = this.activeUnit[side];
        if (u === undefined || u.IsNull()) {
            return undefined;
        }
        return u;
    }

    public getAllLiveUnits(): CDOTA_BaseNPC[] {
        const list: CDOTA_BaseNPC[] = [];
        for (let s = 0; s < ALL_SIDES.length; s++) {
            const side = ALL_SIDES[s];
            for (let f = 0; f < ALL_FORMS.length; f++) {
                const u = this.slots[side][ALL_FORMS[f]];
                if (u !== undefined && !u.IsNull()) {
                    list.push(u);
                }
            }
        }
        return list;
    }

    public ensureDuelSlot(side: SlSide, form: SlForm): CDOTA_BaseNPC {
        const existing = this.slots[side][form];
        if (existing !== undefined && !existing.IsNull()) {
            return existing;
        }
        const oldIdx = this.slotEntIdx[side][form];
        if (oldIdx >= 0) {
            resetUnitSoA(oldIdx);
            this.slotEntIdx[side][form] = -1;
        }

        const unitId = getUnitIdForSlot(side, form);
        const holdPos = this.getAnchorPos(getHoldAnchorKey(side, form));
        const team = side === "commander" ? DotaTeam.GOODGUYS : DotaTeam.BADGUYS;
        const owner =
            side === "commander" && this.parkedHero !== undefined && !this.parkedHero.IsNull()
                ? this.parkedHero
                : undefined;

        const unit = CreateUnitByName(unitId, holdPos, false, owner, owner, team);
        const idx = uEntIdx(unit);
        this.slots[side][form] = unit;
        this.slotEntIdx[side][form] = idx;

        unit.SetUnitCanRespawn(true);
        unit.SetIdleAcquire(false);
        if (side === "commander") {
            unit.SetControllableByPlayer(0, true);
        }

        this.configurePermanentUnitBaseline(unit);
        this.levelLabAbilities(unit);
        this.ensurePermanentModifiers(unit);
        this.parkUnit(unit, side, form, 0);
        return unit;
    }

    public parkUnit(unit: CDOTA_BaseNPC, side: SlSide, form: SlForm, displayRev: number): void {
        if (unit.IsNull()) {
            return;
        }
        const idx = uEntIdx(unit);
        unit.Stop();
        unit.SetIdleAcquire(false);
        this.clearTransientModifiers(unit);
        this.setCalibrationDefensesOnUnit(unit, 0, 0);
        this.syncDisplayOnUnit(unit, 0, 0, SL_DISPLAY_STATE_ENUM.UNENROLLED, 0, displayRev, true);

        const holdPos = this.getAnchorPos(getHoldAnchorKey(side, form));
        FindClearSpaceForUnit(unit, holdPos, true);
        unit.SetAbsOrigin(holdPos);

        if (!unit.HasModifier(SL_MODIFIER_NAMES.parkedInert)) {
            unit.AddNewModifier(unit, undefined, SL_MODIFIER_NAMES.parkedInert, {});
        }
        acquireNoDraw(unit, "parked");

        UnitStateSoA.isParked[idx] = true;
        UnitStateSoA.defenseByEnt[idx] = undefined;
        UnitStateSoA.isDuelist[idx] = false;
        UnitStateSoA.sideByEnt[idx] = undefined;
        UnitStateSoA.idleHold[idx] = true;
    }

    /** Reuse one body. The second fighter must not acquire, fight or appear on the minimap. */
    public deployCommander(
        settings: SlSideSettings,
        at: Vector,
        rev: number,
        overrides?: CommanderBodyOverrides,
    ): CDOTA_BaseNPC {
        for (const side of ALL_SIDES) {
            for (const form of ALL_FORMS) {
                if (side === "commander" && form === settings.form) continue;
                const slot = this.slots[side][form];
                if (slot && !slot.IsNull() && !UnitStateSoA.isParked[slot.entindex()]) {
                    this.parkUnit(slot, side, form, rev);
                }
            }
        }
        this.activeUnit.enemy = undefined;
        const commander = this.ensureDuelSlot("commander", settings.form);
        this.prepareActiveBody(commander, "commander", settings, at, overrides);
        this.activeUnit.commander = commander;
        this.activeForm.commander = settings.form;
        return commander;
    }

    public activatePair(
        cmdForm: SlForm,
        enemyForm: SlForm,
        cmdSettings: SlSideSettings,
        enemySettings: SlSideSettings,
        displayRev: number,
    ): { commander: CDOTA_BaseNPC; enemy: CDOTA_BaseNPC } {
        // Park inactive forms first so only the selected pair is visible and registered
        const otherCmdForm: SlForm = cmdForm === "melee" ? "ranged" : "melee";
        const otherEneForm: SlForm = enemyForm === "melee" ? "ranged" : "melee";
        const otherCmd = this.slots.commander[otherCmdForm];
        if (otherCmd !== undefined && !otherCmd.IsNull()) {
            this.parkUnit(otherCmd, "commander", otherCmdForm, displayRev);
        }
        const otherEne = this.slots.enemy[otherEneForm];
        if (otherEne !== undefined && !otherEne.IsNull()) {
            this.parkUnit(otherEne, "enemy", otherEneForm, displayRev);
        }

        const cmdUnit = this.ensureDuelSlot("commander", cmdForm);
        const eneUnit = this.ensureDuelSlot("enemy", enemyForm);

        this.prepareActiveBody(cmdUnit, "commander", cmdSettings);
        this.prepareActiveBody(eneUnit, "enemy", enemySettings);

        this.activeUnit.commander = cmdUnit;
        this.activeUnit.enemy = eneUnit;
        this.activeForm.commander = cmdForm;
        this.activeForm.enemy = enemyForm;

        return { commander: cmdUnit, enemy: eneUnit };
    }

    public applySideStats(
        side: SlSide,
        sideSettings: SlSideSettings,
    ): void {
        const unit = this.getActiveUnit(side);
        if (unit === undefined) return;
        unit.SetBaseDamageMin(sideSettings.attackDamage);
        unit.SetBaseDamageMax(sideSettings.attackDamage);
        this.setCalibrationDefensesOnUnit(
            unit,
            sideSettings.calArmor,
            sideSettings.calMagicResistPct,
        );

        const defMod = unit.FindModifierByName(SL_MODIFIER_NAMES.defense);
        if (defMod !== undefined) {
            defMod.ForceRefresh();
        }
    }

    public clearTransientModifiers(unit: CDOTA_BaseNPC): void {
        if (unit.IsNull()) {
            return;
        }
        for (let i = 0; i < TRANSIENT_MODIFIER_NAMES.length; i++) {
            unit.RemoveModifierByName(TRANSIENT_MODIFIER_NAMES[i]);
        }
    }

    public syncDisplayOnUnit(
        unit: CDOTA_BaseNPC | undefined,
        current: number,
        max: number,
        stateEnum: number,
        barIndex: number,
        rev: number,
        forceNow: boolean,
    ): void {
        if (unit === undefined || unit.IsNull()) {
            return;
        }
        const mod = unit.FindModifierByName(
            SL_MODIFIER_NAMES.staminaDisplay,
        ) as StaminaDisplayModifierHandle | undefined;
        if (mod !== undefined && typeof mod.syncDisplay === "function") {
            mod.syncDisplay(current, max, stateEnum, barIndex, rev, forceNow);
        }
    }

    public getAbility(
        side: SlSide,
        key: keyof typeof SL_COMBAT.abilities,
    ): CDOTABaseAbility | undefined {
        const unit = this.getActiveUnit(side);
        if (unit === undefined) {
            return undefined;
        }
        const ab = unit.FindAbilityByName(SL_COMBAT.abilities[key]);
        if (ab !== undefined && !ab.IsNull()) {
            const [ok, lvl] = pcall(() => ab.GetLevel());
            if (ok && typeof lvl === "number" && lvl < 1) {
                ab.SetLevel(1);
            }
        }
        return ab;
    }

    public selectCommanderForPlayer(snapCamera: boolean): void {
        const cmd = this.getActiveUnit("commander");
        if (cmd === undefined) {
            return;
        }
        const mode = GameRules.GetGameModeEntity();
        mode.SetCameraDistanceOverride(SL_ARENA.cameraDistanceOverride);
        this.selectionPulseSeq++;
        const pulseSeq = this.selectionPulseSeq;

        if (!snapCamera) {
            // Form swaps / resets: immediately clear server overrides so Panorama GameUI.SelectUnit never gets masked.
            mode.SetOverrideSelectionEntity(undefined);
            PlayerResource.SetOverrideSelectionEntity(0, undefined as unknown as CDOTA_BaseNPC);
            if (this.cameraSnapPending) {
                this.cameraSnapPending = false;
                PlayerResource.SetCameraTarget(0, undefined);
            }
            return;
        }

        // Initial boot only: pulse selection & camera target onto networked Commander, then release all three at 0.15s.
        mode.SetOverrideSelectionEntity(cmd);
        PlayerResource.SetOverrideSelectionEntity(0, cmd);
        this.cameraSnapPending = true;
        PlayerResource.SetCameraTarget(0, cmd);
        mode.SetContextThink(
            "SlReleaseSelectionPulse",
            () => {
                if (this.selectionPulseSeq !== pulseSeq) {
                    return undefined;
                }
                mode.SetOverrideSelectionEntity(undefined);
                PlayerResource.SetOverrideSelectionEntity(
                    0,
                    undefined as unknown as CDOTA_BaseNPC,
                );
                if (this.cameraSnapPending) {
                    this.cameraSnapPending = false;
                    PlayerResource.SetCameraTarget(0, undefined);
                }
                return undefined;
            },
            0.15,
        );
    }

    private prepareActiveBody(
        unit: CDOTA_BaseNPC,
        side: SlSide,
        sideSettings: SlSideSettings,
        deployment?: Vector,
        overrides?: CommanderBodyOverrides,
    ): void {
        if (!unit.IsAlive()) {
            unit.RespawnUnit();
        }
        unit.Stop();
        unit.SetIdleAcquire(false);
        unit.RemoveModifierByName(SL_MODIFIER_NAMES.parkedInert);
        this.clearTransientModifiers(unit);
        releaseNoDraw(unit, "parked");
        releaseNoDraw(unit, "reset");

        this.configurePermanentUnitBaseline(unit, overrides);
        this.levelLabAbilities(unit);
        this.ensurePermanentModifiers(unit);

        const anchorPos = deployment ?? this.getAnchorPos(side === "commander" ? "west" : "east");
        FindClearSpaceForUnit(unit, anchorPos, true);
        unit.SetAbsOrigin(anchorPos);
        unit.SetForwardVector(
            overrides?.facing ??
                (deployment ? Vector(0, 1, 0) : side === "commander" ? Vector(1, 0, 0) : Vector(-1, 0, 0)),
        );

        const maxHp = overrides?.maxHp ?? SL_COMBAT.units.baseHp;
        unit.SetHealth(maxHp);
        unit.SetBaseDamageMin(sideSettings.attackDamage);
        unit.SetBaseDamageMax(sideSettings.attackDamage);
        this.setCalibrationDefensesOnUnit(
            unit,
            sideSettings.calArmor,
            sideSettings.calMagicResistPct,
        );

        if (side === "commander") {
            unit.SetControllableByPlayer(0, true);
        }

        const idx = uEntIdx(unit);
        UnitStateSoA.isParked[idx] = false;
        UnitStateSoA.isDuelist[idx] = true;
        UnitStateSoA.sideByEnt[idx] = side;
        UnitStateSoA.idleHold[idx] = true;
    }

    private configurePermanentUnitBaseline(unit: CDOTA_BaseNPC, overrides?: CommanderBodyOverrides): void {
        const maxHp = overrides?.maxHp ?? SL_COMBAT.units.baseHp;
        const bat = overrides?.bat ?? SL_COMBAT.units.baseAttackTime;
        const moveSpeed = overrides?.moveSpeed ?? SL_COMBAT.units.moveSpeed;
        unit.SetBaseMaxHealth(maxHp);
        unit.SetMaxHealth(maxHp);
        unit.SetHealth(maxHp);
        unit.SetBaseHealthRegen(SL_COMBAT.units.baseHpRegen);
        unit.SetPhysicalArmorBaseValue(SL_COMBAT.units.baseArmor);
        unit.SetBaseMagicalResistanceValue(SL_COMBAT.units.baseMagicResistancePct);
        unit.SetBaseAttackTime(bat);
        unit.SetBaseMoveSpeed(moveSpeed);
    }

    private levelLabAbilities(unit: CDOTA_BaseNPC): void {
        for (let i = 0; i < SL_ABILITY_NAMES.length; i++) {
            const ab = unit.FindAbilityByName(SL_ABILITY_NAMES[i]);
            if (ab !== undefined && !ab.IsNull()) {
                const [ok, lvl] = pcall(() => ab.GetLevel());
                if (ok && typeof lvl === "number" && lvl < 1) {
                    ab.SetLevel(1);
                }
            }
        }
    }

    private ensurePermanentModifiers(unit: CDOTA_BaseNPC): void {
        if (!unit.HasModifier(SL_MODIFIER_NAMES.attackRecords)) {
            unit.AddNewModifier(unit, undefined, SL_MODIFIER_NAMES.attackRecords, {});
        }
        if (!unit.HasModifier(SL_MODIFIER_NAMES.defense)) {
            unit.AddNewModifier(unit, undefined, SL_MODIFIER_NAMES.defense, {});
        }
        if (!unit.HasModifier(SL_MODIFIER_NAMES.staminaDisplay)) {
            unit.AddNewModifier(unit, undefined, SL_MODIFIER_NAMES.staminaDisplay, {});
        }
        if (!unit.HasModifier(SL_MODIFIER_NAMES.calibrationDefenses)) {
            unit.AddNewModifier(unit, undefined, SL_MODIFIER_NAMES.calibrationDefenses, {});
        }
    }

    private setCalibrationDefensesOnUnit(
        unit: CDOTA_BaseNPC,
        armor: number,
        magicResistPct: number,
    ): void {
        const mod = unit.FindModifierByName(
            SL_MODIFIER_NAMES.calibrationDefenses,
        ) as CalibrationDefensesModifierHandle | undefined;
        if (mod !== undefined && typeof mod.setCalibrationDefenses === "function") {
            mod.setCalibrationDefenses(armor, magicResistPct);
        }
    }
}
