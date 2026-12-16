/** Standalone Score currency ledger & Commander Skill Bazaar mutation shelf (`skill_bazaar.ts`). */

import * as BalGen from "../data/balance_generated";
import * as OmgCat from "../data/omg_catalog";
import * as MutCat from "../data/omg_mutation_catalog";
import { reloadable } from "../lib/tstl-utils";
import { getRuntimeHost } from "./combat_runtime_host";
import {
    OfferDraft,
    supportsCommanderMutation,
    type OfferBuild,
    type OfferCandidate,
    type OfferRole,
} from "./mutator_offers";
import type { CommanderBazaarSlotView } from "./omg_engine";
import * as RngMod from "./seeded_rng";

export interface BazaarLineupContext {
    commanderHero: string;
    commanderSlots?: readonly CommanderBazaarSlotView[];
    offerBuild?: OfferBuild;
}

export interface BazaarOpenResult {
    earnedScore: number;
    totalScoreBalance: number;
}

export interface BazaarBuyResult {
    ok: boolean;
    offer?: OtTimewarpMutOfferPayload;
    cost: number;
    reason?: string;
}

export interface BazaarRefreshResult {
    ok: boolean;
    cost: number;
    reason?: string;
}

interface BazaarMutationChoice extends OfferCandidate {
    slot: CommanderBazaarSlotView;
    spec: MutCat.OmgAbilityMutatorSpec;
}

interface BazaarGridState {
    freeRefreshes: number;
    paidRefreshes: number;
    paidRefreshesUsed: number;
    offers: Record<string, OtTimewarpMutOfferPayload>;
}

const SHELF_ROLES = BalGen.BALANCE.omg.bazaarShelfRoles as readonly OfferRole[];
const SHELF_KEYS = SHELF_ROLES.map((_role, i) => tostring(i));

function equippedBase(slot: CommanderBazaarSlotView): string {
    if (!slot.unlocked || slot.slotOrigin === "EMPTY") return "";
    return slot.baseAbility !== "" ? slot.baseAbility : slot.abilityName;
}

function makeEmptyGridState(): BazaarGridState {
    const cfg = BalGen.BALANCE.omg.bazaarTabs.mut;
    return {
        freeRefreshes: cfg.freeRefreshes,
        paidRefreshes: Math.max(0, cfg.maxRefreshes - cfg.freeRefreshes),
        paidRefreshesUsed: 0,
        offers: {},
    };
}

function resolveActIndex(explicitAct: number | undefined, fallbackAct: number): number {
    if (explicitAct !== undefined) return Math.max(0, Math.floor(explicitAct));
    const host = getRuntimeHost();
    if (host !== undefined) return Math.max(0, Math.floor(host.getAct()));
    return Math.max(0, fallbackAct);
}

@reloadable
export class SkillBazaar {
    private scoreBalance = 0;
    private activeRound = 1;
    private activeActIndex = -1;
    private gridRolledActIdx = -1;
    private gridRollGen = 0;
    private offerRevision = 0;
    private offerKey = "";
    private canUndoMut = false;
    private undoMutLabel = "";
    private gridCommanderHero = "";
    private bazaarActive = false;

    private readonly grids = { mut: makeEmptyGridState() };
    private lastContext: BazaarLineupContext = { commanderHero: "" };
    private readonly upgradeRng = new RngMod.SeededRng(368087);

    public GetScoreBalance(): number {
        return this.scoreBalance;
    }

    public GrantScore(amount: number): void {
        this.scoreBalance += Math.max(0, Math.floor(amount));
    }

    public GrantRouteScore(amount: number): void {
        this.GrantScore(amount);
    }

    public TrySpendScore(cost: number): boolean {
        const c = Math.floor(cost);
        if (c <= 0 || this.scoreBalance < c) {
            return false;
        }
        this.scoreBalance -= c;
        return true;
    }

    public SetScoreBalance(v: number): void {
        this.scoreBalance = Math.max(0, Math.floor(v));
    }

    public ResetForNewRun(seed: number): void {
        this.upgradeRng.reseed(RngMod.deriveSubSeed(seed, 368087));
        // Invalidate clicks from a previous run even for the same hero/seed.
        this.offerKey = "";
        this.lastContext = { commanderHero: "" };
        this.scoreBalance = 0;
        this.activeRound = 1;
        this.activeActIndex = -1;
        this.gridRolledActIdx = -1;
        this.gridRollGen = 0;
        this.canUndoMut = false;
        this.undoMutLabel = "";
        this.gridCommanderHero = "";
        this.bazaarActive = false;
        this.grids.mut = makeEmptyGridState();
    }

    private nextRefreshCost(): number {
        const grid = this.grids.mut;
        if (grid.freeRefreshes > 0) return 0;
        const cfg = BalGen.BALANCE.omg.bazaarTabs.mut;
        const mults = BalGen.BALANCE.omg.bazaarRefreshMultipliers;
        const idx = Math.min(mults.length - 1, Math.max(0, grid.paidRefreshesUsed));
        return Math.floor(cfg.refreshCost * mults[idx]);
    }

    private mutationPrice(slot: CommanderBazaarSlotView): number {
        const cfg = BalGen.BALANCE.omg;
        if (slot.mutatorId !== "") return cfg.bazaarCmdMutSwapScore;
        return cfg.bazaarCmdMutScore[slot.category];
    }

    private appendBazaarMutationChoices(
        out: BazaarMutationChoice[],
        draft: OfferDraft,
        slot: CommanderBazaarSlotView,
    ): void {
        const base = equippedBase(slot);
        if (base === "") return;
        const mask = MutCat.getAbilityCompatMask(base);
        const first = out.length;
        let total = 0;
        for (const spec of MutCat.getCompatibleMutatorsForAbility(base, "COMMANDER")) {
            if (spec.id === slot.mutatorId) continue;
            const id = base + ":" + spec.id;
            const weight = MutCat.getMutatorRollWeight(mask, spec);
            const candidate = draft.candidate(id, base, spec.idx, weight, slot.mutatorId !== "");
            if (!candidate) continue;
            total += candidate.weight;
            out.push({ ...candidate, slot, spec });
        }
        // A wider compatibility list alone should not crowd out the other hotkeys.
        if (total > 0) {
            for (let i = first; i < out.length; i++) out[i].weight /= total;
        }
    }

    private makeBazaarMutOffer(
        choice: Omit<BazaarMutationChoice, "weight" | "idx">,
        cellIndex: number,
    ): OtTimewarpMutOfferPayload {
        const { slot, spec, base } = choice;
        const role = SHELF_ROLES[cellIndex];
        const shelf =
            role === "featured"
                ? "featured"
                : role === "synergy" && choice.supported
                  ? "synergy"
                  : choice.occupied
                    ? "replace"
                    : "install";
        return {
            cell_index: cellIndex,
            sold: 0,
            offer_kind: "mutation",
            target_slot_id: slot.slotId,
            target_hotkey: slot.hotkey,
            ability_name: base,
            variant_id: choice.variantId,
            skill_tier: Math.max(1, Math.min(4, slot.abilityTier || 1)) as 1 | 2 | 3 | 4,
            mutator_id: spec.id,
            shelf_role: shelf,
            name: spec.titleCn,
            badge_zh: spec.badgeCn,
            icon_uri: OmgCat.resolveAbilityIconUri(base),
            score_cost: this.mutationPrice(slot),
            desc: spec.summaryCn !== "" ? spec.summaryCn : spec.descCn,
        };
    }

    private rollMutGridInternal(
        declined: Readonly<Record<string, true | undefined>> = {},
        actIdx?: number,
    ): void {
        this.gridRollGen += 1;
        this.gridRolledActIdx = resolveActIndex(actIdx, this.activeActIndex);
        this.activeActIndex = this.gridRolledActIdx;
        this.gridCommanderHero = this.lastContext.commanderHero;
        const offers: Record<string, OtTimewarpMutOfferPayload> = {};
        this.grids.mut.offers = offers;
        const slots = this.lastContext.commanderSlots ?? [];
        const draft = new OfferDraft(slots, this.lastContext.offerBuild, declined);
        const choices: BazaarMutationChoice[] = [];
        for (const slot of slots) {
            this.appendBazaarMutationChoices(choices, draft, slot);
        }

        for (let cell = 0; cell < SHELF_ROLES.length; cell++) {
            const choice = draft.pick(choices, SHELF_ROLES[cell], this.upgradeRng);
            if (choice) offers[SHELF_KEYS[cell]] = this.makeBazaarMutOffer(choice, cell);
        }
    }

    /** Compare actual equipped skills. A hotkey reorder or mutation keeps the
     * existing cards. A loot replacement gets a fresh grid and no refresh credit. */
    private kitChanged(slots: readonly CommanderBazaarSlotView[]): boolean {
        const previous = this.lastContext.commanderSlots;
        if (!previous || previous.length !== slots.length) return true;
        for (let i = 0; i < slots.length; i++) {
            const base = equippedBase(slots[i]);
            const old = equippedBase(previous[i]);
            if (base === old) continue;
            if (base !== "" && !previous.some(s => equippedBase(s) === base)) return true;
            if (old !== "" && !slots.some(s => equippedBase(s) === old)) return true;
        }
        return false;
    }

    private hasOfferPrerequisite(
        offer: OtTimewarpMutOfferPayload,
        slots: readonly CommanderBazaarSlotView[],
    ): boolean {
        const idx =
            offer.mutator_id === "M07" ? 7 : offer.mutator_id === "M29" ? 29 : offer.mutator_id === "M36" ? 36 : 0;
        return idx === 0 || supportsCommanderMutation(slots, offer.ability_name, idx, this.lastContext.offerBuild);
    }

    private syncMutGridWithCommanderSlots(): void {
        if (!this.grids.mut.offers) {
            this.rollMutGridInternal();
            return;
        }
        const slots = this.lastContext.commanderSlots ?? [];
        const byBase: Record<string, CommanderBazaarSlotView | undefined> = {};
        for (const slot of slots) {
            const base = equippedBase(slot);
            if (base !== "") byBase[base] = slot;
        }

        const offers = this.grids.mut.offers;
        for (const key of SHELF_KEYS) {
            const offer = offers[key];
            if (!offer) continue;
            const slot = byBase[offer.ability_name];
            if (slot) {
                offer.target_slot_id = slot.slotId;
                offer.target_hotkey = slot.hotkey;
            }
            if (
                !slot ||
                offer.purchased === 1 ||
                slot.variantId === offer.variant_id ||
                !this.hasOfferPrerequisite(offer, slots)
            ) {
                offer.sold = 1;
                continue;
            }
            // Compatibility and recipient masks were checked at roll time.
            // The named base is unchanged, so only the mutable state needs rebinding.
            offer.sold = 0;
            if (offer.shelf_role !== "featured" && offer.shelf_role !== "synergy") {
                offer.shelf_role = slot.mutatorId !== "" ? "replace" : "install";
            }
            offer.score_cost = this.mutationPrice(slot);
        }
    }

    private resetMutationGrid(actIdx?: number): void {
        this.grids.mut = makeEmptyGridState();
        this.rollMutGridInternal({}, actIdx);
    }

    public EnsureCommanderMutGrid(
        round: number,
        commanderSlots: readonly CommanderBazaarSlotView[],
        ctxPatch?: Partial<BazaarLineupContext>,
        forceReroll = false,
        actIndex?: number,
    ): void {
        const changed = this.kitChanged(commanderSlots);
        this.lastContext.commanderSlots = commanderSlots;
        if (ctxPatch !== undefined) {
            if (ctxPatch.commanderHero !== undefined && ctxPatch.commanderHero !== "") {
                this.lastContext.commanderHero = ctxPatch.commanderHero;
            }
            if (ctxPatch.offerBuild !== undefined) this.lastContext.offerBuild = ctxPatch.offerBuild;
        }
        if (round > 0) {
            this.activeRound = Math.floor(round);
        }
        const curActIdx = resolveActIndex(actIndex, this.activeActIndex);
        this.activeActIndex = curActIdx;
        const heroChanged =
            this.gridCommanderHero !== "" && this.gridCommanderHero !== this.lastContext.commanderHero;
        if (forceReroll || heroChanged || this.gridRolledActIdx !== curActIdx) {
            this.resetMutationGrid(curActIdx);
        } else if (changed) {
            this.rollMutGridInternal({}, curActIdx);
        } else {
            this.syncMutGridWithCommanderSlots();
        }
    }

    public OpenTimewarpBazaar(ctx: BazaarLineupContext, bonusScore = 0): BazaarOpenResult {
        this.ClearBazaarUndoMeta();
        this.lastContext = { ...ctx };
        const host = getRuntimeHost();
        if (host !== undefined && host.getRound() > 0) {
            this.activeRound = Math.floor(host.getRound());
        }
        const earnedScore = Math.max(0, Math.floor(bonusScore));
        this.scoreBalance += earnedScore;
        this.bazaarActive = true;
        this.resetMutationGrid();
        return {
            earnedScore,
            totalScoreBalance: this.scoreBalance,
        };
    }

    public UpdateCommanderSlots(commanderSlots: readonly CommanderBazaarSlotView[]): void {
        this.EnsureCommanderMutGrid(this.activeRound, commanderSlots);
    }

    public UpdateOfferBuild(build: OfferBuild): boolean {
        const changed = !!this.lastContext.offerBuild?.periodicItem !== !!build.periodicItem;
        this.lastContext.offerBuild = build;
        if (changed) this.syncMutGridWithCommanderSlots();
        return changed;
    }

    public BuyMutCell(cellIndex: number): BazaarBuyResult {
        const idx = Math.floor(cellIndex);
        const offer = this.grids.mut.offers[SHELF_KEYS[idx]];
        if (!offer || offer.offer_kind !== "mutation" || offer.mutator_id === "") {
            return { ok: false, cost: 0, reason: "Skill Bazaar is still loading." };
        }
        if (offer.purchased !== 1 && !this.hasOfferPrerequisite(offer, this.lastContext.commanderSlots ?? [])) {
            const reason =
                offer.mutator_id === "M07"
                    ? "Requires another active ability you can cast."
                    : offer.mutator_id === "M29"
                      ? "Requires damage over time from another ability or item."
                      : "Requires an ability you can cast.";
            return { ok: false, cost: 0, reason };
        }
        if (offer.sold === 1) {
            return { ok: false, cost: 0, reason: "Mutation sold out." };
        }
        if (this.scoreBalance < offer.score_cost) {
            return { ok: false, cost: 0, reason: "Not enough Score." };
        }
        this.scoreBalance -= offer.score_cost;
        offer.sold = 1;
        offer.purchased = 1;
        return { ok: true, offer, cost: offer.score_cost };
    }

    public RefundMutCell(cellIndex: number, cost: number): void {
        const idx = Math.floor(cellIndex);
        const offer = this.grids.mut.offers[SHELF_KEYS[idx]];
        if (offer?.purchased !== 1) return;
        offer.sold = 0;
        offer.purchased = undefined;
        this.scoreBalance += Math.max(0, cost);
    }

    public RefreshMutGrid(): BazaarRefreshResult {
        const grid = this.grids.mut;
        const free = grid.freeRefreshes > 0;
        if (!free && grid.paidRefreshes <= 0) {
            return { ok: false, cost: 0, reason: "No refreshes left." };
        }
        const cost = this.nextRefreshCost();
        if (this.scoreBalance < cost) {
            return { ok: false, cost: 0, reason: "Not enough Score to refresh." };
        }
        // Only a manual refresh declines the current, still purchasable cards.
        const oldOffers = grid.offers;
        const declined: Record<string, true | undefined> = {};
        for (const key of SHELF_KEYS) {
            const offer = oldOffers[key];
            if (offer?.sold === 0) declined[offer.variant_id] = true;
        }
        const oldAct = this.gridRolledActIdx;
        const oldHero = this.gridCommanderHero;
        const generation = this.gridRollGen;
        const upgradeState = this.upgradeRng.getState();
        this.rollMutGridInternal(declined);
        const fresh = SHELF_KEYS.some(key => {
            const offer = grid.offers[key];
            return offer?.sold === 0 && !declined[offer.variant_id];
        });
        if (!fresh) {
            grid.offers = oldOffers;
            this.gridRolledActIdx = oldAct;
            this.gridCommanderHero = oldHero;
            this.gridRollGen = generation;
            // SeededRng normalizes seeds to (seed % span) + 1.
            this.upgradeRng.reseed(upgradeState - 1);
            return { ok: false, cost: 0, reason: "No new mutations. You keep your refresh and Score." };
        }
        if (free) {
            grid.freeRefreshes -= 1;
        } else {
            this.scoreBalance -= cost;
            grid.paidRefreshes -= 1;
            grid.paidRefreshesUsed += 1;
        }
        return { ok: true, cost };
    }

    public GetMutGridRollGen(): number {
        return this.gridRollGen;
    }

    /** Compare the same actionable state on publication and receipt. Score-only
     * updates during a fight leave clicks valid. A purchase, retarget or refresh
     * invalidates requests sent against the previous screen. */
    public GetOfferRevision(): number {
        const grid = this.grids.mut;
        if (!grid.offers) this.rollMutGridInternal();
        const parts = [
            tostring(this.gridRollGen),
            tostring(this.activeRound),
            this.gridCommanderHero,
            this.bazaarActive ? "open" : "closed",
            tostring(grid.freeRefreshes),
            tostring(grid.paidRefreshesUsed),
            this.canUndoMut ? this.undoMutLabel : "",
        ];
        for (const key of SHELF_KEYS) {
            const offer = grid.offers[key];
            if (offer !== undefined) {
                parts.push(
                    key,
                    offer.variant_id,
                    offer.target_slot_id,
                    offer.sold === 1 ? "sold" : tostring(offer.score_cost),
                );
            }
        }
        const key = parts.join("|");
        if (key !== this.offerKey) {
            this.offerKey = key;
            this.offerRevision = (this.offerRevision ?? 0) + 1;
        }
        return this.offerRevision;
    }

    public SetBazaarUndoMeta(canUndo: boolean, label: string): void {
        this.canUndoMut = canUndo;
        this.undoMutLabel = canUndo ? label : "";
    }

    public ClearBazaarUndoMeta(): void {
        this.canUndoMut = false;
        this.undoMutLabel = "";
    }

    public CloseBazaar(): void {
        this.bazaarActive = false;
    }

    public BuildTimewarpNetTable(rev = 1): OtTimewarpNetTable {
        const mg = this.grids.mut;
        return {
            rev,
            offer_rev: this.GetOfferRevision(),
            active: this.bazaarActive ? 1 : 0,
            round: this.activeRound,
            score_balance: this.scoreBalance,
            mut_free_refreshes: mg.freeRefreshes,
            mut_refreshes_left: mg.freeRefreshes + mg.paidRefreshes,
            mut_refresh_cost: this.nextRefreshCost(),
            mut_grid: mg.offers,
            can_undo_mut: this.canUndoMut ? 1 : 0,
            undo_mut_label: this.undoMutLabel,
        };
    }
}
