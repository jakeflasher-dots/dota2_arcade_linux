# Outworld Tavern visual design and research

The design goal is to make the next decision clear while preserving the game world. A player should be able to tell which enemy the Commander will face, which slot an offer changes, and where a spell lands even in a crowded round.

## Reading guide

* [Writing Simplified Chinese](data-authoring.md#writing-simplified-chinese) covers card summaries, tooltips, live values and interaction messages.
* [Hero cast inventory](HERO_CAST_EFFECTS.md) traces the scripted casts and their selected particle families.
* [Wearable animation](WEARABLE_ANIMATIONS.md) and [ambient effects](AMBIENT_COSMETICS.md) cover independent bones, gameplay bindings and item sockets.
* [Ability and summon selection](ABILITY_COSMETICS.md) explains how the roster selects spell variants and summon models.
* [Arcade terrain study](ARCADE_TERRAIN.md) and [terrain plan](ARCADE_TERRAIN.svg) document the underlying Home Tavern and Arena map geometry.

The studies use optional local references under `research/hud2026/` and `research/unpacked/`. The observations explain design choices. [Project instructions](../../../AGENTS.md) govern the build and verification workflow.

## Design references

| Material consulted | Observation | Application and limit |
|---|---|---|
| [Das et al., HCEye, 2024](https://arxiv.org/pdf/2404.14232) · `hceye.pdf` §§3, 4, 6 | In a 27-person study of 150 webpages, the onset of a highlight attracted attention during a secondary counting task. Static highlights were more sensitive to task load. | Keep steady state quiet. A cast onset or purchase can draw attention once. The researchers excluded dark and non-English pages, so the results do not establish timing or contrast targets for this game. |
| [Yang et al., Dashboard Vision, 2025](https://www.cs.tufts.edu/~remco/publications/2025/TVCG2025-DashboardVision.pdf) · `dashboard.pdf` §§III, IV, VI | The authors studied 60 viewers, with 16 shared dashboards and 20 additional examples per participant. Their design discussion connects repeated column layouts, numbers and secondary text to viewing patterns. | Pin the hero, keep first-time and recurring rewards in aligned columns and show a readable description of the final unlock. Static exploratory viewing differs from playing under pressure. |
| [Radix Colors](https://github.com/radix-ui/colors) · `colors-HEAD/src/dark.ts`, slate, jade and amber, and [scale roles](https://github.com/radix-ui/website/blob/main/data/colors/docs/palette-composition/understanding-the-scale.mdx) | Surface, interaction, border and text steps serve distinct roles. | Use original opaque ink panels with bright text, jade selection and high-contrast gold actions in Panorama. The palette has no inherited contrast certification. |
| [GameSpice UI](https://github.com/gamespice-platform/ui) · `ui-HEAD/addons/gs_ui/`, `core/gs_screen_stack.gd`, `hud/gs_stat_bar.gd`, `gs_hit_feedback.gd`, `gs_damage_numbers.gd` | Separate the live value from any visual easing. Let the authority decide a hit, keep feedback click-through and group repetitive bursts. | Values stay live, the selection summary ignores input and nearby coin trails share a burst. Preserve each payout. The implementation uses native Panorama panels and VScript. |
| Wikibox · `research/unpacked/2781880190_wikibox/decoded/panorama/layout/custom_game/view/unitpick/unitpick.{xml,js}` | The search event compares localized labels and internal keys. | Index Chinese names, primary attributes, specialties, range type, hero identifiers and roster IDs as the catalog binds. Keep every hero in its familiar 2×2 four-attribute slab position (STR 33, AGI 34, INT 22, ALL 19) with per-attribute counts. |

## Interaction and rendering

In [Commander selection](../src/panorama/hud_commander_select.ts), a 2×2 four-attribute obsidian slab grid (`STR 33 | AGI 34` over `INT 22 | ALL 19`, 4 × 40 preallocated hero tiles with stock Dota hero portraits) groups all 108 Commanders with attribute and melee/ranged filter pills. Hover uses a still image, clicking pins the hero and movie, and the deploy action commits the choice. Enter pins a unique search result. Random deploy draws from matching heroes and Alt-click previews the pick. The pinned plan card hosts the **2-pool RPG distributor** (`data/balance/rpg_attributes.toml`), letting the player customize primary attribute, Pool 1 base stats & chassis (15 pts; Medusa 17 pts with Base STR locked to 0), Pool 2 per-level attribute growth (6 pts × `0.5/lv`), or apply one of six one-click presets, synced via `ot_state.status.selected_rpg_alloc`.

The shared tokens in `ot_tokens.css` distinguish reading surfaces from interactable cards. Pair color changes with an amount, caption, fill length or recognizable icon. The controls use [generated font sizes](../data/ui/hud_fontsizes.kv). A short animation can signal a change, while repeated data updates should leave the rest of the interface still.

### Shared combat catalogs and Panorama entrypoints

The build bundles **five** Panorama entrypoints with esbuild (`hud_catalogs`, `hud_commander_select`, `hud_tavern`, `hud_omg_forge` and `tooltip_ot_title_text`). All three primary HUD layouts (`hud_commander_select.xml`, `hud_tavern.xml` and `hud_omg_forge.xml`) include [hud_catalogs.js](../src/panorama/hud_catalogs.ts) before their panel entrypoint so large ability/item/icon catalogs are never duplicated across bundles, while `tooltip_ot_title_text.ts` renders custom title/text tooltips. The [shared data](../src/panorama/shared/hud_catalog_data.ts) can contain only static tables and pure helpers. Keep panel references, hover state and subscriptions in the panel that owns them. Update the input list in [emit_hud_catalog_revision](../scripts/gen_tavern_kv.py) when adding another generated source.

### Active HUD surfaces

* **Top Testbar (`#OtRoundPill`)**: Displays current phase/round, gold, Bazaar Score, shortcuts (`属性`, `锻体 N`, `集市 F7`, `图例`, `自动战斗/手动控制`), and during `PREP` launches Creep (`小怪战`), Hero (`英雄战`), or Boss (`首领战`) fights on the Arena via `ot_start_arena_fight`.
* [Body Forge](../src/vscripts/core/body_forge_engine.ts) (`N`) presents five options for a single pick. The retention mastery lets a player keep a card in place on reroll. The epic guarantee can upgrade any unreserved slot. Use [the Forge settings](../data/balance/body_forge.toml) for odds, prices and XP.
* The [Commander skill reward](../src/panorama/warroom/ability_loot.ts) appears after combat victory. By default, five cards lead into a destination preview and confirmation. Skipping keeps the current kit and banks a redraw.
* **War-Room (`F7`)** hosts [OMG Sanctum](../src/panorama/warroom/omg_sanctum.ts), [Skill Bazaar](../src/panorama/warroom/timewarp_bazaar.ts) (**技能集市**), and the static 3-slot [Passive Boss Relics dock](../src/panorama/warroom/boss_relics_dock.ts) wired to `ot_relics.commander` and `ot_cmd_equip_boss_relic`.

### Numeric displays and selection

The [wire decoder](../src/panorama/shared/number_wire.ts) restores `~#`-tagged shards while skipping recursive unpacking on `publishTableRaw` shards (`ot_state.combat_tick`, `ot_combat_stats.live`, `ot_state.selected_effects`, `ot_omg.current`, `ot_omg.savant`, `ot_timewarp.current`). All HUD panels share unified number formatters in [ui_helpers.ts](../src/panorama/shared/ui_helpers.ts): `fmtInt` (round-half-up integers), `fmtDmgInt` (integer damage/heal with `<1` for positive sub-0.5 totals), `fmtSharePct` (whole-percent shares with `<1%`), `fmtSecInt` / `fmtCountdownInt`, and `fmtDec1` / `fmtDec2` / `fmtNum` (clean float32-sanitized decimals). The **Damage Meter** ([dps_meter.ts](../src/panorama/tavern/dps_meter.ts)) hoists the Commander summary row (`#OtDps0`) above the scrollable breakdown (`.OtDpsScrollWrap` with a 10px right scrollbar gutter and dark-tavern `.ScrollThumb` styling in [ot_tokens.css](../content/panorama/styles/custom_game/ot_tokens.css)) and renders integer damage, DPS, healing and whole-percent shares via `fmtDmgInt` and `fmtSharePct`. Overhead combat numbers ([overhead_amount.ts](../src/vscripts/core/overhead_amount.ts)) use native C++ `SendOverheadEventMessage` directly (`0` CustomGameEvent IPC, `0` XML labels).

The [right-hand readout](../src/panorama/tavern/selected_stats.ts) uses the existing status and combat updates for the Commander's HP and mana. The [selected effects strip](../src/panorama/tavern/selected_effects.ts) (`#OtSelectedEffects`) is a click-through (`hittest="false" hittestchildren="false"`), headerless, icon-only 6×3 static pool hard-locked **flush at the bottom between the Neutral/TP slots (left) and the Shop/Gold button (right)** (`vertical-align: bottom`, `horizontal-align: right`, `margin-bottom: 6px`, `margin-right: 304px`, `max-width: 344px`, `max-height: 156px`, auto-hidden when empty or F4 shop open, mirrored on `.HudFlipped`) — never inside `#OtBottomLeftDock` or above the minimap — and also supplies armor and magic resistance when the portrait or modifier list changes. Each active modifier renders as `[source icon] [legend stat icon] value` using `OT_STAT_ICONS`, `<DOTAItemImage>`, and `<DOTAAbilityImage>`, while large multi-stat walls (`modifier_ot_squad_stats`, Spirit Bear inheritance, `modifier_ot_astral_projection`) stay hover-only via native buff-bar `DOTAShowBuffTooltip`. Magic resistance includes Intelligence, equipment, buffs and reductions even with a zero base. Dota keeps its live bars. Tavern shows the amounts available from the engine and keeps the [permanent investment record](static-stats.md) separate.

The [Forge and extra stats panel](../src/panorama/shared/extra_stats_shared.ts) shows attack and spell lifesteal separately. Its armor cell shows the signed bonus. Hover for total armor, including the base contribution.

### Shop, quick-buy and tooltips

With whole-integer vanilla gold (no gold divisor), **F4** renders native Valve shop prices and tooltip `#BuyCostLabel` / `#BuyCostDeficit` rows directly.

- The [F4 adapter](../src/panorama/tavern/native_shop_prices.ts) leaves native purchases, hotkeys, quick-buy and dragging untouched and only unhides `#ItemCost` on `.NeutralItem` rows in `SearchResults` / `ShopFilterResults` (for historical items backed by a neutral KV template).
- [CommanderInventory](../src/vscripts/core/commander_inventory.ts) supplies whole-gold refunds (`100%` same-round, `floor(price × 75 / 100)` thereafter). Changing Commanders or summoning [Spirit Bear](static-stats-heroes.md#lone-druid) leaves prices and paid amounts unchanged.
- The [tooltip adapter](../src/panorama/tavern/native_hud.ts) checks the active item image and owner before replacing tooltip values, appends the Tavern sell quote (`OtTooltipRefund`), and suppresses cost/deficit lines on boss relics, enemy previews and outside-shop hovers. Stock, charges, patch history and lore remain native. A live Manta uses its wearer's maximum mana (`Math.floor(maxMp × pct × 0.01 + 0.5)` integer parity); a preview shows the percentage. A Mirage uses its own committed potency. A combined damage line groups wearers that have matching effects.
- The [shared item formatter](../src/panorama/shared/item_tooltip_shared.ts) applies potency and wearer-specific overrides before formatting a field as gold. Because build-time quantization produces exact integer `AbilityManaCost` values, Dota's native hotbar and skill tooltips render exact integer mana costs without a separate custom hotbar overlay.

### Area attacks and particle ownership

Each delayed area owns its effect until the strike, cancellation or slot reuse. Mortars and pillar strikes use Crownfall meteor warnings. Silence uses Blood Rite, hostile mana burn uses electric arcs, and lingering pools use Aghanim's crystal charge. The hit uses the configured radius and delay.

* [CombatEventHub](../src/vscripts/units/combat_event_hub.ts) owns delayed ground zones, [particle bindings](../src/vscripts/modifiers/particle_bindings.ts) resolve attachments, and [ground telegraphs](../src/vscripts/shared/ground_telegraph.ts) define native effects and control points (`createLinearCorridorPfx`, etc.); the caster, thinker or zone that requests a handle owns its lifetime, and rescheduling updates its expiry while keeping slot lookup synchronized on compaction.
* [Timewarped items](../src/vscripts/items/ot_timewarped_items_f.ts) tie Starforge's marker and fall to the meteor thinker and give Dark Terror a circular floor effect; [M18](../src/vscripts/omg/mutator_calculus_zones.ts), [M07/M33](../src/vscripts/omg/mutator_lines.ts) and [M03/M04](../src/vscripts/omg/mutator_topology.ts) tie cast indicators directly to their zone, corridor or channel anchor.
* [Overhaul helpers](../src/vscripts/units/abilities/ot_overhaul_common.ts) drive orbit positions and Nova hit searches from elapsed game time; Nova sends primary wave speed divided by 0.65 (starting its gameplay query at 60 units) and keeps its handle through interruption.
* [Item effects](../src/vscripts/items/ot_timewarped_common.ts) share a secondary impact budget with the event hub, and [Zeus](../src/vscripts/units/abilities/ot_overhaul_batch_e2.ts) prioritizes full strikes by target rank; spell damage, vision, debuffs and item healing remain independent of particle allowances.

### Io Spirits

The [Io implementation](../src/vscripts/units/abilities/ot_overhaul_batch_d.ts) uses the generated `WISP_SPIRIT_FX` selection. The card visual applies when the equipped item resolves to the Carnival guardian.

At seven spirits and 155 degrees per second, successive cards pass a point about 0.332 seconds apart. A 0.18-second wake leaves a visible gap. Each card uses its spell idle and one local aura. CP0 follows the current hit location and CP1 supplies the orbit center. Both the final explosion and damage query use the elapsed orbital angle.
