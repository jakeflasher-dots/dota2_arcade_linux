# Lotus Ascent · Courier and progression review

**Design review only.** The route prototype shows [enemy introductions](encounters.md), flying courier markers and forward blinks. The combat reward packages below replace the previous common payout and district bonuses. No combat stages, loot grants or event choices are implemented here. Courier amounts and exact trades are candidates.

[Combat rewards](#combat-encounters) · [Illustrated field guide on this machine](../../../.cache/lotus_ascent/encounters/couriers.html) · [All 40 stories and outcomes](courier-events.md) · [Current route diagrams](four-routes.md) · [Decisions for review](#decisions-for-review)

## Combat encounters

The map uses **five** combat icons (plus **Courier event** for six total map legends) and one orthogonal **Mega** modifier applied to **Creep** and **Neutral** stops (with higher tiers / levels increasing the chance to roll Mega instead of Normal):

| Encounter | What happens | Rewards |
| --- | --- | --- |
| Creep | **Crystal Base** Twin-Heart Last-Hit & 100%-HP Deny encounter (`3 Melee + 1 Ranged` per side, exclusive Nemestice Crystal set). No timer, unrestricted abilities; consecutive last-hits/denies build tiered streaks (`3 / 5 / 7+`) that bolt the Enemy Heart, while misses reset the streak and damage Our Heart. Failing grants **no rewards** (not campaign game over). | Gold and a small fixed amount of XP (on victory) |
| Mega Creep | **Crystal Mega** Twin-Heart Last-Hit & 100%-HP Deny encounter (`2 Mega Melee + 1 Mega Flagbearer + 1 Mega Ranged` per side, exclusive Nemestice Crystal Mega set — higher wave clash DPS, 40% Flagbearer magic resistance, Flagbearer bonus bolt/heal, 2× Flagbearer miss penalty). No timer, unrestricted abilities; failing grants **no rewards** (not campaign game over). | A modifier, more gold than a Creep and a passive **TP Neutral** for slot 15 (on victory) |
| Neutral | Timed frenzy with standard neutral camps. Every living Neutral gets stronger as time passes; new spawns start at the current strength. First player death or timeout ends the frenzy. | More gold and better **Neutral** items for higher scores (active items for slot 16) |
| Mega Neutral | Higher-tier timed frenzy featuring Ancient / Mega neutral camps | A modifier, bonus Score, higher gold and higher-tier active **Neutral** items for slot 16 |
| Hero-Creep | A non-hero with a custom wearable loadout, abilities and items | Gold, fixed XP and **one** choice of draft. Choose basic abilities or innate abilities, then fill a compatible empty slot or replace an existing ability. |
| Act Boss | The boss has a breakable posture shield. | A relic and gold |
| Mirror | Face an exact copy of the player’s build. Earlier drafts called this encounter Mirage. | Fixed XP, gold and relics |

The remaining map category is a friendly courier. Its event resolves on the mountain. A visit grants only the chosen outcome. E11 is the sole candidate for courier XP.

**Reading a fork.** A Creep and a Mega Creep offer different plans even when both branches converge at the next tier: the Creep (`C`, Crystal Base) advances the XP bar via a standard Twin-Heart Last-Hit & 100%-HP Deny clash, while the Mega Creep (`C+`, Crystal Mega with Flagbearers) raises the clash speed and miss stakes for a modifier, more money and a passive TP Neutral. Neither encounter has a timer or restricts hero abilities, and losing Our Heart ends the stop cleanly with **no rewards** rather than ending the campaign run. Likewise, a Mega Neutral escalates the Neutral frenzy into Ancient-tier enemies with an added modifier and richer Score/Gold/Neutral rewards. On the chart, both share the single **Mega** ember tint + flame corner badge over their base icon (`Creep` mask or `Neutral` paw). Taking a Neutral scores one timed encounter regardless of how many enemies spawn. Counting each kill as a separate Creep reward would inflate both gold and XP.

**Creep/Elite purge & cosmetic split.** Legacy lane-creep (`ED*`) and elite-creep (`EC*`) unit definitions, promotion rules, elite VFX, and all 72 creep abilities / 37 modifiers (`34 Lua/TS + 3 KV`) have been purged from the live Lotus Ascent runtime and archived in the offline [orphan creep abilities & modifiers guide](orphan-creep-abilities.html). Vanilla **Crystal (Nemestice)** Base & Mega models are reserved exclusively for Creep (`C`) and Mega Creep (`C+`); all other lane-creep cosmetic sets (Diretide, Crownfall, Dark Carnival, Woodland 2021, Reptilian, Cavernite, Mushroom) are reclassified exclusively for **Neutral** (`N` / `N+`) encounters (see [neutral-encounters.html](neutral-encounters.html) and [unique-creature-models.html](unique-creature-models.html)).

**One result per landing.** When the Neutral timer or first death ends the frenzy, stop spawning, freeze the score and resolve a single result even if the two signals arrive together. The score determines the loot. Converting that result to spendable Bazaar Score and counting it as a victory for courier contracts both need a separate decision. E09, E21 and E31 use victories as triggers. The player’s first death still ends the frenzy if a revive is available.

**Choosing a draft.** A Hero-Creep offers one category choice and one ability from the selected draft. Preview the outgoing ability, affected ranks and displaced mutation before confirmation. The other category yields no second pick. Gold and XP travel with either choice. Neither the old automatic end-of-district hand nor a generic draft for every victory is part of this proposal.

### What carries over from Tavern

| Existing source | Implication for Lotus |
| --- | --- |
| [Dedicated inventory slots](../../outworld_tavern/src/vscripts/core/commander_inventory.ts) | The [Lotus fork](../src/vscripts/shared/equipment_slots.ts) separates 46 passives in TP slot 15 from 31 actives in Neutral slot 16. Compare an incoming item with its own slot. All three backpack slots are fully active for ordinary gear. |
| [Ability offers](../../outworld_tavern/src/vscripts/core/ability_loot.ts) and [birth innates](../../outworld_tavern/docs/forge-and-bazaar.md#fixed-birth-innates) | Reuse destination validation and revalidate after loading. Tavern’s passive category includes passive basics and protects the birth innate. A Lotus innate draft needs its own ability pool and an explicit rule for which slots may change. |
| [Boss poise](../../outworld_tavern/src/vscripts/modifiers/ot_encounter_unit_modifiers.ts) | Tavern builds pressure from damage and control, then briefly staggers a boss at full poise. Decide whether the Lotus shield also absorbs HP damage and how it recovers before porting it. |
| [Mirage spawner](../../outworld_tavern/src/vscripts/core/mirage_duel_spawner.ts) and [attribute ledger](../../outworld_tavern/src/vscripts/core/attribute_bonus_ledger.ts) | Tavern applies an act-specific HP multiplier and floor, and its mirror flag suppresses attribute Spell Amp. Both would distort an exact copy. Snapshot the player’s level, build, equipment, abilities, mutations, blessings, active relics, permanent stats, Spell Amp and Item Potency once at entry. Give the copy independent state and no extra scaling. |

Frenzy affects existing enemies and new arrivals together. At each increase, update the active wave once and store the current strength for new spawns. Stop updates at first death or timeout. Never grant a Creep payout per kill. Tavern’s single-arena testbed keeps its own rules. A route preview needs only the template and reward categories. It creates no countdown, waves, AI or Mirror simulation.

## The visit

A fork offers **Equipment** on one path and **Reforge** on another. The top-right buttons select a direction. The top-left graph locates the landing. The bottom-left panel shows the shared UID, encounter icon, encounter type and name. Left-clicking a mountain figure pins that preview without changing the route. Hovering over a button or graph pin temporarily previews its destination. The large icons identify the courier’s event type and possible rewards. Specific goods, prices, quantities and odds stay hidden until arrival.

On arrival the camera settles on the same piece of ground. The actual flying courier and hero share the pedestal. Replace the right-hand travel choices with a two-choice conversation. Keep the route chart available for delivery planning. Show a short sentence, the two offers and their exact consequences. No V.S. screen, teleport, extra stage, combat AI or countdown. For example, the Equipment path could reveal Slobbering Strong Boxhound.

> **The panting chest**  
> The lock pants. Each time the hound yawns, three objects flash between its teeth.
>
> **Scratch its chin** — Keep one of Iron Talon, Arcane Ring or Ring of Aquila.  
> **Take the loose change** — Pocket 160 gold.

The three items above illustrate an early chest. Inspect a piece without taking it. If replacing Iron Talon with Arcane Ring, show **−20 attack speed, +8 Intelligence, flat armor unchanged** before derived changes. Both items give 3 armor in [the Neutral catalog](../data/items/neutral.json). The player confirms only after seeing the outgoing item and effective result.

**Settlement and clearing remain separate.** Once confirmed, grant the result exactly once, show the receipt and reopen the outgoing roads. The encounter count stays where it was. On the next valid uphill blink, center the grounded version of that cosmetic and increment the count. Reopening the HUD, reconnecting, scouting or changing inventory cannot issue a second reward.

## Reward types before the blink

Open **Legends** in the chart header. The [symbol catalog](route-icons.md) pairs each icon with a short label. On the lower-left card the encounter icon and type sit beside the UID. The courier event appears before the divider. Rewards remain icon-only. Gold leaves mark a passive TP Neutral. A storm cloud marks an active Neutral.

Use the category that the available offers actually provide. If a fallback changes the reward family, resolve that before showing the fork. The illustrated review guide deliberately includes the full information needed to evaluate all 40 stories.

## What the player can learn from a courier

| Group | Story IDs | What changes |
| --- | --- | --- |
| [Travelers](courier-events.md#travelers) | E01–08 | The chest hound, honey thief, stone smith, auctioneers, exchange cart, apothecary, gambler and warehouse each trade in a distinct service. |
| [Lotus Ascent](courier-events.md#lotus-ascent) | E09–16 | Deliver a letter along an existing branch, risk a growing reward, escort a lost flock. |
| [Mount Cineris](courier-events.md#mount-cineris) | E17–24 | Accept a loan, surrender a paid mutation, stake gold on surviving a fight without a revive. |
| [Twin Moon](courier-events.md#twin-moon) | E25–32 | Read a future offer, reclaim sold equipment through a Mirror, predict the exit at 12C. |
| [Drowned Stair](courier-events.md#drowned-stair) | E33–40 | Salvage an old item, exchange a shell, recover a replaced skill and spend leftover redraws before the last boss. |

Three meetings illustrate the intended range.

- **E02 · Honey Heist Baby Roshan.** Two relics are stuck to its paws. Preview the actual passives and choose one. Draw from unowned relics and reserve the four act drops first. A full active rack still allows ownership. Equipped relics change only when the player chooses a slot.
- **E03 · Vaal the Animated Construct.** Bank two normal stat reforges, or select one of five revealed double-strength common stat increases. Both choices affect only the hero's permanent attributes. A player near a cap can see the exact remaining gain.
- **E18 · Doomling.** Borrow 240 gold to finish a purchase now. The next three eligible ordinary victories pay 100 less each. Display the cost of 60 gold and the number of payments left. Burning the contract instead gives 30 Score. No collection from bosses, couriers or defeats. Each payment needs guaranteed gold before the deal can appear.

Valve's [Aghanim's Labyrinth](https://www.dota2.com/aghanim) ties route choices to rewards. Mega Crit described [event eligibility and difficult choices](https://www.megacrit.com/news/2025-6-12-neowsletter-issue-11/) and later [reported player choices for event dilemmas](https://www.megacrit.com/news/2026-4-17-neowsletter-issue-21/). For Lotus, compare how often each reward type attracts a visit with how often each eligible offer gets accepted after arrival.

### Mandatory exchanges

| Event | Before arrival | What the player trades |
| --- | --- | --- |
| E15 · Baekho | Stats | One invested attribute point for attack speed or armor. Only an existing permanent investment can be transferred. Base stats, natural growth, gear and temporary bonuses stay intact. |
| E20 · Moil | Gold / Score | Exchange gold for Score or Score for gold. Both quotes show the resulting balances. |
| E29 · Faceless Rex | Skill | Trade a drafted ability for a compatible alternative. Choose between keeping its role and changing direction. Protect innates and birth skills. |
| E37 · Hexgill | Equipment / Gold | Exchange ordinary equipment for a comparable piece or a less expensive piece with a gold rebate. |

**Once entered, one exchange is compulsory.** There is no pass, cash-only penalty or forfeited combat reward. Offer two legal trades. The player selects the outgoing asset and sees the incoming choice and net changes. Closing the panel or reconnecting restores the same decision. Movement stays locked until a single atomic swap succeeds. Each offer must give a usable benefit.

Choose a mandatory event only when its required assets and two valid exchanges are available. If a build has no eligible item, skill or investment, use an eligible visitor for that reward family before arrival. Do not assign an impossible exchange. Reserve the assets when the blink commits. An interrupted or failed transaction leaves both sides intact and the player can retry. An attribute exchange is a separate operation from a Reforge.

### Stakes, failures and follow-through

| Situation | Proposed behavior |
| --- | --- |
| Optional risk | Show net gain and net loss, exact probability and alternative before the player commits. Outcomes are bound to the event seed. E07 has an even chance of +300 or −100 gold, an expected gain of 100 gold, against a certain 50 Score. |
| Eligibility | Deal only hosts that make sense for the remaining route. Keep the advertised reward type stable. Choose the offer using current holdings. Avoid any assignment that could leave a mandatory visit without a legal trade. |
| Full inventory | Offer an explicit replacement with a comparison, or a displayed non-item alternative. No automatic drop, hidden sale or destructive swap. A player may decline a merchant before payment. |
| Gift or traded item | Record actual gold paid, including zero for gifts. For a swap carry at most the prior paid basis plus new payment, capped by the incoming list price. Track that basis through resale and combinations. No free item can be sold back at full catalog price. |
| Delayed promise | Record the exact target, amount, expiration and remaining wins. Advance it on the named event only. A route promise can expire when its branch becomes unreachable. Show the consequence before committing to that branch. |
| Conflicting promises | Never pledge the same income twice. A debt cannot exceed the remaining guaranteed payouts. Cap redraw penalties at one pending restriction. A promise that requires a later service must have a reachable deadline before the last boss. |
| Cross-act story | E16 pays for helping the penguin even if E28 never appears. Keep the feather for the moon rabbit. If both meetings occur, the skiff offers two additional legal passive mutations. The feather occupies no equipment slot. |
| Reset | Carry the build, resources, seen events and valid promises into the next act. A new run resets them. If keeping the current act restart, restore the entire act-entry snapshot, including the same offers and random streams. Never retain repeatable payouts from a reset act. |

## Deal events without changing the map

The [original labeler](../tools/route_graph.py) cycles three inlay colors across a row. The [current preview](../data/encounters/visits.toml) assigns ordinary encounters (including Mega Creep and Mega Neutral) to these inlays by tier. The last two landings always hold the Act Boss and then the Mirror. The [route study](four-routes.md#how-the-seed-changes-the-route) found routes with as many as 15–17 couriers **in one act**. Simply assigning ten names to these stops would repeat hosts and could starve an event-heavy build of XP.

**Proposed target** · Keep the approved edges, tier heights, widths, district boundaries and all 104 encounters. Aim for 4–7 visits per act, about 5 on a typical route. That gives about 20 of the 40 stories in a run. These are design targets for a future randomized deal. The current preview uses a fixed cast.

1. Author a small set of possible encounter distributions for each fixed graph. Keep the six base encounter types and Mega modifier separate from map geometry. Count the minimum and maximum visits, Mega rewards, exchanges and combat XP along each path in the real map generator. Preserve different choices at shared forks.
2. Deal eight local hosts and two travelers to each act from a run seed. Assign Honey Heist only after the opening act. The two special travelers, Honey Heist and Vaal, should be reachable in the overall deal, with no promise the chosen path sees them.
3. Allow the same cosmetic on two mutually exclusive routes only when no path can reach both and no immediate fork offers both copies. Cap the maximum visits on a path below the host count. If a deal fails the constraints, use a previously accepted distribution. Never edit a connection to rescue a roll.
4. Keep encounter locations, courier identities, each offer, wager outcomes, skill drafts and stat choices on independent seed streams. Scouting consumes no randomness. The displayed reward family remains consistent through arrival.
5. The existing stone [inlays](../scripts/stonework.py), [chart](../scripts/chart.py) and [initial figures](../scripts/landscape.py) currently depend on build-time labels. An initial live slice can keep the existing event locations and vary only the visitors. Broader per-run category changes need neutral permanent inlays and a consistent runtime icon and figure update. Preserve the existing route-only demo.

| Mountain | Specific considerations |
| --- | --- |
| Natural | Use the long separations at 05B and 15B for delivery choices. Preview which arm can reach the reward. A later turn never jumps an edge. |
| Cineris | All paths pass 06A, 12A and 18A. A contract signed above a gate must fit the number of remaining wins. |
| Twin Moon | Keep a useful service on both chains. E32 can sit at 12C because its two legal exits are 13B and 13C. Either trail remains clickable regardless of the chosen promise. |
| Drowned Stair | 18B occurs on about 82% of complete paths. Avoid concentrating a rare relic there. Use the wide tiers around 8, 15 and 21 to contrast equipment offers with fights. |

## XP, reforging and the economy

**Combat XP is fixed by encounter.** Creep (on Twin-Heart victory; failing yields **no rewards** rather than game over), Hero-Creep and Mirror award XP. Mega Creep, Neutral, Mega Neutral and Act Boss have no XP in this draft. Taking a different route never scales, cancels or supplements the XP of a given fight. A normal courier visit grants **zero XP**. Only the dedicated XP courier can award event XP. Reforging purely strengthens hero stats. A Reforge cannot pay XP, gold, Score, gear, an ability, an additional charge or a temporary effect.

**E11 · Shroomy** is the proposed XP specialist in this set. Choose a safe 60 XP or wager for 140 XP. The other 39 visitors have no XP payout, including fallback offers, quest completions and delayed bonuses. Event XP and combat XP each appear on their own receipt. A trade cannot alter a past or future combat payout of XP.

**Proposed** · One banked charge opens five eligible permanent stat increases. Choose one. Show the new total and cap. The 15 initial stat choices are Strength, Agility, Intelligence, all attributes, attack damage, attack speed, max HP, max mana, HP regen, mana regen, armor, evasion, movement speed, buff duration and debuff duration. A charge may be saved through any number of fights or acts. At max level a Reforge has its full value.

[Tavern's engine](../../outworld_tavern/src/vscripts/core/body_forge_engine.ts) includes a fixed XP grant. Its [catalog](../../outworld_tavern/data/balance/body_forge_specs.jsonl) also contains XP, gold and a free Reforge. The [Lotus Reforge fork](../src/vscripts/core/body_forge_engine.ts) excludes these from ordinary and automatic picks, mastery rewards, legendary bonuses and preview text. XP should come from one settlement record. Prevent native kill XP from adding a second payout. Rebuild level growth from the base curve. Rebuild invested stats from permanent sources only.

### Comparing two routes

These examples compare reward budgets for a 26-encounter act independently of the preview placements. Each has five couriers and 21 fights, including one Act Boss and one Mirror.

| Route | Creep | Mega Creep | Neutral | Hero-Creep | Mirror | Fights paying XP | Hero-Creep drafts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 7 | 4 | 4 | 4 | 1 | 12 | 4 |
| B | 8 | 3 | 4 | 4 | 1 | 13 | 4 |

Replacing just one Mega Creep with a Creep gives route B one extra small XP payout. Route A has an extra modifier, more guaranteed gold from that fork and one more TP Neutral offer. Both routes can earn different amounts of gold and equipment in their four Neutral encounters. Each offers four chances to choose between basic and innate drafts.

Calculate XP by summing only the fixed Creep, Hero-Creep and Mirror awards along the path. Add the actual E11 result separately. Resolve both minimum and maximum combat XP on the fixed graph before tuning levels. The former level projections based on courier count alone no longer apply. [Tavern’s level thresholds](../../outworld_tavern/data/balance/body_forge.toml) remain a reference for that comparison.

There is no blanket gold, Score, Reforge or ability payout. The prior district bonuses are excluded from these totals. Courier stories still refer to spendable Score and specific shop or draft opportunities. Before dealing an offer, require a reachable service or valid alternative. In particular, E20 needs a spendable balance in both currencies and E26 needs a real future hand. The proposed Reforge events still work without automatic district grants.

## Hero and item information during a visit

Use the space vacated by the native minimap. Keep Lotus's separate route chart available for scouting. A click-through readout sits in the lower left. Put the interactive tabs and any pinned detail above it at Y < 756. Suppress this panel during an enemy introduction. Leave Tavern's existing status dock alone.

| View | Information |
| --- | --- |
| Hero | Level, XP to next level, banked Reforges, HP, mana, regen, current effects, active obligations and next expiry. |
| Stats | Show a selected total broken down by base and level, training, Reforges, each physical item, active relics and temporary effects. Show any cap and the actual stacking formula. |
| Gear | List individual item instances by slot and separate relics and blessings. Show unconditional stats, current scaled effects, charges, cooldowns and dormant conditions. |
| Offer | Compare equipped and incoming items in one slot. Include outgoing effects and unique-passive conflicts. Explain a capped or ineffective gain before confirmation. |

Use [Tavern's status views](../../outworld_tavern/src/panorama/tavern/selected_stats.ts), [stat breakdown](../../outworld_tavern/src/panorama/shared/extra_stats_shared.ts) and [item scaling](../../outworld_tavern/src/vscripts/shared/item_potency_specials_shared.ts). Reuse [committed contributions](../../outworld_tavern/src/vscripts/core/attribute_bonus_ledger.ts) and [combat snapshots](../../outworld_tavern/docs/static-stats.md). Count physical slots 0–8, 15 and 16 once each under the adopted inventory rules. Keep temporary buffs outside invested stats. Spell Amp and Item Potency never multiply together. Record a change on equip, sale, level, stat investment, proc or expiry. Do not poll stats. If a desired value lacks an event source, leave its trigger explanation visible and discuss the cost before implementing a live counter.

## Delivery plan if approved

1. **Start with the three named meetings.** Use the exact flying and ground pairs for E01, E02 and E03. Bring over the minimum item, English description, permanent stat and relic records they need. Keep the existing graph, direct launch, district art, enemy presentation and route-only baseline. Use a single static conversation panel. Ship a real receipt and a working effect for each choice before expanding the roster.
2. **Add services and trade.** Expand the bottom-left comparison panel and use the same pricing and effect calculation for every offer. Then add Gama, Carty and the automaton to exercise prices, full inventory and multi-item swaps.
3. **Add route-aware offers.** Implement deliveries, debt, target markers, history, a dedicated wager stream and late-offer eligibility. Expand one mountain at a time. Include E16 and E28 in the same live trip and try each branch of E32 in separate runs. Add the remaining stories once their required systems exist.
4. **Review in the real client.** Live testing is reserved for the player unless they authorize a new session. Review all selected cosmetics at actual pedestal scale, including the hero-sharing offset, idle loops, the departure marker, quick clicks, unavailable choices, reconnect and reset. Capture in-game decisions and receipts. Compare first arrival, same-host revisit, item inspection, time between frames, memory and act transfers with the [existing baseline](performance.md). No scripted or simulated tests. No changes to video settings.

### Runtime and data boundaries

- Author event definitions, English text, prices, weights, limits and effect parameters under Lotus data after approval. Keep separate keys for host definition, story, offer, recipient, reward and expiration. Use stable IDs across reordering. Keep hero progression, equipment, relic and skill state across all four acts.
- Use one server-owned visit keyed by run, act and stop. A quote includes the journey revision, build revision, offer identities, exact costs, effects and a single-use receipt. Block both movement paths while a decision is open. If a delayed load completes after a state change, revalidate ownership, price, destination and eligibility. Reject a stale request without losing the item or spending twice.
- Resolve item delivery and payment together. Give [inventory](../../outworld_tavern/src/vscripts/core/commander_inventory.ts) an explicit zero paid basis for gifts. Filter owned relics before [granting](../../outworld_tavern/src/vscripts/core/boss_relic_controller.ts). Share [ability validation](../../outworld_tavern/src/vscripts/core/ability_loot.ts) while keeping the allowed categories and slots explicit for each offer. Adapt [Tavern's portable host](../../outworld_tavern/src/vscripts/core/combat_runtime_host.ts) without importing its round scheduler. Lotus now owns an [independent gameplay fork](commander-port.md).
- Reuse the current act's display pool. Prepare only the selected host pairs, reuse one conversation view and stop host effects on departure. Keep other mountains free of event thinkers, shop refreshes, animated visitor copies and idle event particles. Update delivery obligations only on the relevant purchase, victory, departure or act boundary.
- The asset study read 218 courier definitions from the installed archive with Source 2 Viewer. The illustrated edition includes the exact Radiant pair and looping idle names for each of the 40 selected hosts. Preserve Boxhound's `primal_cheast` spelling and Honey Heist's capitalized `Idle_flying`. A menu thumbnail can depict a style or particles outside the base body. These are asset references, not in-game render results. None of the 40 new visits has been implemented or live-tested.

## Decisions for review

| Decision | Why it matters |
| --- | --- |
| What does the Mega modifier affect, how long does it last and can copies stack? | A temporary effect expires separately. A permanent investment needs an owned source in the attribute ledger. |
| Which Neutral results count as victories, and does the score also buy Bazaar mutations? | Contract triggers, revive stakes, payout tiers and the supply of spendable Score depend on the distinction. The reward curve for each score band is still open. |
| Should the second draft offer Tavern’s passive basics or a new pool of true innates? | Tavern protects the birth innate in slot 6. It offers passive basics for slots 7 and 8. Courier skill trades protect innates. Draft size, pricing and redraws are open. |
| Does boss posture absorb damage or just create an opening when broken? | The difference affects incoming HP damage, recovery and how the player reads the shield. |
| Which state is copied at Mirror entry, and which relics can it award? | Confirm treatment of current health, mana, cooldowns and short-lived buffs. Resolve quantity and overlap with the four boss drops and E02 before dealing relics. |
| What fixed XP and gold amounts apply, and when are stores available? | Compare paths once rewards, modifier values and eligible shop visits are defined. Budget E18 against guaranteed wins only. |

Review the [40 candidate couriers and choices](courier-events.md) together. The [illustrated edition](../../../.cache/lotus_ascent/encounters/couriers.html) includes their inventory portraits. The [print edition](../../../.cache/lotus_ascent/encounters/lotus-couriers.pdf) groups the candidates eight to a page. Exact trades, event frequency and prices are still proposals.

Use the story ID when suggesting changes. For example, “E03 always gives two Reforges” changes Vaal alone.

