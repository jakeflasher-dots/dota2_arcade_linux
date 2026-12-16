# Route symbols

Open **Legends** in the chart header for map symbols, route states, rewards and Commander stats. **Items** shows six rows of two items per page, read left to right. **Events** shows all 40 courier portraits in five rows. Switch directly between the three panels, press **Close** or click outside. Browsing never advances the route.

| Route state / modifier | Marker |
| --- | --- |
| Here | Gold location pin |
| Next | Gold ring around the encounter |
| Ahead | Full-color encounter |
| Cleared | Mint checkmark and trail |
| Unavailable | Gray barred circle and faint trail |
| Mega | Ember tint, ember rim and flame badge over Creep or Neutral while Ahead or Next |

Each blink updates which stops can still be reached. A branch above you can be unavailable while a later junction remains reachable from your path. Hover any stop to see its encounter, including cleared, unavailable and Mega stops.

| Map | Symbol | Map | Symbol |
| --- | --- | --- | --- |
| Creep | Horned mask | Neutral | Paw |
| Hero-Creep | Helmet | Mirror | Two figures |
| Courier event | Jade question mark in a circle | Act Boss | Red skull |

The two figures mark the single Mirror encounter at the throne above the Act Boss. Mega Creep and Mega Neutral reuse the Creep mask and Neutral paw with the shared **Mega** modifier rather than separate map legend entries. Once cleared, current or unavailable, a Mega stop takes the plain route-state marker while still showing its Mega role and rewards on hover. The non-legend HUD badges — the gold mountain peaks beside the final clear count after the Mirror introduction and the gold crown on the Commander card — remain compiled and VPK-checked outside **Legends**.

Each path button pairs a direction arrow on the left with the destination's map symbol (plus the ember Mega badge and highlight when applicable) on the right. The lower-left card repeats that symbol, Mega badge and role (`Mega Creep` / `Mega Neutral`) beside the shared UID. A courier's event appears to the left of the divider. Gold leaves mean **TP Neutral**, a passive for slot 15. A storm cloud means **Neutral**, an active for slot 16.

## Commander card

The [HUD layout](../src/panorama/encounter/native_hud.ts) measures the left edge of Dota's centered hero panel after selection and ability changes. The card uses up to 544 layout pixels with 24 pixels of clearance for the portrait trim and shadow. Below 380 pixels the crown alone identifies the Commander. Below 332 pixels the whole card scales to fit.

The gold star beside the Commander’s name shows level. Read the five rows below from left to right. Each value has the same icon in **Legends**. The second number after an attribute is growth per level. Gold numbers mark the primary attribute, or all three for Universal. The card stays click-through.

| Row | First | Second | Third | Fourth |
| --- | --- | --- | --- | --- |
| 1 | Max HP | HP per second | Max mana | Mana per second |
| 2 | Strength | Agility | Intelligence | Movement speed |
| 3 | Average attack | Attack speed | Seconds per attack | Attack range |
| 4 | Armor | Magic resistance | Status resistance | Evasion |
| 5 | Spell Amp | Item Potency | Cooldown reduction | Cast range bonus |

A single sword shows average attack damage. Crossed swords show the base damage range when the engine average is unavailable. The amber boot marks attack speed, the clock shows the time between attacks and the running figure shows movement speed. A blue comet marks Spell Amp and a gold pierced skull marks Item Potency.

The [Commander snapshot](../src/vscripts/commander.ts) supplies these values on build changes. The guide and the route chart never poll the unit.

## Courier directory

The first row contains the travelers. The following four rows match the mountains in story order. Hover for a temporary preview or select a tile to return to that story when the pointer leaves. A coral **Forced Trade** marks E15, E20, E29 or E37. Shroomy is the sole event offering XP. The E01–E40 codes identify stories in the [draft](courier-events.md). The shared #E on a route figure still identifies the courier template for the appearance logger.

The [directory](../src/panorama/encounter/events.ts) requests Dota inventory images on first open. Its portrait buttons share one detail panel. Only the selected courier's preview symbols enter the route roster. Viewing the guide never creates an NPC, rolls offers or collects a reward.

## Design choices

The [Tavern legend](../../outworld_tavern/content/panorama/layout/custom_game/tooltip_stat_legend.xml) pairs Dota facet icons with short labels. Lotus uses the same resources and tints for shared stats. The chart stays visible beside the legend so players can compare forks. Its state examples use the same pin layout as the chart, including the gold rim around the next encounter.

The [chart](../scripts/chart.py) fits 27 tiers in a 280 × 640 panel. The art sits on a dark backing with the tint confined to the symbol. Pick silhouettes that read at 18 pixels on the map and 28 pixels on the Commander card. Give activities and rewards distinct marks even when their names match. For example, the E03 smith uses a diagonal hammer and the Reforge reward uses a double-headed hammer.

## Editing the art

Edit [symbols.toml](../data/ui/symbols.toml) for the palette, labels and native icons. Use a resource path relative to `s2r://panorama/images/`, ending in `.vtex` or `.vsvg`. The `tint` names a palette entry. Set `native = true` to preserve an image's own colors, as with the gold coins. The legend label still takes the tint. Edit the [courier preview catalog](../data/units/courier_previews.json) for offer text.

Run `./arcade build lotus_ascent --skip-maps` from the toolkit root. The [compiler](../scripts/lotus/symbols.py) checks for missing or reused resources with Source 2 Viewer and generates Panorama style rules, layout entries and TypeScript bindings. The game loads the referenced artwork from Dota's installed files.

The chart, summary and legend use static panels. The preview changes the style on existing panels when the selected template changes. The guide displays relics as centered square artwork. Native item tiles keep their rectangular layout.
