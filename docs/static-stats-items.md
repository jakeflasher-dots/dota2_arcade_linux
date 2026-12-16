# Equipment and invested attributes

The [attribute ledger](../src/vscripts/core/attribute_bonus_ledger.ts) reads equipped item instances and their generated base values. A purchase can grant a flat attribute and use that attribute in a combat effect. Only the flat investment enters the [conversion curves](static-stats.md).

## Which slots count

- The [slot list](../src/vscripts/shared/equipment_slots.ts) includes all nine ordinary slots (0–8) and both special slots (15 and 16). The [carrier modifier](../src/vscripts/modifiers/ot_omg_modifiers.ts) enables backpack slots 6–8 by default. [Strong Manta copies](../src/vscripts/items/ot_timewarped_items_f.ts) receive the same permission through their own modifier.
- Stash items contribute nothing. A mute can interrupt an effect while the carrier retains its investment.
- [CommanderInventory](../src/vscripts/core/commander_inventory.ts) tracks purchased blessings separately. Seed of Growth grants 0.3 to each attribute per level at base. Retain the full product of level and rate. Its per-level field has zero attribute weight to prevent a feedback loop.
- [Boss relics](boss-relics.md) activate in up to three passive slots via [BossRelicController](../src/vscripts/core/boss_relic_controller.ts). Their effects stay separate from physical gear and invested attributes.

## How to read the fields

The ledger accepts `bonus_all_stats` or `all_stats`, then resolves the Strength, Agility and Intelligence fields by their engine aliases. Aliases for the same stat count once. The item-specific exceptions below come from [shop](../data/items/shop.json) and [historical](../data/items/historical.json) definitions.

| Equipment | Contribution to invested attributes (exact-int base stats) | Separate combat effect |
| --- | --- | --- |
| Vambrace | +1 to each attribute, read from `bonus_secondary_stat` | On a cast, the lowest attribute influences a barrier. |
| Apex | +8 to the primary attribute, or +5 to all three on a universal hero | The highest attribute and missing health determine extra physical damage. |
| Arcane Blink | +5 Intelligence, counted once across copies | Blinking restores health and mana. Non-toggle hero spells in the window refund mana and reduce their remaining cooldown. |
| Reality Hourglass | +3 to each attribute, counted once across copies | Defers incoming damage. Casting reduces the amount due at settlement. |
| Triumvirate Seal | +3 to each attribute, counted once across copies | A stance change deals damage or grants healing and a barrier. Switches strengthen those actions for the round. |
| Swift Blink | +5 Agility | The first hit within six seconds of blinking adds 9 plus 100% of Agility as physical damage. |
| Overwhelming Blink | +5 Strength | Blinking heals for 100% of Strength and applies a damaging shockwave. |

For a new attribute-bearing item, compare its keys with the ledger before relying on the tooltip. A field such as `bonus_str_pct` on Overwhelming Blink describes a healing coefficient. It grants no additional Strength.

[Commander Aegis](../src/vscripts/core/commander_aegis.ts) tracks available respawns separately from equipment. Its charge count never contributes to attributes, Spell Amp or Item Potency.

## Combat counters

An effect can change during combat without changing the invested sum. Examples below show what the counters actually pay out.

| Equipment | What the counter changes |
| --- | --- |
| Butterfly | Blade Form stacks add physical damage to subsequent attacks. The hit resolves before the next stack roll. |
| Caster Rapier | The wearer has 50% Spell Amp. Each qualifying hero or boss kill adds 5% of attack damage as a magical hit, up to 90% at base. Charges travel with the dropped item. |
| Eternal Shroud | Crossing the magic damage threshold adds a healing stack and credits the corresponding heal. |
| Vladmir’s Offering, Yasha and Kaya, Kaya and Sange | On a spell cast, their charges respectively restore missing health, restore missing mana or refund part of the spell's effective cost. |
| Assault Cuirass | The wearer gains armor and attack speed, nearby enemies lose armor and charges add physical damage on hits. |

[Item potency](item-potency.md) scales eligible fields and uses a separate damage path for pre-scaled strikes. [Companion effects](item-design.md) cache values until rebinding. Review the script alongside the catalog when a key's name is ambiguous. For example, Poor Man's Shield passes `ot_armor` to a [barrier](../src/vscripts/items/ot_relic_openers.ts).


The [item units table](../data/items/value_units.toml) records each special’s role. Assault Cuirass uses `kill_armor_per_stack` and `kill_armor_max` for its physical hit. The converted base is 0.1 damage per qualifying kill up to 18 damage. Desolator’s actual armor reduction stays in armor points. Strong Manta copies follow their owner's committed potency. Mirage owns a separate snapshot and receives no attribute Spell Amp. [Spirit Bear](static-stats-heroes.md#lone-druid) inherits a share of permanent stats. Equipment, item effects and relics stay with the owner.
