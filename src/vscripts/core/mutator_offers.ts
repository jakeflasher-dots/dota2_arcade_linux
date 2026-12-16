/** Roll-local preferences, applied after shared compatibility rules. */
import { BALANCE } from "../data/balance_generated";
import { ITEM_PROFILES } from "../data/items_server_generated";
import * as MutCat from "../data/omg_mutation_catalog";
import { ACTIVE_ITEM_SLOTS } from "../shared/equipment_slots";
import { canAdvanceDamage } from "../shared/mutator_sources";
import { pairedIndex } from "../shared/omg_mutation_shared";
import { getRuntimeHost } from "./combat_runtime_host";
import type { CommanderBazaarSlotView } from "./omg_engine";
import type { SeededRng } from "./seeded_rng";

type Seen = Record<string, true | undefined>;

export interface OfferBuild {
    periodicItem?: boolean;
    physical?: boolean;
    tank?: boolean;
}

/** Keep only flags. Neither live handles nor draft records may survive in Bazaar state. */
export function collectOfferBuild(hero?: CDOTA_BaseNPC_Hero): OfferBuild {
    const build: OfferBuild = {};
    if (!IsServer()) return build;
    const target: CDOTA_BaseNPC_Hero | undefined =
        hero !== undefined && !hero.IsNull() ? hero : getRuntimeHost()?.getCommander();
    if (target === undefined || target.IsNull() || !target.HasInventory()) return build;
    for (const i of ACTIVE_ITEM_SLOTS) {
        const slotItem: CDOTA_Item | undefined = target.GetItemInSlot(i);
        if (!slotItem || slotItem.IsNull()) continue;
        const name = slotItem.GetAbilityName();
        const role = ITEM_PROFILES[name]?.roleTag;
        if (role === "PHYSICAL") build.physical = true;
        if (role === "TANK_AURA") build.tank = true;
        if (canAdvanceDamage(name)) build.periodicItem = true;
    }
    return build;
}

/** The spell spending periodic damage cannot provide its own setup. */
function supportsDamageAdvance(
    slots: readonly CommanderBazaarSlotView[],
    base: string,
    build?: OfferBuild,
    trainedOnly = false,
): boolean {
    if (build?.periodicItem) return true;
    for (const slot of slots) {
        const other = slot.baseAbility !== "" ? slot.baseAbility : slot.abilityName;
        if (!slot.unlocked || slot.slotOrigin === "EMPTY" || other === "" || other === base ||
            (trainedOnly && slot.currentLevel <= 0)) continue;
        if (MutCat.parseMutatorCode(slot.mutatorId)?.idx === 17 || canAdvanceDamage(other)) return true;
    }
    return false;
}

/** M07 links the bound spell with a different cast. M36 can use any real
 * spell but needs a mana pool. Bazaar offers and Mirage prizes share these rules. */
export function supportsCommanderMutation(
    slots: readonly CommanderBazaarSlotView[],
    base: string,
    idx: number,
    build?: OfferBuild,
    trainedOnly = false,
): boolean {
    if (idx === 29) return supportsDamageAdvance(slots, base, build, trainedOnly);
    if (idx !== 7 && idx !== 36) return true;
    let canCast = false;
    for (const slot of slots) {
        const name = slot.baseAbility !== "" ? slot.baseAbility : slot.abilityName;
        if (!slot.unlocked || slot.slotOrigin === "EMPTY" || name === "" || (trainedOnly && slot.currentLevel <= 0)) continue;
        // Blood Magic replaces the owner's mana pool, including for spells
        // learned from other heroes. Never offer an unusable mana return.
        if (idx === 36 && name === "huskar_blood_magic") return false;
        if (canCast || (idx === 7 && name === base)) continue;
        const meta = MutCat.resolveBaseAbilityMeta(name);
        if (!meta.isPassive && (meta.compatMask & MutCat.OT_COMPAT_ACT_ANY) !== 0 &&
            (meta.compatMask & MutCat.OtCompatTag.TOGGLE) === 0) canCast = true;
    }
    return canCast;
}

// Group by what the player does differently. A family is a preference, never a compatibility rule.
const FAMILY: Readonly<Record<number, string>> = {
    2: "charges", 3: "projectile", 4: "movement", 34: "movement",
    7: "sequence", 23: "sequence",
    13: "attack", 14: "attack",
    17: "seal", 18: "position", 33: "position",
    21: "transfer", 30: "transfer", 24: "payoff", 29: "payoff",
    15: "defense", 31: "defense", 32: "defense",
    35: "recovery", 36: "recovery",
};

// A native version reduces the odds of another roll with the same play pattern.
// Only equipped skills count, including passives from the round draft.
const NATIVE_OVERLAP: Readonly<Record<string, readonly number[]>> = {
    axe_counter_helix: [15], legion_commander_moment_of_courage: [15], centaur_return: [15],
    dark_seer_vacuum: [18], enigma_black_hole: [18], magnataur_reverse_polarity: [18],
    ember_spirit_sleight_of_fist: [14], mars_gods_rebuke: [14], monkey_king_boundless_strike: [14],
    templar_assassin_refraction: [32], oracle_fortunes_end: [31],
};

const NO_OVERLAP: readonly number[] = [];
function overlaps(base: string): readonly number[] {
    return NATIVE_OVERLAP[base] ?? (base.startsWith("ot_") ? NATIVE_OVERLAP[base.slice(3)] : undefined) ?? NO_OVERLAP;
}

export interface OfferCandidate {
    variantId: string;
    base: string;
    idx: number;
    weight: number;
    supported: boolean;
    occupied: boolean;
}

export type OfferRole = "install" | "synergy" | "pivot" | "featured" | "open";

/** Local to one grid or draft. There is no separate history to restore on failed rolls or undo. */
export class OfferDraft {
    private readonly build: OfferBuild;
    private readonly owned: { base: string; idx: number }[] = [];
    private readonly ownedFamilies: Seen = {};
    private readonly native: Record<number, true | undefined> = {};
    private readonly offered: Seen = {};
    private readonly bases: Seen = {};
    private readonly families: Seen = {};
    private readonly indices: Record<number, true | undefined> = {};
    private readonly declined: Readonly<Seen>;
    private canRestoreMana?: boolean;

    constructor(
        private readonly slots: readonly CommanderBazaarSlotView[],
        build?: OfferBuild,
        declined?: Readonly<Seen>,
    ) {
        this.build = { ...(build ?? {}) };
        this.declined = declined ?? {};
        for (const slot of slots) {
            if (!slot.unlocked || slot.slotOrigin === "EMPTY") continue;
            const base = slot.baseAbility !== "" ? slot.baseAbility : slot.abilityName;
            if (base === "") continue;
            for (const idx of overlaps(base)) this.native[idx] = true;
            const learned = MutCat.parseMutatorCode(slot.mutatorId);
            if (learned) {
                this.owned.push({ base, idx: learned.idx });
                const family = FAMILY[learned.idx];
                if (family !== undefined) this.ownedFamilies[family] = true;
            }
        }
    }

    public candidate(
        variantId: string,
        base: string,
        idx: number,
        weight: number,
        occupied = false,
    ): OfferCandidate | undefined {
        if (weight <= 0 || this.offered[variantId]) return undefined;
        const build = this.build;
        const native = this.native[idx];
        const cfg = BALANCE.omg;
        if (native) weight *= cfg.bazaarNativeWeight;
        let supported = false;
        if (idx === 36) {
            this.canRestoreMana ??= supportsCommanderMutation(this.slots, base, idx, build);
            if (!this.canRestoreMana) return undefined;
        } else if (idx === 7) {
            if (!supportsCommanderMutation(this.slots, base, idx, build)) return undefined;
        } else if (idx === 29) {
            if (!supportsDamageAdvance(this.slots, base, build)) return undefined;
            supported = true;
        } else {
            if (idx === 13 || idx === 14 || idx === 35) supported = !!build.physical;
            if (idx === 15 || idx === 32) supported = !!build.tank;
        }
        if (supported) weight *= cfg.bazaarBuildWeight;
        for (const other of this.owned) {
            // Replacing a partner on this very skill cannot complete the pair.
            if (other.base !== base && pairedIndex(idx, other.idx) !== 0) {
                weight *= cfg.bazaarPairWeight;
                supported = true;
                break;
            }
        }
        return weight > 0 ? { variantId, base, idx, weight, occupied, supported } : undefined;
    }

    private priority(c: OfferCandidate, role: OfferRole): number {
        const p = BALANCE.omg.bazaarPriority;
        let rank = this.declined[c.variantId] ? -p.repeatCard : 0;
        if (role === "install") {
            if (!this.bases[c.base]) rank += p.newSlot;
            if (!c.occupied) rank += p.unfilled;
        } else if (this.bases[c.base]) {
            rank -= p.repeatSlot;
        }
        const family = FAMILY[c.idx];
        if (family && this.families[family]) rank -= role === "pivot" ? p.avoidFamily : p.repeatFamily;
        if (this.indices[c.idx]) rank -= p.repeatRule;
        if (role === "pivot") {
            if (c.occupied) rank += p.pivot;
            if (family && this.ownedFamilies[family]) rank -= p.pivotOwned;
        }
        if (role === "synergy" && c.supported) rank += p.synergy;
        if (role === "featured") {
            if (c.supported) rank += p.featured;
            if (family && !this.ownedFamilies[family] && !this.families[family]) rank += p.featureNew;
        }
        return rank;
    }

    public pick<T extends OfferCandidate>(candidates: readonly T[], role: OfferRole, rng: SeededRng): T | undefined {
        let best = 0;
        const pool: T[] = [];
        let total = 0;
        for (const c of candidates) {
            if (this.offered[c.variantId]) continue;
            const rank = this.priority(c, role);
            if (pool.length > 0 && rank < best) continue;
            if (pool.length === 0 || rank > best) {
                best = rank;
                pool.length = 0;
                total = 0;
            }
            pool.push(c);
            total += c.weight;
        }
        if (pool.length === 0) return undefined;
        let roll = rng.nextFloat() * total;
        let chosen = pool[pool.length - 1];
        for (const c of pool) {
            roll -= c.weight;
            if (roll <= 0) {
                chosen = c;
                break;
            }
        }
        this.offered[chosen.variantId] = true;
        this.bases[chosen.base] = true;
        if (chosen.idx > 0) {
            this.indices[chosen.idx] = true;
            const family = FAMILY[chosen.idx];
            if (family !== undefined) this.families[family] = true;
        }
        return chosen;
    }
}
