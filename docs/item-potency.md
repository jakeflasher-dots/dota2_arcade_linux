# Tuning item potency and shop values

Edit item base values directly in [shop.json](../data/items/shop.json), [historical.json](../data/items/historical.json), and [boss_relics.json](../data/items/boss_relics.json). The [data authoring guide](data-authoring.md) covers the other catalogs.

## Changing a purchasable item

1. Follow **Item** to [shop and Forge purchases](../data/items/shop.json) or [historical purchases](../data/items/historical.json). Keep IDs and order stable for seeded equipment rolls.
2. Use `stats` for unconditional equipment stats, `effects[].values` for a specific mechanic and `shared` for a field used by multiple effects. Equal numbers with different meanings deserve separate keys. A scaled field has a `base` and a category (`cat`).
3. Use `engine` for cast parameters such as `AbilityCooldown`, `AbilityManaCost` and `AbilityCastRange`. When the reference shows an arrow, edit the field on its right. Linken's `"AbilityCharges": {"from": "max_charges"}` uses the same base as its effect. The `lua` object identifies a scripted item's implementation and targeting behavior.
4. Follow **Price** to [item profiles](../data/items/item_balance_profiles.jsonl). Each purchase needs exactly one row. Set `purchaseGold` directly in whole vanilla gold (minimum 1; 120–3600 gold across the 157 items), `combatValue` for the director's estimate and `enemyAvailabilityTier` for enemy eligibility. The loader includes role and tab automatically. Use `buildTags` only for extra tags.
5. Use `%key%` for a number in Chinese copy and `%key%%%` for a percentage. A key can appear in both the short description and the detailed tooltip.
6. From the repository root, run `./arcade build outworld_tavern --skip-maps` to refresh the reference, gameplay data, Chinese copy and HUD.

For example, the Cheese Shield Blessing stores the following fields in one effect.

```json
{
  "shield_base": {"base": 500, "cat": "barrier_shield"},
  "idle_delay": {"base": 4, "cat": "inverse", "cap": 2}
}
```

The first base contributes 100 shield points after conversion. Classify `shield_base` as combat and `idle_delay` as scalar in [the item units table](../data/items/value_units.toml). The second sets a four-second wait before regeneration. Potency can reduce the wait to a two-second floor.

[Investor's Blessing](../data/items/shop.json) uses `quoteIncome` in [commander_inventory.ts](../src/vscripts/core/commander_inventory.ts) for the next round. Its `round_gold_base` uses `effect_count` (`9`–`12` whole gold) so HUD tooltips match runtime 1:1. At base potency it pays `floor(9 + balance × 8%)`, so a balance of 25 earns 11 gold. Apply the [12-gold cap](../data/balance/economy_and_shop.toml) to the combined dividend after potency scaling. Ordinary gold carries over unchanged.

## How a number scales

In [combat and scaling](../data/balance/combat_and_scaling.toml), `[shared.customItemPotencyConfig]` defines categories, automatic `castKeys` and the inverse floor. VScript and Panorama use a [shared evaluator](../src/vscripts/shared/item_potency_specials_shared.ts). The [attribute ledger](static-stats.md) determines the invested bonus eligible for conversion.

For the Commander, let `p = direct potency + w × attribute potency` using fractions. For example, +20% means 0.20. Equipment supplies direct potency. The [Forge engine](../src/vscripts/core/body_forge_engine.ts) sets its direct fraction to zero. Forged attributes contribute through the attribute curve. The category gives the quantity type, weight and limits. A key can override its weight and limits. A category weight of −1 resolves to the item's `damageAttrShare`, defaulting to 1. A weight of zero keeps direct scaling while preventing attributes granted by an effect from increasing that same effect again.

| Reference label | Calculation | Use |
| --- | --- | --- |
| Direct | `base × (1 + p)` | Strength of an effect, reach, charges, proc chance or beneficial duration |
| Offset | `offset + (base − offset) × (1 + p)` when the base exceeds the offset | Growth above a critical multiplier's baseline |
| Inverse | `base / (1 + p)`, with a lower limit on magnitude | Cooldowns, costs, trigger thresholds and delays |
| Separate | Preview the scaled result. Server code applies potency in the damage filter or the item's handler. | Raw damage, on-hit supplements and native effects |

A positive `cap` sets the maximum magnitude for direct and offset scaling and the minimum magnitude for inverse scaling. Other inverse fields use `inverseFloorRatio`. Inverse integer counts have a minimum of one. Caps never weaken a starting value. Percentages retain their sign.

After applying potency and caps, [the shared evaluator](../src/vscripts/shared/item_potency_specials_shared.ts) applies 3-tier half-up rounding via `roundItemPotencyValue` (`ItemPotencyRoundCode`: `0 = int`, `1 = tenths` (`0.1`), `2 = hundredths` (`0.01`)). In `shared.customItemPotencyConfig.categories`, `duration` and `inverse` default to `"tenths"`, while all other categories (including `proc_chance`, `crit_bonus`, `onhit_value`, `client_dmg`, `effect`, `effect_pct`, `radius`, `heal_amount`, `barrier_shield`, `effect_count` and `inverse_count`) default to `"int"`; individual fine-grained fields (such as sub-second tick intervals or fractional regen/BAT deltas) can override `round = "hundredths"`. Discrete `count` and `gold` fields always require `round = "int"`.

With [Dagon](../src/vscripts/items/ot_timewarped_items_b.ts) granting 15% direct potency and invested attributes adding 5%, Mjollnir's 45-point shield strike deals **54** before defenses and other damage modifiers. The 15-point burst becomes **18**. Spell Amp adds nothing to either hit. The shield’s 20% base proc chance has weight 0.3 and `round = "int"`, so `20% × (1 + 0.15 + 0.3 × 0.05) = 23.3%` rounds to **23%**. A build with 20% attribute potency alone has the same displayed total and hit damage, and `21.2%` rounds to **21%**.

[Mask of Madness](../data/items/shop.json) uses `onhit_value` (`round = "int"`) for both attack speed stolen per hit (`5`) and the maximum (`250`). Both use full direct and attribute potency. At +15% Item Potency, each hit steals **6** attack speed (`5.75` rounded) up to **288** (`287.5` rounded). A lower cap immediately limits both the wielder's bonus and the target's penalty. Increasing the cap leaves more room for future hits.

[OtSpellOverrideBase](../src/vscripts/modifiers/ot_omg_modifiers.ts) powers `OVERRIDE_ABILITY_SPECIAL` / `OVERRIDE_ABILITY_SPECIAL_VALUE` for item potency on both server and client VMs with two hot-path optimizations:
- **O(1) zero-potency fast-path:** when `pNonAttr <= 0 && pAttr <= 0`, `queryItemOverride` returns `0` immediately without looking up ability names or potency specs.
- **1-slot per-modifier cache:** caches the last `(ability, key, pNonAttr, pAttr)` query and `(level -> value)` result so back-to-back `OVERRIDE_ABILITY_SPECIAL` and `OVERRIDE_ABILITY_SPECIAL_VALUE` probes reuse the resolved spec and evaluated number.

### Dagon and the zero-resistance opening

Dagon's uncharged source damage changed from 950 to 750. At the current scale (`÷5`) this is 150 base damage, or **173** (`172.5` rounded to `int`) with its own 15% potency before defenses. The previous base would have produced 219, enough to exceed the illustrative 184 HP opening without paying for a charge. Its 180% term on stored mana, its 14 gold price (`720 ÷ 50`, round-half-up) and its healing rule stay intact. Other magical sources retain their individual coefficients.

## Applying damage once

[Scripted item damage](../src/vscripts/items/ot_timewarped_common.ts) suppresses engine Spell Amp. The [damage filter](../src/vscripts/core/combat_damage_hub.ts) removes engine amplification from eligible native item packets before applying potency. Pre-scaled attack supplements and Battle Fury's physical cleave bypass a second multiplier. Spell amplification, defense, vulnerability and Skull Basher's stunned-target bonus each have separate handling.

Use `damageAttrShare` for a whole item. For a scripted effect with separate component weights, pass `itemDamageShare(itemName, key)` at the damage call. Starforge uses different weights for its flat impact and maximum-health impact. A native damage packet identifies only its item.

## Effect declarations

Each purchase lists one or two independently triggered mechanics in `effects`. A trigger and its payload count together. Starforge's meteor stuns and burns. Its passive burn on allied stuns is a second mechanic. The [item loader](../scripts/tavern/item_catalog.py) checks declarations and value classifications. Both purchase catalogs use the [local editor schema](../data/items/item.schema.json).

- Keep `disabled` native fields at zero. For example, Mjollnir disables native chain lightning and implements a reactive shield and periodic burst.
- Give each numeric effect field a scaling policy or a `fixed` reason, such as a visual scale, physical inventory limit or immunity ceiling. Positive cooldowns, mana costs, cast ranges, charge recovery and durations receive the configured engine policies.
- A native item can have one [companion effect](item-design.md). Put its `ot_` fields and Chinese `companionText` on the same effect. Add `"spellTrigger": true` for a spell trigger that excludes items and toggles. The [tooltip compiler](../scripts/tavern/item_catalog.py) uses that flag independently of the wording. Scripted purchases use their own implementation.
- Load new item modules in both [server](../src/vscripts/addon_game_mode.ts) and [client](../src/vscripts/addon_game_mode_client.ts) lists. The build checks that each scripted shop item registers its ID in the declared script and each native companion registers its generated modifier name. This catches missing bindings before a tooltip can ship on its own. Gameplay still depends on the event handler.
- Phoenix Ash starts with one charge per round. Its `round_charges` policy permits a second at high potency. Helm of the Undying gets one fixed charge. The [damage filter](../src/vscripts/core/combat_damage_hub.ts) spends one save at a time, checking Ash, Aegis and then Helm. Ash and Helm have zero cooldown. Same-name copies share charges, and item refreshes leave spent charges empty.

## Event-driven equipment

- [CommanderInventory](../src/vscripts/core/commander_inventory.ts) restores earned charges on each physical item between fights. Caster Rapier uses the highest count across equipped copies. A temporary mute suspends charge gains and bonuses while leaving the counts in place.
- For native neutrals with a replaced intrinsic, [the modifier filter](../src/vscripts/GameMode.ts) suppresses the engine modifier. Keep replacement stats in the companion or the dedicated save handler. Mirror Shield mirrors each equipped copy’s attributes and shares a single block counter.
- Use an explicit zero engine cooldown when removing a native cooldown. Omitting the field can restore its stock value. The [shared companion](../src/vscripts/items/ot_relic_core.ts) has no default cooldown. Use the item’s triggering event, charge count or active window to determine eligibility.
- For a raw attack coefficient sent through the damage filter, use `client_pct`. For a pre-scaled coefficient used by a stored strike, use `effect_pct`. A fixed share of an already scaled result, such as Aquila’s overflow or Paladin Sword’s barrier, avoids a second multiplier.
- [Commander Aegis](../src/vscripts/core/commander_aegis.ts) reads committed potency once per revival. Its base duration uses direct potency plus 25% of attribute potency, capped at 2.5 seconds. Direct potency also scales the extra duration per charge and its cap by up to 1.5 times. Equipment cannot refresh or duplicate these respawns.
- [Refresher](../src/vscripts/items/ot_timewarped_items_b.ts) resets abilities. It also resets equipment when it reclaims at least 20 seconds from visible, learned active spells. The [shared handler](../src/vscripts/items/ot_timewarped_common.ts) excludes toggles and passive timers from this sum. Ex Machina needs no spell commitment. Neither can reset the other.
- [Manta Style](../src/vscripts/items/ot_timewarped_items_f.ts) (`item_ot_tw_manta`) computes its dynamic `GetManaCost` as `Math.floor(maxMp * mana_cost_max_pct * 0.01 + 0.5)`, maintaining exact integer mana parity with native HUD cost labels and quantized integer `AbilityManaCost` values.

## Boss relics

Signature items use the separate [relic catalog](../data/items/boss_relics.json). Edit a relic's `values` there; classify each field exactly once in `potency` or `fixed`. Keep the three dodge ceilings fixed.

Each `bossOverrides` field sets an absolute base for the boss and its twin. Omitted fields use the player's base. The [value resolver](../src/vscripts/items/ot_boss_relics.ts) preserves exact rounding parity on enemy boss overrides by passing `(override × scaled) / base` through `roundItemPotencyValue(..., spec)` whenever a potency spec exists. A Mirage uses player bases. Relic damage coefficients already include potency and use the pre-scaled damage path.

The director counts `combatValue` only while the relic is equipped. Use a nonnegative integer on the same scale as ordinary gear. Each row may override the shared value. Zero disables its contribution. Each of the three active pillars counts once. Stored relics have no effect on difficulty. These items have zero sale value and no shop profile. See [the roster and reward rules](boss-relics.md).
