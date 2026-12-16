/** One Commander skill draft per settled round. Only the server deals the hand,
 * prices the cards, validates the destination and releases the next phase. */
import { BALANCE } from "../data/balance_generated";
import { COMMANDER_BY_HERO, COMMANDER_BY_UID } from "../data/commanders_generated";
import { GENERATED_HERO_BIRTH_ABILITY_META } from "../data/hero_birth_generated";
import { OMG_ABILITY_MAP, OMG_ABILITY_SPECS, type OmgAbilitySpec } from "../data/omg_catalog";
import { reloadable } from "../lib/tstl-utils";
import * as Dresser from "../units/unit_dresser";
import type { CombatRuntimeHost } from "./combat_runtime_host";
import { goldText } from "./numeric_text";
import { isEligibleAbilityLootSpec, isEligibleLootPassiveSpec, type OmgLoadoutEngine } from "./omg_engine";
import { deriveSubSeed, SeededRng } from "./seeded_rng";

const rules = BALANCE.omg.abilityLoot;
const spellWeights: Readonly<Record<string, number | undefined>> = rules.weights;
// Static eligibility only depends on the generated native catalogs. Leave the
// current kit, retiring handles and reserved companions to the per-deal census.
const lootPool = OMG_ABILITY_SPECS.filter(
    spec => isEligibleAbilityLootSpec(spec) && spellWeights[spec.abilityName] !== 0,
);
const redrawPrices: readonly number[] = rules.rerollGold;
type Targets = OtAbilityLootCard["targets"];
type Flags = Record<string, true | undefined>;

export type AbilityLootNextPhase = OtAbilityLootNetTable["next_phase"];
export type AbilityLootEvent = OtClientToServerEvents["ot_ability_loot"] & { PlayerID?: number };

export interface AbilityLootHooks {
    readonly host: CombatRuntimeHost;
    readonly omg: OmgLoadoutEngine;
    getOmgRev?(): number;
    getCommanderSeq?(): number;
    canOpenReward?(): boolean;
    canAct?(): boolean;
    canEquip?(): boolean;
    isSandbox?(): boolean;
    setPhase?(phase: OtPhase): void;
    onChanged?(flush?: boolean): void;
    onInstalled?(slot: OmgSlotId, card: OtAbilityLootCard, next: AbilityLootNextPhase): void;
    onRefreshModifiers?(): void;
    onReassertVisuals?(hero: CDOTA_BaseNPC_Hero): void;
    onFinished?(next: AbilityLootNextPhase): void;
}

function choose(weights: readonly number[], rng: SeededRng): number {
    let total = 0;
    for (const w of weights) total += w;
    if (total <= 0) return -1;
    let r = rng.nextFloat() * total;
    for (let i = 0; i < weights.length; ++i) {
        r -= weights[i];
        if (r < 0) return i;
    }
    return -1;
}

function category(spec: OmgAbilitySpec): number {
    return spec.category === "ULTIMATE" ? 2 : isEligibleLootPassiveSpec(spec) ? 1 : 0;
}

function oddsForAct(act: number): readonly number[] {
    const maxIdx = Math.max(0, rules.tierOdds.length - 1);
    const clamped = Math.max(0, Math.min(maxIdx, Math.floor(act)));
    return rules.tierOdds[clamped];
}

function resolveCommanderHeroNpc(host: CombatRuntimeHost): string {
    const cmd = host.getCommander();
    if (cmd !== undefined && !cmd.IsNull()) return cmd.GetUnitName();
    const uid = host.getSelectedCommanderUid();
    return COMMANDER_BY_UID[uid]?.heroNpc ?? "";
}

function blockedForChassis(host: CombatRuntimeHost): readonly string[] {
    const uid = host.getSelectedCommanderUid();
    const heroNpc = resolveCommanderHeroNpc(host);
    const commander = COMMANDER_BY_UID[uid] ?? COMMANDER_BY_HERO[heroNpc];
    return commander?.isMelee ? rules.rangedOnly : rules.meleeOnly;
}

/** Filter first, then choose a category, a nonempty tier and finally a spell.
 * Adding a spell never increases its category's or tier's total probability. */
function deal(
    host: CombatRuntimeHost,
    omg: OmgLoadoutEngine,
    seed: number,
    declined: readonly OtAbilityLootCard[],
    featured: boolean,
    saved?: string[],
): OtAbilityLootCard[] {
    // Restoring pinned identities consumes no randomness. Keep the stream for
    // appending cards separate from all deals and paid or saved redraws.
    const rng = new SeededRng(saved ? deriveSubSeed(seed, 0x1602) : seed);
    const heroNpc = resolveCommanderHeroNpc(host);
    const excluded = omg.GetCommanderExcludedCrossAbilities(lootPool);
    for (const card of declined) excluded[card.ability_name] = true;
    for (const name of blockedForChassis(host)) excluded[name] = true;
    const roles: Flags = {};
    const shown: Flags = {};
    const targets: Targets[] = [{}, {}, {}];
    const emptyTargets: Targets[] = [{}, {}, {}];
    const available = [false, false, false];
    for (const s of omg.GetCommanderBazaarSlotStates()) {
        if (!s.unlocked || s.slotOrigin === "EMPTY") continue;
        const role = (OMG_ABILITY_MAP[s.baseAbility] ?? GENERATED_HERO_BIRTH_ABILITY_META[s.baseAbility])?.roleTag;
        if (role !== undefined) roles[role] = true;
        if (!omg.IsLootDestinationReady(s.slotId)) continue;
        const isEmptyExtra = s.slotOrigin === "EXTRA" && s.baseAbility === "" && s.abilityName === "";
        const group = s.category === "ULTIMATE" ? 2 : s.category === "INNATE" ? 1 : 0;
        targets[group][s.slotId] = 1;
        if (isEmptyExtra) emptyTargets[group][s.slotId] = 1;
        available[group] = true;
        if (s.category === "BASIC") {
            targets[1][s.slotId] = 1;
            if (isEmptyExtra) emptyTargets[1][s.slotId] = 1;
            available[1] = true;
        }
    }

    const odds = oddsForAct(host.getAct());
    const buckets: OmgAbilitySpec[][][] = [];
    for (let group = 0; group < targets.length; ++group) {
        const tiers: OmgAbilitySpec[][] = [];
        for (let t = 0; t < odds.length; ++t) tiers.push([]);
        buckets.push(tiers);
    }
    const pinned: Record<number, OmgAbilitySpec | undefined> = {};
    let count = 0;
    for (const spec of lootPool) {
        if (excluded[spec.abilityName] || spec.heroNpc === heroNpc) continue;
        const group = category(spec);
        if (!available[group] || !(odds[spec.tier - 1] > 0)) continue;
        count++;
        const index = saved ? saved.indexOf(spec.abilityName) : -1;
        if (index >= 0 && index < rules.categoryWeights.length) pinned[index] = spec;
        else buckets[group][spec.tier - 1].push(spec);
    }
    const size = Math.min(count, rules.categoryWeights.length);
    // Keep legal saved cards at their quoted positions. Compact only when the
    // entire legal pool has shrunk below the last saved position.
    if (saved && size < rules.categoryWeights.length) {
        let hole = 0;
        for (let i = size; i < rules.categoryWeights.length; i++) {
            if (!pinned[i]) continue;
            while (hole < size && pinned[hole]) hole++;
            if (hole < size) {
                pinned[hole] = pinned[i];
                hole++;
            }
        }
    }

    const cards: OtAbilityLootCard[] = [];
    const categoryWeights: number[] = [];
    const tierWeights: number[] = [];
    const candidateWeights: number[] = [];
    const groupsAt = (weights: readonly number[], floor: number): number => {
        for (let g = 0; g < buckets.length; ++g) {
            categoryWeights[g] = 0;
            for (let t = floor - 1; t < odds.length; ++t) {
                if (odds[t] > 0 && buckets[g][t].length > 0) {
                    categoryWeights[g] = weights[g];
                    break;
                }
            }
        }
        return choose(categoryWeights, rng);
    };
    for (let i = 0; i < size; ++i) {
        const desired = rules.categoryWeights[i];
        const high = featured && i === 0;
        // A disabled tier stays disabled. If no featured spell remains, use normal odds.
        let minTier = high ? rules.featuredMinTier : 1;
        let pick = pinned[i];
        if (!pick) {
            let group = groupsAt(desired, minTier);
            if (group < 0) group = groupsAt(rules.fallbackCategoryWeights, minTier);
            if (group < 0 && minTier > 1) {
                minTier = 1;
                group = groupsAt(desired, minTier);
                if (group < 0) group = groupsAt(rules.fallbackCategoryWeights, minTier);
            }
            if (group < 0) break;
            const tiers = buckets[group];
            for (let t = 0; t < odds.length; ++t) {
                tierWeights[t] = t + 1 >= minTier && tiers[t].length > 0 ? odds[t] : 0;
            }
            const tier = choose(tierWeights, rng);
            if (tier < 0) break;
            const pool = tiers[tier];
            candidateWeights.length = 0;
            for (const spec of pool) {
                const match = roles[spec.roleTag] ? rules.kitRoleMultipliers[i] : 1;
                const variety = shown[spec.roleTag] ? rules.repeatRoleMultiplier : 1;
                candidateWeights.push((spellWeights[spec.abilityName] ?? rules.defaultWeight) * match * variety);
            }
            const idx = choose(candidateWeights, rng);
            if (idx < 0) break;
            pick = pool[idx];
            pool.splice(idx, 1);
        }
        shown[pick.roleTag] = true;
        const pickGroup = category(pick);
        cards.push({
            ability_name: pick.abilityName,
            label: pick.label,
            icon_uri: pick.iconUri,
            role: rules.roleLabels[pick.roleTag],
            tier: pick.tier,
            category: pick.category === "ULTIMATE" ? "ULTIMATE" : "BASIC",
            passive: pick.isPassive ? 1 : 0,
            targets: targets[pickGroup],
            empty_targets: emptyTargets[pickGroup],
            featured: high && pick.tier >= rules.featuredMinTier ? 1 : 0,
            gold: cards.length < rules.freeCards ? 0 : rules.goldByTier[pick.tier - 1],
        });
    }
    return cards;
}

@reloadable
export class AbilityLoot {
    private hooks?: AbilityLootHooks;
    private round = 0;
    private act = 0;
    private revision = 0;
    private hero = "";
    private seed = 0;
    private draws = 0;
    private free = rules.startingRerolls;
    private paid = 0;
    private featured = false;
    private cards: OtAbilityLootCard[] = [];
    private next: AbilityLootNextPhase = "NEXT_ROUND";
    private loading?: { index: number; slot: OmgSlotId };

    constructor(hooks?: AbilityLootHooks) {
        this.hooks = hooks;
    }

    public SetHooks(hooks: AbilityLootHooks): void {
        this.hooks = hooks;
    }

    private resolveHooks(hooksOverride?: AbilityLootHooks): AbilityLootHooks | undefined {
        return hooksOverride ?? this.hooks;
    }

    public ResetForNewRun(): void {
        this.round = 0;
        this.act = 0;
        this.next = "NEXT_ROUND";
        this.seed = 0;
        this.hero = "";
        this.free = rules.startingRerolls;
        this.paid = 0;
        this.draws = 0;
        this.featured = false;
        this.cards = [];
        this.loading = undefined;
        ++this.revision;
    }

    private changed(hooks: AbilityLootHooks, flush = false): void {
        ++this.revision;
        if (hooks.onChanged !== undefined) {
            hooks.onChanged(flush);
        }
    }

    private replaceHand(hooks: AbilityLootHooks, cards: OtAbilityLootCard[], flush = false): void {
        this.cards = cards;
        this.loading = undefined;
        const precache = hooks.host.getPrecacheQueue();
        if (precache !== undefined) {
            for (const card of cards) {
                precache.EnqueueAbilityPriority(card.ability_name, OMG_ABILITY_MAP[card.ability_name].heroNpc);
            }
        }
        this.changed(hooks, flush);
    }

    public ReadyRevision(hooksOverride?: AbilityLootHooks): number {
        const hooks = this.resolveHooks(hooksOverride);
        if (hooks === undefined) return 0;
        return hooks.host.getPhase() === "ABILITY_REWARD" &&
            this.round === hooks.host.getRound() &&
            this.cards.length > 0
            ? this.revision
            : 0;
    }

    public HasPendingInstall(): boolean {
        return this.loading !== undefined;
    }

    /** Only settled round transitions may issue a choice. Loading a hero, retrying
     * a defeat or reopening the HUD can never issue an extra hand. */
    public OpenReward(
        next: AbilityLootNextPhase = "NEXT_ROUND",
        featured = false,
        hooksOverride?: AbilityLootHooks,
    ): boolean {
        const hooks = this.resolveHooks(hooksOverride);
        if (!IsServer() || hooks === undefined) return false;
        if (hooks.canOpenReward !== undefined && !hooks.canOpenReward()) return false;
        const host = hooks.host;
        if (!host.isCommanderReady() || this.ReadyRevision(hooks) > 0) return false;
        this.round = host.getRound();
        this.act = host.getAct();
        this.hero = host.getSelectedCommanderUid();
        this.next = next;
        this.featured = featured;
        this.draws = 0;
        this.paid = 0;
        const baseSeed = host.runSeed > 0 ? host.runSeed : 1;
        this.seed = deriveSubSeed(deriveSubSeed(baseSeed, 0x1601), this.round);
        const cards = deal(host, hooks.omg, deriveSubSeed(this.seed, this.draws), [], this.featured);
        if (cards.length === 0) {
            this.replaceHand(hooks, []);
            return false;
        }
        if (hooks.setPhase !== undefined) {
            hooks.setPhase("ABILITY_REWARD");
        }
        this.replaceHand(hooks, cards);
        return true;
    }

    public LeaveReward(hooksOverride?: AbilityLootHooks): void {
        const hooks = this.resolveHooks(hooksOverride);
        if (this.cards.length > 0) {
            if (hooks !== undefined) {
                this.replaceHand(hooks, []);
            } else {
                this.cards = [];
                this.loading = undefined;
                ++this.revision;
            }
        } else {
            this.loading = undefined;
        }
    }

    private finish(hooks: AbilityLootHooks): void {
        const next = this.next;
        this.LeaveReward(hooks);
        if (hooks.onFinished !== undefined) {
            hooks.onFinished(next);
        }
    }

    // Only sandbox builds record offer-level information. Each row represents
    // a hand the player actually resolved, with the bank after that action.
    private record(
        hooks: AbilityLootHooks,
        action: string,
        cost: number,
        picked?: OtAbilityLootCard,
        slot?: OmgSlotId,
    ): void {
        if (hooks.isSandbox === undefined || !hooks.isSandbox()) return;
        const offers = this.cards.map(c => `${c.ability_name}:${c.tier}:${goldText(c.gold)}`).join(",");
        print(
            `[OT_SKILL_REWARD] seed=${this.seed} r=${hooks.host.getRound()} hero=${this.hero} draw=${this.draws}` +
                ` offers=${offers} action=${action} pick=${picked?.ability_name ?? "-"} slot=${slot ?? "-"}` +
                ` spent=${goldText(cost)} bank=${this.free} cap=${rules.rerollCap}`,
        );
    }

    private skipGain(): number {
        return this.next === "VICTORY" ? 0 : math.max(0, math.min(rules.skipRerolls, rules.rerollCap - this.free));
    }

    private reroll(hooks: AbilityLootHooks): void {
        const host = hooks.host;
        const cost = this.free > 0 ? 0 : redrawPrices[this.paid];
        if (cost === undefined) return;
        if (host.getGold() < cost) {
            host.sendToast("Not enough gold to redraw.", true);
            return;
        }
        const next = deal(host, hooks.omg, deriveSubSeed(this.seed, this.draws + 1), this.cards, this.featured);
        if (next.length !== rules.categoryWeights.length) {
            host.sendToast("Too few new abilities. You keep your redraw and gold.", true);
            return;
        }
        if (cost > 0 && !host.spendGold(cost)) return;
        if (this.free > 0) --this.free;
        else ++this.paid;
        this.record(hooks, "reroll", cost);
        ++this.draws;
        this.replaceHand(hooks, next, true);
        EmitGlobalSound("General.ButtonClick");
    }

    private install(
        hooks: AbilityLootHooks,
        index: number,
        card: OtAbilityLootCard,
        slot: OmgSlotId,
        hero: CDOTA_BaseNPC_Hero,
        destination: string,
    ): void {
        const host = hooks.host;
        const spec = OMG_ABILITY_MAP[card.ability_name];
        const precache = host.getPrecacheQueue();
        const heroNpc = resolveCommanderHeroNpc(host);
        if (
            this.ReadyRevision(hooks) === 0 ||
            !this.canEquip(hooks) ||
            host.getCommander() !== hero ||
            this.cards[index] !== card ||
            card.targets[slot] !== 1 ||
            !isEligibleAbilityLootSpec(spec) ||
            (precache !== undefined && !precache.IsAbilityReady(spec.abilityName, spec.heroNpc)) ||
            spec.heroNpc === heroNpc ||
            spellWeights[spec.abilityName] === 0 ||
            blockedForChassis(host).indexOf(spec.abilityName) >= 0 ||
            card.tier !== spec.tier ||
            !(oddsForAct(host.getAct())[spec.tier - 1] > 0) ||
            card.gold !== (index < rules.freeCards ? 0 : rules.goldByTier[spec.tier - 1]) ||
            destination === "" ||
            hooks.omg.LootDestinationKey(slot, hero) !== destination ||
            hooks.omg.GetCommanderExcludedCrossAbilities([spec])[spec.abilityName]
        ) {
            host.sendToast("Your options changed. Pick an ability and slot again.", true);
            this.changed(hooks, true);
            return;
        }
        if (card.gold > 0 && !host.spendGold(card.gold)) {
            host.sendToast(`You need ${goldText(Math.max(0, card.gold - host.getGold()))} more gold.`, true);
            this.changed(hooks, true);
            return;
        }
        const result = hooks.omg.EquipAbilityLoot(slot, card.ability_name);
        if (result.ok) {
            if (hooks.onReassertVisuals !== undefined) {
                hooks.onReassertVisuals(hero);
            } else {
                Dresser.reassertDressedHeroVisuals(hero);
            }
            if (host.onOmgLoadoutMutated !== undefined) {
                host.onOmgLoadoutMutated();
            }
            if (hooks.onInstalled !== undefined) {
                hooks.onInstalled(slot, card, this.next);
            }
        } else {
            if (card.gold > 0) host.grantGold(card.gold, "ability_loot_refund");
            host.sendToast(result.reason ?? "Could not equip that ability. Pick again.", true);
        }
        if (hooks.onRefreshModifiers !== undefined) {
            hooks.onRefreshModifiers();
        }
        if (!result.ok) {
            this.changed(hooks, true);
            return;
        }
        this.record(hooks, "pick", card.gold, card, slot);
        EmitGlobalSound(card.featured === 1 ? "Loot_Drop_Stinger_Arcana" : "Relic.Received");
        this.finish(hooks);
    }

    private pick(hooks: AbilityLootHooks, index?: number, slot?: OmgSlotId): void {
        if (
            typeof index !== "number" ||
            index < 0 ||
            index >= this.cards.length ||
            math.floor(index) !== index ||
            typeof slot !== "string"
        ) {
            return;
        }
        const card = this.cards[index];
        if (card.targets[slot] !== 1) return;
        const spec = OMG_ABILITY_MAP[card.ability_name];
        if (!spec) return;
        const host = hooks.host;
        const hero = host.getCommander();
        if (hero === undefined || hero.IsNull()) return;
        const destination = hooks.omg.LootDestinationKey(slot, hero);
        if (destination === "") return;
        const npc = spec.heroNpc;
        const precache = host.getPrecacheQueue();
        if (precache === undefined || precache.IsAbilityReady(spec.abilityName, npc)) {
            this.install(hooks, index, card, slot, hero, destination);
            return;
        }

        // A slow donor must not debit gold, replay a click on a later reward,
        // or require the player to click twice. Passing cancels the callback.
        this.loading = { index, slot };
        this.changed(hooks, true);
        const revision = this.revision;
        const engine = hooks.omg;
        const runSeed = host.runSeed;
        const ownerSeq = hooks.getCommanderSeq !== undefined ? hooks.getCommanderSeq() : 0;
        precache.EnqueueAbilityPriority(card.ability_name, npc);
        precache.EnsureAbilityReady(card.ability_name, npc, () => {
            const activeHooks = this.hooks ?? hooks;
            const curHost = activeHooks.host;
            if (
                this.revision !== revision ||
                !this.loading ||
                curHost.runSeed !== runSeed ||
                this.ReadyRevision(activeHooks) === 0
            ) {
                return;
            }
            const curSeq = activeHooks.getCommanderSeq !== undefined ? activeHooks.getCommanderSeq() : 0;
            if (activeHooks.omg !== engine || curSeq !== ownerSeq || curHost.getCommander() !== hero) {
                this.loading = undefined;
                this.changed(activeHooks, true);
                return;
            }
            this.loading = undefined;
            this.changed(activeHooks, false);
            this.install(activeHooks, index, card, slot, hero, destination);
        });
    }

    private canEquip(hooks: AbilityLootHooks): boolean {
        if (hooks.canAct !== undefined && !hooks.canAct()) return false;
        if (hooks.canEquip !== undefined && !hooks.canEquip()) return false;
        const host = hooks.host;
        const cmd = host.getCommander();
        return (
            this.hero === host.getSelectedCommanderUid() &&
            host.isCommanderReady() &&
            cmd !== undefined &&
            !cmd.IsNull() &&
            cmd.IsAlive()
        );
    }

    public OnAction(ev: AbilityLootEvent, hooksOverride?: AbilityLootHooks): void {
        const hooks = this.resolveHooks(hooksOverride);
        if (!IsServer() || hooks === undefined) return;
        const host = hooks.host;
        if (
            ev.rev !== this.revision ||
            (ev.PlayerID !== undefined && tonumber(ev.PlayerID) !== host.playerID) ||
            this.ReadyRevision(hooks) === 0
        ) {
            return;
        }
        if (hooks.canAct !== undefined && !hooks.canAct()) return;
        if (ev.action === "skip") {
            this.free += this.skipGain();
            this.record(hooks, "skip", 0);
            this.finish(hooks);
            return;
        }
        if (this.loading || !this.canEquip(hooks)) return;
        if (ev.action === "pick") {
            this.pick(hooks, ev.index, ev.slot_id);
            return;
        }
        if (ev.action !== "reroll") return;
        this.reroll(hooks);
    }

    public BuildNetTable(hooksOverride?: AbilityLootHooks): OtAbilityLootNetTable {
        const hooks = this.resolveHooks(hooksOverride);
        const cards: Record<string, OtAbilityLootCard> = {};
        const pending =
            hooks !== undefined &&
            hooks.host.getPhase() === "ABILITY_REWARD" &&
            this.round === hooks.host.getRound() &&
            this.cards.length > 0;
        if (pending) {
            for (let i = 0; i < this.cards.length; ++i) cards[tostring(i)] = this.cards[i];
        }
        return {
            rev: this.revision,
            round: this.round,
            pending: pending ? 1 : 0,
            cards,
            loadout_rev: pending && hooks?.getOmgRev !== undefined ? hooks.getOmgRev() : undefined,
            next_phase: this.next,
            loading_index: this.loading?.index,
            loading_slot: this.loading?.slot,
            tier_odds_csv: oddsForAct(this.act).join(","),
            featured_min_tier: this.cards[0]?.featured === 1 ? rules.featuredMinTier : 0,
            free_rerolls: this.free,
            free_cap: rules.rerollCap,
            skip_gain: this.skipGain(),
            paid_left: redrawPrices.length - this.paid,
            reroll_gold: redrawPrices[this.paid] ?? 0,
        };
    }

    private restoreHand(hooks: AbilityLootHooks, names: string[]): void {
        const host = hooks.host;
        this.hero = host.getSelectedCommanderUid();
        this.act = host.getAct();
        const seed = deriveSubSeed(this.seed, this.draws);
        const cards = deal(host, hooks.omg, seed, [], this.featured, names);
        if (cards.length === 0) {
            this.finish(hooks);
            return;
        }
        this.replaceHand(hooks, cards);
    }

    public OnCommanderBound(hooksOverride?: AbilityLootHooks): void {
        const hooks = this.resolveHooks(hooksOverride);
        if (hooks !== undefined && this.ReadyRevision(hooks) > 0) {
            this.restoreHand(hooks, this.cards.map(c => c.ability_name));
        }
    }

    public OnReload(hooksOverride?: AbilityLootHooks): void {
        const hooks = this.resolveHooks(hooksOverride);
        if (this.next !== "NEXT_ROUND" && this.next !== "VICTORY") this.next = "NEXT_ROUND";
        this.free = math.min(rules.rerollCap, this.free);
        this.paid = math.min(redrawPrices.length, this.paid);
        if (hooks === undefined) return;
        if (hooks.host.getPhase() === "ABILITY_REWARD") {
            this.OnCommanderBound(hooks);
        } else if (this.cards.length > 0) {
            this.replaceHand(hooks, []);
        }
    }
}
