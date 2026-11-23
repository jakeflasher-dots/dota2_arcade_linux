# Outworld Tavern V5 — Codex Adversarial Audit: VScript, LuaJIT & KV Engine (`task-1843`)

- **Status**: `COMPLETED (exit 0)`
- **Completed At**: `2026-11-22T06:51:22-05:00`
- **Codex Session ID**: `01a202ff-215b-7d33-a2d9-ecbc8a9c820d`
- **Model & Effort**: `gpt-6.2-astra` (`model_reasoning_effort="max"`, `sandbox: read-only`)
- **Rollout JSONL**: `/home/jakeshea/.codex/sessions/2026/11/22/rollout-2026-11-22T06-23-26-01a202ff-215b-7d33-a2d9-ecbc8a9c820d.jsonl`
- **Full Raw Transcript**: `/home/jakeshea/dota2-arcade-linux/research/reports/09_v5_codex_vscript_engine_audit.raw.log`

---

## Findings

- **OMG upgrade classifier is always false.** `string.find(...) !== undefined` transpiles to `({string.find(...)}) ~= nil`, and a table literal is always non-nil. Thus `classifySpecialKey()` always returns `0`; all `@both` power/duration upgrades are skipped. `src/vscripts/modifiers/ot_omg_modifiers.ts:58-125`; generated Lua `game/scripts/vscripts/modifiers/ot_omg_modifiers.lua:52-60`. **Fix:** use `indexOf(...) >= 0` or capture the first return value.

- **Boss poison detection is always true.** The same Lua tuple/table bug makes every inflictor match Venomancer/poison, applying the `-95%` incoming-damage branch to every spell. `src/vscripts/modifiers/ot_modifiers.ts:2119-2127`; `game/scripts/vscripts/modifiers/ot_modifiers.lua:2125-2131`. **Fix:** replace `string.find` comparisons with numeric `indexOf` checks.

- **Restart leaks the currently equipped swapped ability and its state.** `ResetForNewRun()` resets slot metadata and rebinding without purging the currently equipped post-swap handles/modifiers; only deferred handles are considered. Repeated runs leave hidden abilities, companion refs, and permanent stacks on the same hero. `src/vscripts/core/omg_engine.ts:1361-1391,398-451`; reset call path `src/vscripts/GameMode.ts:4459-4471`. **Fix:** purge/release every tracked slot ability before resetting metadata, then GC.

- **Stale slot levels can refund phantom ability points.** `refreshLiveSlotLevels()` leaves `currentLevel` unchanged when `FindAbilityByName()` fails; the next swap uses that stale value as `oldLv` and refunds it. `src/vscripts/core/omg_engine.ts:618-630,869-939`. **Fix:** set `currentLevel = 0` when the live handle is missing.

- **`dependentOnCategory` is ignored.** `lina_combustion` declares dependence on `ULTIMATE`, but innates are always leveled from hero level. It reaches level 2/3/4 before the ultimate does. `src/vscripts/data/omg_catalog.ts:919-935`; `src/vscripts/core/omg_engine.ts:597-615,907-921`. **Fix:** derive dependent innate level from `ULT_0`’s live level.

- **Zero-level parents activate level-one companions.** `acquireCompanions()` forces `Math.max(1, level)`, so an unlearned ultimate/basic (`targetLv === 0`) still creates and activates its companion. `src/vscripts/core/omg_engine.ts:642-657,922-954`. **Fix:** set companion level 0/hidden when the parent is unlearned.

- **Summon purge is not ownership-complete.** It only scans `UnitTargetType.BASIC` within 2400 units, so owned summons outside that radius or with another target type survive swaps. `src/vscripts/core/omg_engine.ts:715-733`. **Fix:** maintain an owner-indexed summon registry or scan all owned entities.

- **Deferred ability GC violates its own safety condition and can exceed the ability cap.** It removes when `NumModifiersUsingAbility() === 0 OR t >= expireAt`; the timeout forcibly removes handles while DOTs/modifiers may still reference them. Old handles are queued after `SetLevel(0)`, and `AddAbility()` has no 32-handle guard. `src/vscripts/core/omg_engine.ts:737-760,882-895,942-951`. **Fix:** never force-remove while referenced; deduplicate pending handles and reject/pre-clean before reaching the native cap.

- **Async precaching is not awaited.** `ExecuteSwapOffer()` enqueues `PrecacheUnitByNameAsync()` and immediately calls `AddAbility()`, while queue overflow silently drops requests. `src/vscripts/core/omg_engine.ts:878-885`; `src/vscripts/core/hero_precache_queue.ts:59-68,123-140`. **Fix:** defer `AddAbility()` until the callback/ready state, and handle queue-full explicitly.

- **Client modifier callback lacks a null/item guard.** `GetModifierOverrideAbilitySpecialValue()` dereferences `event.ability` before validating it, unlike the sibling callback; a generic/stale client tooltip event can throw in the Client Modifier VM. `src/vscripts/modifiers/ot_omg_modifiers.ts:204-215`. **Fix:** guard `ability`, `IsNull()`, `IsItem()`, key, and level first.

- **Loan-mute falsely marks assigned backpack items as muted.** `EnterFrontlineLoanMute()` sets `loanMutedFlagByArmory[6..8]` but only moves slots `0..5` to stash `9..14`; the item remains on the Commander and the net table reports `loan_muted=1`. `src/vscripts/core/armory_engine.ts:322-337,1303-1317`. **Fix:** reject assigning backpack slots or include them in a real bijection.

- **Human item moves can break the loan-mute bijection.** During `HYBRID_FRONTLINE`/`MILESTONE_COMBAT`, `MOVE_ITEM` is allowed and reconciled, so a player can move loaned stash items out of `9..14`; `ExitFrontlineLoanMute()` then swaps by stale slot assumptions. `src/vscripts/core/inventory_lock.ts:213-247`; `src/vscripts/core/armory_engine.ts:342-367`. **Fix:** block `MOVE_ITEM` while loan-mute is active or expose the mute state to the order filter.

- **Commander isolation is bypassed for unit-less `MOVE_ITEM` events.** `isolateCommanderInOrderUnits()` returns `true` whenever `event.units` is absent and the order is `MOVE_ITEM`. `src/vscripts/core/inventory_lock.ts:114-120`. **Fix:** require an explicit Commander entity index.

- **Board↔bench swaps preserve items on the wrong hero.** The conditions test `benchUnit.isHeroUnit`/`!benchUnit.isHeroUnit` instead of the outgoing `boardUnit`; swapping two heroes leaves the former board hero’s armory assignment bound to the new occupant. `src/vscripts/GameMode.ts:2415-2465`. **Fix:** unassign the outgoing board occupant before replacement.

- **Carapace re-entrancy guard is not exception/depth safe.** `inReflectDispatch` is a single boolean around `ApplyDamage()`; nested damage is misclassified as reflection, and any native/Lua error before line 718 leaves all future reflects disabled. `src/vscripts/core/combat_damage_hub.ts:151-156,479,710-718`. **Fix:** use a depth/flag-specific guard and protected reset; classify reflection from damage flags.

- **1-HP banishes inflate damage statistics.** The filter sets `ev.damage = 0` but keeps `appliedDmg = curHp - 1`, then records it as dealt/taken damage. `src/vscripts/core/combat_damage_hub.ts:513-520,727-750`. **Fix:** use zero actual damage for meters or track attempted lethal damage separately.

- **Auto-AI AoE scoring is cubic per ability and repeated for every unit.** `solvePairwiseMidpointCircleAoE()` nests candidate, pair, and hit loops, with repeated `GetAbsOrigin()`/`HasModifier()` calls; it runs from every hero/creep AI tick. `src/vscripts/ai/auto_ai.ts:199-283,1186-1188`; `src/vscripts/GameMode.ts:3894-3925,4139-4141`. **Fix:** cache positions/targetability and solve once per unit/tick or reduce candidate sets.

- **Auto-AI issues invalid target orders and records item use anyway.** Item AI gates on nearest-enemy distance, not the selected target’s distance, then immediately records cooldown/charge consumption; hero spell AI similarly selects focus/high-HP targets without a final range check. `src/vscripts/ai/auto_ai.ts:624-665,684-689,1122-1150,1239-1246`. **Fix:** validate selected-target range and reconcile actual item state after the order succeeds.

- **Invoker orb casts all use `Queue:false`.** The three orb orders can replace each other before `Invoke`, so the AI often invokes without the intended orb sequence. `src/vscripts/ai/auto_ai.ts:740-754`. **Fix:** queue the three orb casts and issue Invoke last.

- **Direct slot unlocks leave dead `shard_grid` offers.** Gold/score unlocks set `slot.unlocked` but never update `shardStacks`; later shard rolls advertise the corresponding unlock shard, whose purchase always fails/refunds. `src/vscripts/core/omg_engine.ts:1001-1015`; `src/vscripts/GameMode.ts:1153-1170`; `src/vscripts/core/neutral_trial.ts:736-793`. **Fix:** synchronize the corresponding shard stack to max or filter by actual slot state.

- **Iso-Frontier valuation exceeds its stated ≤105 invariant.** Six tier-1 hero units at 2★ in round 1 produce `boardUnitsGold=3960`, `W_ref=2745`, `beta≈1.443`, and `evaluatedV=125`, triggering projection. `src/vscripts/core/valuation_math.ts:529-576,585-589`. **Fix:** retune `W_ref`/baseline or cap the normal on-curve branch.

- **Solo item valuation scale contradicts its own rule.** The comment says Solo/FRONTLINE inventory is 1.0× and STANDBY 0.72×, but code uses 0.92/0.80/0.68. `src/vscripts/core/valuation_math.ts:550-555`. **Fix:** use the intended constants consistently.
tokens used
437,479
