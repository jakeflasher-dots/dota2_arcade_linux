# Commander and equipment import

Lotus owns a separate copy of the gameplay data, code generators and reusable gameplay modules from the local Outworld Tavern testbed, running on **vanilla Dota 2 1× numeric scale** with no scaling divisor framework. Edits to Tavern’s roster or balance no longer change a Lotus build. The existing map compiler still shares the DMX writer, terrain helpers, font parser and marble source with Tavern. The Linux toolkit and Dota assets remain shared.

## What the player sees

The [picker](../src/panorama/commander_select.ts) shows 107 Commanders grouped by their starting attribute. Search accepts a name or CM ID. Hover a portrait to see its starting skills. Click to select it. Edit the base and growth pools independently, then confirm. Point costs, caps and exceptions come from vanilla 1× [RPG settings](../data/balance/rpg_attributes.toml) (base STR/AGI/INT floor `10` step `5`, HP floor `200` step `50`, growth step `2.5/lv`). Medusa has zero Strength and Huskar cannot invest in mana regeneration.

The selected CM travels through the whole run. The same key identifies the player's card, both sides of a Mirror introduction and the Hero Demo outfit. Kez has a single entry, CM022, with the Katana starting kit. The top-left chart alone uses addresses such as 03C.

Click the Commander on the mountain to see the lower-left stats card. Its [21 values](route-icons.md#commander-card) use icon labels. The second numbers for Strength, Agility and Intelligence show growth per level. A single sword marks average true attack damage. Crossed swords mark the base damage range if Dota has no positive average at snapshot time. Spell Amp and Item Potency appear separately. Clicking an encounter pins its reward icons. Hovering over a branch briefly replaces the card.

**Legends** in the chart header lists the [symbols](route-icons.md). **Events** opens the courier directory. **Items** opens the equipment guide. It has twelve reusable cells. Hover for details or select a card to keep it open. The guide never buys, grants or equips an item.

## English tooltips

The [picker](../src/panorama/commander_select.ts) loads texture aliases only for starting skills. The ability behind the tooltip stays the same when a custom skill borrows another spell's artwork.

In the [overhauls](../data/balance/ability_overhauls.json), [innates](../data/ui/innates_english.toml) and [modified native spells](../data/ui/hero_ability_text.toml), mark short phrases with the following tags. Keep the whole value and unit together. The [generator](../scripts/tavern/hero_tooltips.py) adds colors to native descriptions and strips tags for plain summaries and Lua.

| Markup | Color | Meaning |
| --- | --- | --- |
| `[trigger]Every %hits_required% attacks[/]` | Gold | Timing, condition or input |
| `[effect]restore mana[/]` | Jade | Main effect |
| `[limit]once per target[/]` | Coral | Cost, cap or restriction |

Custom unit names, skills and auras come from the [unit catalog](../data/units/) (107 Commanders, 34 Act Bosses with 20 Boss-active `ot_u_*` abilities, and shared constructs `EP002`/`UT1`). All legacy lane-creep (`ED*`) and elite-creep (`EC*`) unit definitions, promotion rules, elite VFX, and 72 orphan creep abilities / 37 modifiers (`34 Lua/TS + 3 KV`) have been purged from live codegen and preserved in [orphan-creep-abilities.html](orphan-creep-abilities.html). Non-divisor summon, neutral, helper-unit, innate and hook definitions live in [ability_extras.toml](../data/balance/ability_extras.toml) (validated by [numeric_rules.py](../scripts/tavern/numeric_rules.py) and [ability_extras.py](../scripts/tavern/ability_extras.py)). The [status descriptions](../data/ui/unit_modifiers_english.jsonl) can reference a specific ability ID for numeric values. Live skill text retains Dota's special-value bindings. Detached status text uses the same vanilla 1× base values.

Birth kits reflect the finalized Lotus innate and spell lineup documented in [temporary-stats.md](temporary-stats.md): Slark (`slark_essence_shift`, UI unhidden), Faceless Void (`faceless_void_distortion_field`), Pangolier (`pangolier_fortune_favors_the_bold`, UI unhidden), Lycan (`lycan_pack_hunter`) and Dark Seer (`dark_seer_aggrandize`, UI unhidden) use their native 7.42 innates; Bounty Hunter is the sole holder of `ot_innate_execution_mark`; Skywrath Mage runs the custom `ot_skywrath_mage_shield_of_the_scion` innate (temp INT + armor, no magic shield); and Omniknight's W (`Ability2`) is mapped from `omniknight_martyr` to `omniknight_repel` (strong dispel + STR/regen/status resist, Lv10 cast range talent linked) with authored English tooltips.

## Equipment

| Source | Slot | Contents |
| --- | --- | --- |
| [Gear](../data/items/shop.json) | 0–8 | 75 physical items including Travel Boots II. All three backpack slots are active for every hero. |
| [Blessings](../data/items/shop.json) | Permanent | Five consumed bonuses under Gear. No physical slot is required after consumption. |
| [TP Neutral](../data/items/neutral.json) | 15 | 46 passive items. Mega Creep (`C+`, Crystal Mega Twin-Heart Last-Hit encounter) previews this pool. |
| [Neutral](../data/items/neutral.json) | 16 | 31 active items. Normal and Mega Neutral encounters preview this pool. |
| [Relics](../data/items/boss_relics.json) | Separate rack | 17 boss relics. Up to three may be active. |

[Item generation](../scripts/tavern/kv_items_shops.py) resolves each final ability behavior, including native overrides. A toggle, autocast or targeted activation belongs in slot 16. A passive belongs in slot 15. Conflicting or missing behaviors stop the build. Inventory moves, native insertion, enemy equipment and the guide read the same assignments. Each physical item contributes once. A blocked swap cannot displace the other pool.

The [Commander adapter](../src/vscripts/commander.ts) applies the native backpack state and zero swap delay. This grants no extra item, facet or stat bonus. A gear change commits the equipped sources, then publishes changed gear and stats. Passive contribution, event effects and direct item scaling remain separate. The permanent [ledger](../src/vscripts/core/attribute_bonus_ledger.ts) excludes temporary effects and natural growth from invested attributes; temporary combat attribute transitions flow separately through [temp_attr_ledger.ts](../src/vscripts/core/temp_attr_ledger.ts) and the conditional `modifier_ot_temp_attr_scaling` Client VM carrier (see [temporary-stats.md](temporary-stats.md)).

The [guide](../src/panorama/encounter/equipment.ts) shows passive bonuses, cast costs, cooldown and range where applicable. It reads the direct and attribute portions of Item Potency separately from the last build update. The [shared calculation](../src/vscripts/shared/item_potency_specials_shared.ts) applies each field's weight, caps and rounding. Jade indicates a value changed by potency. The quote excludes any new bonuses the inspected item would add. It also excludes temporary buffs, cast range bonuses and cooldown reduction from other sources. Only the displayed item needs formatting when the build changes.

On nine native items the `intrinsicOwner` field identifies a full replacement for Dota's passive. A companion handles seven. The combat damage handler owns the lethal hit effects of Phoenix Ash and Helm of the Undying. Other native passives remain active. The damage handler will need connecting when fights are enabled.

## What runs

- [Build](../scripts/lotus/roster.py) generates the hero list, dummy hero overrides, item and ability KV, fitted models, English tooltips, picker grid and one display key per CM. Repeated builds reuse gameplay data until a relevant input changes. The picker uses Valve portraits. Only the chosen outfit enters the gameplay precache queue.
- [Selection](../src/vscripts/addon_game_mode.ts) validates the CM, submits its native hero and binds one real player hero. The fork uses the local birth kit, RPG sanitizer, native stat rules, costume dresser, modifier registrations and inventory. Hovering a portrait spends no points and sends no event. The server validates the confirmed allocation.
- [Travel](../data/encounters/visits.toml) keeps the original fixed graph and the three pedestal inlays. Every tier maps sand to Creep (`Crystal Soldier`, Crystal Base) or Mega Creep (`Crystal Vanguard`, Crystal Mega), coral to Hero-Creep, and jade to Courier, Neutral or Mega Neutral, with Mega density rising in upper districts. Vanilla Crystal (Nemestice) is reserved exclusively for `C`/`C+`, while all non-Crystal lane-creep cosmetics are reclassified to Neutral encounters ([neutral-encounters.html](neutral-encounters.html)). The model pool moves between acts. A Mirror uses the selected CM's fitted model and freezes on departure. No enemy NPC is created for a preview.
- [Enemy introductions](encounters.md) use the current CM and district. All seven enemy variants (including Mega Creep and Mega Neutral) get two seconds with click to skip. The panel returns to the same landing. Couriers skip the introduction.
- The engine reads the starting level and cumulative XP thresholds from the [local settings](../data/balance/body_forge.toml). Level changes use the chosen RPG growth. [Reforging](../src/vscripts/core/body_forge_engine.ts) has a stat-only offer pool. Reforging awards no XP, gold or extra charges.

## Still in review

The fork includes the reusable ability draft, mutation, inventory, relic, encounter, AI and combat modules. The mountain does not start Tavern's match controller, arena, AI, shop or victory flow. The travel filter blocks casts and free movement. There are no combat stages, battle results, vendor transactions, loot grants or courier choices yet.

Tavern's [draft](../src/vscripts/core/ability_loot.ts) offers active basics, passive basics and ultimates. [Slot validation](../src/vscripts/core/omg_engine.ts) locks the birth innate in slot 6. The two additional passive slots are 7 and 8. They accept eligible passive basics. A separate pool of true innate abilities would require a change to eligibility. The Hero-Creep preview shows one skill choice while that policy is under review.

The [combat draft](courier-plan.md#combat-encounters) specifies how results should work. Creep (`C`, Crystal Base) and Mega Creep (`C+`, Crystal Mega) use the Twin-Heart Last-Hit & 100%-HP Deny encounter (no timer, unrestricted abilities; failing grants **no rewards** rather than game over). A future Neutral fight must increase the strength of every enemy as the timer advances. The current Mirror copies appearance only. An exact fighting copy will need independent state and the player's real bonuses without Tavern's opponent scaling.

## Build and verification

Run `./arcade build lotus_ascent --skip-maps` after Lotus edits (and `./arcade build outworld_tavern --skip-maps` after edits affecting shared scripts or Tavern). A fresh checkout without compiled terrain needs the [map build](../README.md) first. Generated Lua, hero lists, English KV and models are ignored. Edit [combat_and_scaling.toml](../data/balance/combat_and_scaling.toml), [ability_extras.toml](../data/balance/ability_extras.toml), the [English interface](../data/ui/english.kv.in), [item text](../data/ui/items_english.json), [hero skills](../data/balance/ability_overhauls.json) and [innate text](../data/ui/innates_english.toml) directly. Some data keys retain their original spelling for loader compatibility.

Live gameplay, HUD and performance verification for the Commander, equipment and temporary-stat additions await future authorized Dota 2 testing (the earlier [performance measurements](performance.md) cover the four-mountain travel preview).
