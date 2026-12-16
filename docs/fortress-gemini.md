# Twin-Heart Fortress implementation brief for Gemini

## Paste into Gemini

> Work in `/home/jakeshea/dota2-arcade-linux`. Read `AGENTS.md`, `addons/stamina_lab/docs/fortress-gemini.md` in full, the previous plan and walkthrough linked there, and the current authored sources. This brief supersedes conflicting instructions in the previous plan. Implement all seven gameplay decisions and the polling-removal pass. Preserve unrelated work, including uncommitted changes. Keep Fortress playable in Stamina Lab and prepare the Lotus combat and settlement contracts without mounting the stage in Lotus.
>
> **Preserve gameplay accuracy and graphics quality throughout the optimization.** Only the seven explicit design decisions authorize gameplay changes. Replace unnecessary polling with events, snapshots refreshed on change and exact deadlines. Never lower visual quality, animation smoothness, particle counts, effect duration, update rates or simulation accuracy to meet a polling target. Keep necessary simulation and rendering active. If equivalence is uncertain, preserve the affected path, explain the tradeoff and ask before changing its behavior. Continue independent work.
>
> **In your final reply, list every poll you actually removed and its consequences.** Follow the report format in the brief. Give one row per removal with the original rate and source, replacement, gameplay impact, graphics and VFX impact, performance tradeoff, evidence and manual check. Separately list remaining polls and necessary periodic work. Compile serially only when the client is closed. Do not launch, close, control or capture Dota. No offline tests. Report build results and leave live verification to me.

## Scope and order

- Previous [implementation plan](file:///home/jakeshea/.gemini/antigravity-cli/brain/8d5a0266-edf7-4b6e-a24f-f91d9d1c22d7/implementation_plan.md) and [walkthrough](file:///home/jakeshea/.gemini/antigravity-cli/brain/8d5a0266-edf7-4b6e-a24f-f91d9d1c22d7/walkthrough.md). Check their claims against the source. The earlier compile did not establish runtime behavior.
- Paths below start at `addons/stamina_lab` or `addons/lotus_ascent` as indicated. Check both worktrees before editing. Keep the two addons independent. No geometry replacement, campaign activation, unrelated balance pass or generated assets in Git.
- The numbers refer to the original review. Implement in dependency order, starting with 4 and 5, then 1–3, then 6 and 7. Apply the event and snapshot rules throughout. Keep changes to existing Lotus item and ability systems in a separate reviewable pass.
- Preserve the Dark Carnival scene, Crystal C/C+ lineups, untimed encounter, invulnerable structures, native bars, free camera, stage switching, automatic defense, Arena and Lair gameplay. Loss ends the encounter with zero rewards. Keep the existing first-lethal outcome lock and single demolition.

## Stamina Lab

Start with [fields.ts](../src/vscripts/lab/fields.ts), [duel_host.ts](../src/vscripts/lab/duel_host.ts), [unit_state_soa.ts](../src/vscripts/core/unit_state_soa.ts), [attack_records.ts](../src/vscripts/modifiers/attack_records.ts), [encounters.toml](../data/encounters.toml) and [stages.toml](../data/stages.toml).

### 4. A cleared wave stays cleared

Assign one increasing wave ID to each pair of Radiant and Dire groups. Stamp actors with run, wave, side, role and spawn identity. Keep per-wave living counts and global capacity counts. A validated death changes each count once. Preserve the wave reference while any survivor or unresolved attack needs it.

- When the last enemy from wave A dies, mark A cleared permanently. Use this flag for both the Commander's cleanup attack multiplier and neutral tower consumption. Wave B cannot revoke either. Keep the Dire tower's increased damage against allied creeps. A Dire tower kill before A clears still counts as a miss.
- Spawn full pairs only. Validate that one complete formation fits the per-side cap. Reserve both sides before issuing orders. If either side lacks space when the fallback expires, record one pending wave and disarm the timer. The death that frees enough space releases it once. When the whole field empties, the full-clear delay takes precedence. Cancel pending work on end, replay and stage change.
- Keep one replaceable wave deadline. Default timing remains 22 seconds for C, 20 for C+ and 0.4 after a full clear. A stale callback must check both the run and scheduling revision. Never rescan units to decide whether to spawn.

### 5. Restore lane approaches and give the player first contact

The current straight path sends one Radiant front slot about 83 units from its tower. The combined hull radius is 94. The template already contains approach bends in [default_ents.vents](../../../research/unpacked/3754979273_my_last_hit/maps/my_last_hit/entities/default_ents.vents#L491).

- Use the original `goodguys_2` and `badguys_2` approaches. With the existing XY offset these are local `(-960, -320)` and `(192, 576)`. The original river targets are `(-320, 192)` and `(-352, 224)`. Derive Z from the playable terrain. Preserve lateral spacing through the bends and queue native attack-move orders onward to the opposing T1.
- Validate the swept paths of every spawned slot against the navigation mask, tree trunks, tower hulls and starting Commander in the real generator. Use actual spawn spacing and radii. Keep waypoints in authored stage data. Compare contact at the river during manual play. Treat the old 0.003-second claim as a centre-line estimate.
- Disable idle acquisition **only for the Fortress Commander**. Leave deliberate attack-move, target attacks and the 100%-HP right-click/A-click deny available. Preserve normal acquisition for towers and creeps.

### 1. Reward contested denies only

Track a per-ally engagement bit. Set it on the first confirmed positive damage exchanged with an opposing lane creep while the ally's wave is open. An issued order, nearby enemy, tower hit or Commander hit cannot set it. Read the stored bit and wave state at death. Use the existing damage/attack events with one shared listener. Do not sample HP, distance or attack targets.

| Death during LIVE | Resolution |
| --- | --- |
| Commander or verified owned damage secures an enemy creep | Eligible last hit |
| Intentional Commander deny of an engaged ally whose wave is open | Eligible deny |
| Player denies before engagement | Neutral, preserve the current streak, no Heart damage, bonus or penalty |
| Ally of an already cleared wave dies, including under tower or to a late projectile | Neutral cleanup, no streak change or payout |
| Other enemy death, or non-player loss of an ally while its wave is open | Miss, reset streak, debit our Heart |
| Scripted teardown, despawn, stale or duplicate event | Ignore |

Keep the 2.5× cleanup multiplier on intentional Commander attack damage to cleared allies only. Normal and accelerated neutral cleanup must never increase the scoring deny count. Communicate the difference in the HUD. Four separate enemy last hits from streak zero in C followed by four cleanup denies give streak 4 and 200 total enemy Heart damage.

### 2. Remove Flagbearer healing

Remove `flagbearer_heal_our_heart`, the heal branch, stale in-flight heal reconciliation, heal callouts and all related claims in both languages and Lotus docs. A scoring Mega Flagbearer adds the configured offensive bonus once when its action earns a damaging tier. Keep double miss cost, including when the player edits base penalty in PREP. Derive it from one authored multiplier. A neutral Flagbearer has no effect.

Maintain server-owned committed and displayed HP for each Heart. Reserve damage at scoring time and apply the visual decrement on projectile impact from stored amounts. A projectile cannot reverse the committed winner or apply twice. Handle failed launches, out-of-order impacts and callbacks from an earlier run. Use the same resolution path for fallback and normal impacts.

### 3. Count distinct attacks and casts

The current order filter drops cast orders, the four lab abilities are passive and the Commander has zero mana. Make the rule playable. In Fortress LIVE, allow legal ability orders for the Commander and explicitly controlled units, with normal targeting, team and stage checks. Preserve protection against direct structure damage, out-of-stage commands, parked units and orders after the outcome locks. Keep the lab's existing defense passives. Include a usable Fortress-only area spell and a delayed multi-hit example via the native ability bar. Supply their costs and resource budget in local data and restore them on exit. No custom defense keys.

1. Assign an action ID to each actual attack and successful cast. Link attack records to the actor's spawn identity. Give each new cast a fresh serial. Carry the originating ID through cleave, secondary hits, projectiles, DoT instances and triggered effects. Do not group by frame, ability name or a time window. Two overlapping casts of the same spell remain distinct.
2. Verify true owner, active run and source when damage occurs. A controlled summon's own basic attacks have distinct attack records. A visual proxy inherits its source action and earns no independent credit. Route owned damage through the damage filter and the same attribution rules used for deaths. The existing duel-only attack handler rejects field targets and the current target-side shot tracker misses creep-to-creep shots. Handle these explicitly.
3. Keep `entity_killed` as the sole scoring commit. Associate the exact killing damage context with that victim and validate the event attacker and inflictor. Never reuse a previous nonlethal hit as kill evidence. Where a native effect lacks an action ID, provide an explicit adapter or report the unsupported source. Do not manufacture one cast per victim.
4. The first eligible kill for an action advances the streak once and fixes its tier. Count all legitimate last hits and denies separately for display. Before tier one the action deals zero Heart damage, including bonuses. For a damaging action, each extra eligible victim adds a small capped bonus. Apply each eligible Flagbearer's bonus exactly once, independent of victim order. After a miss invalidate the prior chain's delayed bonuses. An already credited action cannot restart a chain.
5. Release action records on attack retirement, cast/effect completion or cancellation, after their remaining children resolve. Clear everything on teardown. Group tier feedback once per action. Retain the individual kill counts. Avoid an ever-growing set in an untimed fight.

**Proposed initial tuning** is 25 extra Heart damage per additional eligible victim, capped at three extra victims per action. Store both values in `data/encounters.toml`, allow zero to disable, and expose them in PREP. With the current tiers, one four-kill spell from streak 0 reaches 1 and deals 0. From streak 2 it reaches 3 and deals 175, or 275 with one Mega Flagbearer. Four independent attacks from zero reach 4 and deal 200.

## Lotus Ascent

### 6. Scope deny exceptions to the specific attack

Review the individual changes in [combat_damage_hub.ts](../../lotus_ascent/src/vscripts/core/combat_damage_hub.ts) against Git history. Replace only the gates introduced for Fortress denies. Preserve pre-existing team checks and unrelated edits.

Use an explicit server-owned deny context for a registered allied lane creep in the active C/C+ encounter, from a legal Commander attack on that target. Carry the context across ranged travel, cancellation and nested effects. Scope the intended exceptions for mana, Featherward, Mana Ward, OMG hooks and combat statistics to this context. Outside it, preserve the pre-overhaul behavior. In particular, [Winter's Curse](../../lotus_ascent/src/vscripts/units/abilities/ot_overhaul_batch_e1.ts#L1711) can force same-team attacks and bank damage. A team comparison or `SPECIALLY_DENIABLE` alone cannot distinguish this case. Keep the context inactive in the current mountain preview.

### 7. Make encounter earnings conditional on victory

Implement a narrow server-side settlement API that the eventual C/C+ host can open, credit, resolve or cancel. The [current preview host](../../lotus_ascent/src/vscripts/commander.ts#L221) has no spendable economy. Leave that behavior intact. Document the future integration call sites and any pending wiring.

- Inspect the common gold sink and callers for [Devour](../../lotus_ascent/src/vscripts/units/abilities/ot_overhaul_batch_f2.ts#L4433), [Midas](../../lotus_ascent/src/vscripts/items/ot_timewarped_items_g.ts#L1264), ability gold, item gold and bounties. Preserve their combat effects and existing limits. Keep lane bounty and XP at zero. Do not create per-kill campaign rewards.
- During an active C/C+ encounter, hold eligible bonus income in a run-scoped balance. It cannot be spent during the fight. Apply one shared cap across sources. A proposed start is 100 bonus gold for either difficulty, configurable per difficulty under Lotus data, with zero disabling this income. The ordinary victory package is separate from the cap.
- Commit once on victory, discard on loss, death, reset or abandonment, and reject late credits from a closed run. Never intercept purchases, refunds, courier money or unrelated combat. Label pending income accurately. Exclude forfeitable C/C+ payouts from guaranteed income for the E18 advance.

## Preserve gameplay and graphics during optimization

**Remove all unnecessary polling. Preserve every player-visible behavior outside decisions 1–7.** When two implementations are equivalent, choose the lower-cost one. These constraints take precedence over every proposed replacement below.

1. Before editing each callback, record its active conditions, timing, inputs, outputs and stop conditions from the current working tree. Include current uncommitted work in the baseline. Separate the intentional effects of decisions 1–7 from any side effects of the optimization.
2. Preserve hit timing, collision coverage, attack and cast order, targeting, movement, damage and healing amounts, HP floors, proc counts, cooldowns, expiry and pause behavior. Preserve in-flight effects across legitimate owner deaths and cancel stale work on reset.
3. Keep models, materials, texture resolution, lighting, shadows, water, terrain detail and user video settings unchanged. Preserve particle counts, animation frames, duration, motion smoothness, trail continuity, impact synchronization, sound timing, camera behavior and HUD responsiveness. Do not change graphics presets, force reduced effects, suppress cues or lower update rates to save work.
4. Separate observation from simulation inside mixed callbacks. For example, an orbit can still collide with a stationary unit while its owner stands still. Removing the owner-position query must preserve orbit advancement, hit detection and trail rendering between movement events. Keep the original simulation cadence unless an equivalent engine mechanism handles it.
5. If a replacement might miss an event, change an outcome or degrade graphics, keep the affected implementation intact. List the missing signal, expected cost and safest alternative. Ask for my decision before accepting a compromise. Continue the other changes. Never introduce a new polling fallback.

## Polling-removal pass

Review the authored Stamina Lab and Lotus Ascent server, client modifier and Panorama paths. Include library wrappers around thinks, repeats, timers and UI schedules. Follow callers into callbacks. A callback that keeps asking whether something changed is polling even if it reads a cache. Lowering its frequency, moving it to the client or hiding it behind repeated zero-delay work does not solve it.

The current Fortress has no fixed-rate live-stat reader. Its recurring fallback can wake at full capacity and its wave handler scans retained death records. These are the first two checks to retire. Next address the active Lotus paths identified below. Trace all remaining callbacks before claiming that either addon has zero polling.

For each recurring job, identify what invalidates the snapshot and what stops the job. Replace observation loops with events or explicitly invalidated snapshots wherever the preservation rules allow. Separate necessary work such as scheduled spawns, effect expiry, damage pulses and continuous motion. Remove redundant scans within these callbacks while preserving the work they perform.

### Snapshot ownership

| State | Capture and update | Discard |
|---|---|---|
| Formation, tier rules, thresholds, hero baseline | Validated PREP data, freeze at start | Reset, new run or stage exit |
| Actor, role, owner, phase, wave counts | Spawn, verified combat events, death and retirement | Last dependent attack/effect or teardown |
| Streak, pending damage, Heart HP, pending gold | Scoring, impact and settlement events | Result or abort after publishing final state |
| Invested and temporary stats | Existing build revisions, equipment, modifier deltas and expiry | Remove only the ending source, restore the remaining contributions |
| Dynamic health and location | Real damage, healing, movement and other authoritative changes | Death, displacement or owner replacement as applicable |

Use the existing invested ledger, [temporary ledger](../../lotus_ascent/src/vscripts/core/temp_attr_ledger.ts) and recorded Spell Amp and Item Potency. Never re-add temporary STR, AGI or INT to investment. A live read during a real change is acceptable where the event lacks the final value. A periodic resample is not. Current HP, modifier stacks and position cannot safely be frozen for a whole fight.

### Stamina Lab replacements

- **Wave capacity and corpse cleanup.** Replace the fallback retry at capacity as described in decision 4. Remove `sweepExpiredDeadCreepSoA` and the timestamp scan from [fields.ts](../src/vscripts/lab/fields.ts#L438). Record released shots from each registered ranged attacker against every valid target once. Retire on confirmed record completion, cancellation or failure. Free dead actors immediately when no dependencies remain. If the engine can omit a terminal callback, arm one bounded cleanup deadline for that specific outstanding record. Protect against entity-index reuse. No per-creep timers scanning for death.
- **Hearts and HUD.** Remove the enemy Heart `GetHealth()` read on impact by using the stored display total. That read is already event-driven. Keep the existing [NetTable subscription](../src/panorama/lab/state.ts#L193), one initial hydration, dirty-bit coalescing and one-shot deadlines. No repeated reads of entities, tables or combat stats. Replace fixed boot/selection retries with readiness and selection events where available. Never override a later player selection.
- **Lair timer.** [showClock](../src/panorama/lab/stages.ts#L24) currently rechecks time and pause status roughly once per second, including during pause. Prefer a native game-time display or a pause-aware game-time deadline for each visible digit change. Feed it the authoritative start, duration and result once. Stop on pause, exit, reset or zero. Resume from a confirmed clock/phase event. Do not introduce server-per-second network traffic. Preserve actual damage pulses in Arena calibration as finite scheduled effects.

### Lotus replacements

These are separate existing or in-progress systems. Their presence in source does not establish that they run on the PREP-only mountain route. Review all callers, including inherited behavior, before changing them.

| Current observation | Replacement |
|---|---|
| [Sabatons](../../lotus_ascent/src/vscripts/items/ot_timewarped_items_e.ts#L1008) reads current HP and state every 0.25 s during applicable combat | Keep the frozen pool and rates. Update eligibility on combat, equip, mute, toggle, death, respawn and protection changes. Track actual HP changes and use the exact next payable debit or floor transition. Preserve fractional [health credit](../../lotus_ascent/src/vscripts/shared/health_credit.ts#L61), passive floor and the 1 HP minimum. No repeating `GetHealth()`. |
| [Giant's Ring and movement items](../../lotus_ascent/src/vscripts/items/ot_relic_vault.ts#L643) sample position | Reuse the [movement event pattern](../../lotus_ascent/src/vscripts/units/abilities/ot_overhaul_bex.ts#L2189) with an owner check before work. Use supplied `new_pos`, accumulate displacement and handle teleports, stops and discontinuities. Preserve stride remainders and proc limits. Share an active-owner dispatcher so unrelated units do no work. |
| [Effect transfer](../../lotus_ascent/src/vscripts/omg/mutator_damage_memory.ts#L119) rereads modifiers every 0.10 s | Capture caster, instance, stack count and absolute expiry on application, refresh and stack changes. Invalidate on purge, replacement or expiry. Preserve the final valid snapshot through death ordering and consume once. Use one deferred installation callback when the filter precedes creation. |
| [Transformation cosmetics](../../lotus_ascent/src/vscripts/units/abilities/unit_mod_states.ts#L554) check modifier presence or animation state | Use source-owned apply, refresh, completion, purge, death and outfit-rebind notifications plus explicit expiry deadlines. Verify native lifecycle coverage. Preserve visual restoration after early removal. |
| [Combat event hub](../../lotus_ascent/src/vscripts/units/combat_event_hub.ts#L525) wakes at 4 or 10 Hz while work exists | Schedule the next actual FX expiry, damage pulse or link transition. Native aura or trigger membership should drive entry/exit. For [Heartstopper](../../lotus_ascent/src/vscripts/units/combat_event_hub.ts#L2338), cache eligible targets and their max HP at enrollment, update on authoritative max-HP changes, retain the actual damage cadence and drop the periodic radius scan and max-HP queries. |
| [OMG delayed casts](../../lotus_ascent/src/vscripts/omg/omg_arbiter.ts#L2383) scan slots every 0.035 s and [orbit/trail management](../../lotus_ascent/src/vscripts/units/abilities/ot_overhaul_common.ts#L861) steps at 0.05 s | Arm delayed work at its earliest real deadline, maintain only active handles, and prefer native projectiles, attachments, movement and collision events for motion. Separate necessary motion simulation from monitoring. Do not silently change hit frequency, target acquisition, projectile lifetime or visual duration. |
| [Hero precache watchdog](../../lotus_ascent/src/vscripts/core/hero_precache_queue.ts#L605) retries every second while busy | Pump the queue from completion, failure and cancellation. Arm one timeout at the earliest outstanding request expiry. Reschedule only when that deadline changes. Ignore late completions by request identity and generation. |

Trace any further repeating callbacks found in both addons using the same rules. Prefer the existing [deadline scheduler](../../lotus_ascent/src/vscripts/units/abilities/ot_overhaul_common.ts#L620) where compatible with the clock and ownership model. Unsubscribe and cancel work on teardown, including script reload. Do not add general per-frame listeners, permanent global scans or a timer per idle entity.

For Sabatons, retain the original debit cadence when a payment is owed. Inspect the existing [health and state callbacks](../../lotus_ascent/src/vscripts/items/ot_relic_outlands.ts#L435) and all direct HP writers. Never pay accumulated drain for time spent at the floor, dead, muted or protected. Do not replace four reads per second with one callback per point of HP. For movement, reject unrelated owners before touching positions and avoid allocating tables per event. Compare the dispatch cost with the original code. A global listener that does more work per frame than the removed timer defeats the performance goal.

Trace natural regeneration, direct HP writes, max-HP changes, dispels, forced movement and game pause. A cached HP value can overwrite real damage if a source never emitted an event. For movement, check whether summing every event would trigger more strides around corners than the original samples. Apply the preservation rules above to each such case.

## Required final report from Gemini

Include the complete lists in the final reply. Start with counts by addon for removed polls, remaining polls and retained periodic effects or simulation. Reconcile them with the pre-edit inventory and the final diff. If a list is empty, write “None” and state the scope reviewed.

### A. Removed polling and consequences

Use one row per distinct check actually eliminated, including checks removed from callbacks that still run. Give each check a stable name and cite its original file and function so a deleted line remains traceable. Include its replacement location. Do not count a planned change, slower timer, relocated check or one-off event read as a removed poll.

| Addon, source and old check | Old rate and active conditions | Replacement and invalidation | Gameplay consequence | Graphics, animation and VFX consequence | Performance tradeoff | Evidence and manual check |
|---|---|---|---|---|---|---|
| File, function and value read | Hz, interval or event that triggered the scan | New file, event or deadline, refresh and teardown | Expected difference or why behavior is preserved | Expected difference or why appearance and timing are preserved | Work removed and work added | Source evidence, uncertainty and one specific check with expected outcome |

Explain each consequence in player terms. If no change is expected, give the reason. Identify residual risks such as missed impacts, stale HUD values, shortened trails or a changed drain floor. Distinguish source-level expectations from live results. Never claim verified visual parity, FPS gains or measured CPU savings from a successful build.

### B. Remaining polls and decisions needed

List each retained or partially converted check, its source, frequency, active window, missing event or other blocker, consequences of removal, safest alternative and any decision I need to make. For a partial conversion, identify exactly which read remains. Count it once as remaining.

### C. Necessary periodic work

List each retained simulation, rendering or gameplay update with its cadence, start and stop triggers, and what the player would lose if it were removed. Identify any remaining polling inside it in section B. Report intentional gameplay changes from decisions 1–7 separately so they cannot conceal optimization regressions.

## Completion

1. Update generators, contracts, PREP controls, both localizations and stage/route documentation together. Remove obsolete healing and push text. Validate ranges, wave capacity, paths and cross-field combinations in the real generators with explicit errors. Keep server-provided values in the HUD. Update `docs/temporary-stats.md` wherever the actual polling behavior differs.
2. Trace start, update, expiry, reset, replay, owner reuse and stale callbacks in the resulting source. Complete all three report sections above. Include build results and any unresolved risk.
3. Use the root project's build rules. Serialize builds and compiler runs with any active client. Leave an open client untouched. For changed Lab map inputs run `./arcade build stamina_lab --vis`. Use `./arcade build stamina_lab --skip-maps` for script-only changes. Run `./arcade build lotus_ascent --skip-maps` and `./arcade build outworld_tavern --skip-maps` for this combined handoff. No scripted tests, simulated engine runs, post-build asset inspection, live play or captures.
4. Leave the user a short manual checklist covering pre-contact and contested denies, a wave B spawn during A cleanup, a delayed four-kill spell across a miss, early Flagbearers, an idle Commander, a lethal bolt followed by replay, and stage switching. For Lotus include the Sabatons floor and healing restart, movement across a corner or teleport, a purged effect just before death and a failed encounter with pending income. Identify which Lotus behaviors remain unplayable until integration. No production campaign merge.
5. Include manual visual checks for smooth projectiles and continuous trails, stationary orbit collisions, impact VFX and sound synchronized with damage, complete transformation and restoration animations, unchanged environmental detail, and correct HUD and particle timing across pause, replay and stage exit. Give the expected behavior and observable signs of a regression.
