/**
 * Client+server-safe native white barrier display modifier (§6.3).
 * Server INCOMING_DAMAGE_CONSTANT always returns 0 with zero side effects;
 * client reports transmitted display current and maximum for the native overhead bar.
 */

import { installExtendInstanceCycleGuard } from "../core/reload_guard";
import { BaseModifier, registerModifier } from "../lib/dota_ts_adapter";
import {
    SL_DISPLAY_STATE_ENUM,
    SL_MODIFIER_NAMES,
    SlStaminaDisplayWire,
    computeDisplayStaminaValues,
} from "../shared/display_types";

installExtendInstanceCycleGuard();

const FILE = "modifiers/stamina_display.lua";

const g = globalThis as unknown as {
    __slDirtyStaminaDisplays?: Set<modifier_sl_stamina_display>;
};

const dirtyDisplays: Set<modifier_sl_stamina_display> | undefined = IsServer()
    ? (g.__slDirtyStaminaDisplays ??= new Set<modifier_sl_stamina_display>())
    : undefined;

export function flushDirtyStaminaDisplays(): void {
    if (!IsServer() || dirtyDisplays === undefined || dirtyDisplays.size === 0) {
        return;
    }
    for (const mod of dirtyDisplays) {
        if (!mod.IsNull()) {
            mod.SendBuffRefreshToClients();
        }
    }
    dirtyDisplays.clear();
}

@registerModifier(FILE, SL_MODIFIER_NAMES.staminaDisplay)
export class modifier_sl_stamina_display extends BaseModifier {
    private displayCurrent = 0;
    private displayMax = 0;
    private displayState: number = SL_DISPLAY_STATE_ENUM.UNENROLLED;
    private displayBarIndex = 0;
    private displayRev = -1;
    private transmitterEnabled = false;

    private isBarActive(): boolean {
        return (
            this.displayState === SL_DISPLAY_STATE_ENUM.GUARDING ||
            this.displayState === SL_DISPLAY_STATE_ENUM.RECOVERING
        );
    }

    IsHidden(): boolean {
        return true;
    }

    GetTexture(): string {
        return "omniknight_repel";
    }

    IsPurgable(): boolean {
        return false;
    }

    IsPurgeException(): boolean {
        return false;
    }

    IsPermanent(): boolean {
        return true;
    }

    RemoveOnDeath(): boolean {
        return false;
    }

    OnCreated(): void {
        if (!IsServer() || this.transmitterEnabled) {
            return;
        }
        this.transmitterEnabled = true;
        this.SetHasCustomTransmitterData(true);
    }

    OnDestroy(): void {
        if (dirtyDisplays !== undefined) {
            dirtyDisplays.delete(this);
        }
    }

    DeclareFunctions(): ModifierFunction[] {
        return [ModifierFunction.INCOMING_DAMAGE_CONSTANT];
    }

    GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
        if (IsServer()) {
            return 0;
        }
        if (!this.isBarActive() || this.displayMax <= 0 || this.displayCurrent <= 0) {
            return 0;
        }
        const rawReportMax: unknown =
            event !== undefined ? (event as { report_max?: unknown }).report_max : undefined;
        const isReportMax =
            rawReportMax !== undefined && rawReportMax !== false && rawReportMax !== 0;
        if (isReportMax) {
            return this.displayMax;
        }
        return this.displayCurrent;
    }

    public syncDisplay(
        current: number,
        max: number,
        state: number,
        barIndex: number,
        rev: number,
        forceNow: boolean,
    ): void {
        if (!IsServer()) {
            return;
        }
        const active =
            state === SL_DISPLAY_STATE_ENUM.GUARDING || state === SL_DISPLAY_STATE_ENUM.RECOVERING;
        const rounded = computeDisplayStaminaValues(current, max, active);

        const sameValues =
            rounded.current === this.displayCurrent &&
            rounded.max === this.displayMax &&
            state === this.displayState &&
            barIndex === this.displayBarIndex;

        if (sameValues && (!forceNow || rev === this.displayRev)) {
            return;
        }

        this.displayCurrent = rounded.current;
        this.displayMax = rounded.max;
        this.displayState = state;
        this.displayBarIndex = barIndex;
        this.displayRev = rev;

        if (!this.transmitterEnabled) {
            this.transmitterEnabled = true;
            this.SetHasCustomTransmitterData(true);
        }

        if (forceNow) {
            if (dirtyDisplays !== undefined) {
                dirtyDisplays.delete(this);
            }
            if (!this.IsNull()) {
                this.SendBuffRefreshToClients();
            }
        } else if (dirtyDisplays !== undefined) {
            dirtyDisplays.add(this);
        }
    }

    AddCustomTransmitterData(): SlStaminaDisplayWire {
        return {
            current: this.displayCurrent,
            max: this.displayMax,
            state: this.displayState,
            barIndex: this.displayBarIndex,
            rev: this.displayRev,
        };
    }

    HandleCustomTransmitterData(data: SlStaminaDisplayWire): void {
        if (data === undefined) {
            return;
        }
        const incomingRev = data.rev ?? -1;
        if (incomingRev < this.displayRev) {
            return;
        }
        this.displayCurrent = data.current ?? 0;
        this.displayMax = data.max ?? 0;
        this.displayState = data.state ?? SL_DISPLAY_STATE_ENUM.UNENROLLED;
        this.displayBarIndex = data.barIndex ?? 0;
        this.displayRev = incomingRev;
    }
}
