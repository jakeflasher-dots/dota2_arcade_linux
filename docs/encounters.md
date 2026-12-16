# Encounter introductions

[Live gallery](../../../.cache/lotus_ascent/encounters/index.html) · [Tide Palace boss](../../../.cache/lotus_ascent/screens/pearl-dragon.png) · [Couriers stay on the trail](../../../.cache/lotus_ascent/screens/arrival-visitor.png)

Blink to an enemy and a full-screen painting shows the destination district. Your selected Commander idles in the lower left. The figure on the destination pedestal idles in the upper right. A diagonal brass rule runs through the **V.S.** seal. The line under **Click to skip** shows the remaining time.

The introduction lasts **two seconds** for every enemy. Left-click or right-click anywhere to dismiss it early. Through the Act Boss, the hero shares the pedestal with the live figure until the next forward blink clears the encounter. Couriers, scouting, ferries, act transfers and restarts have no introduction.

The last blink clears the boss and starts the act's only Mirror encounter on the throne landing. The Mirror freezes on the right when the introduction ends or you skip it. The journal counts the 26th clear then. The server checks the arrival revision so a late skip or timer cannot clear another encounter.

## What appears

| Route figure | Upper-right view | How it is framed |
| --- | --- | --- |
| Creep | Crystal Soldier | Standard Crystal (Nemestice) base melee creep model (`radiant_melee_crystal.vmdl`) — previews the Crystal Base Twin-Heart Last-Hit & 100%-HP Deny encounter |
| Mega Creep | Crystal Vanguard | Crystal (Nemestice) mega melee model (`radiant_melee_mega_crystal.vmdl`) with ember V.S. nameplate — previews the Crystal Mega Twin-Heart Last-Hit & 100%-HP Deny encounter |
| Neutral | Mud Golem | Medium neutral golem matching the mountain preview |
| Mega Neutral | Ancient Granite Golem | Larger ancient golem scaled for the loadout frame with ember V.S. nameplate |
| Mirror | Your Commander | The same fitted model and CM ID on both sides |
| Hero-Creep | Muerta | The spectral body used by the route, with the full costume and both hands in view |
| Act Boss | Black Dragon | The route model in a smaller display scale with room for the wide part of its wingbeat |

The [generator](../scripts/build_route.py) supplies Panorama with display keys for the fitted bodies, including the spectral form of Muerta. They do not spawn world units. The [route figures](../data/figures.toml) keep their own scales and idles. A [logger override](../README.md#change-an-appearance-with-skinchanger) replaces the corresponding model in both views. The map still uses one boss type on all four mountains. This build presents the opponent and returns to the route. It has no combat stage or battle simulation.

## Art by district

| Mountain | Tiers 01–06 | 07–12 | 13–18 | 19–24, boss and Mirror |
| --- | --- | --- | --- | --- |
| Lotus Ascent | Lotus Ferry | Pine Ridge | Maple Pool | Frostcrown |
| Mount Cineris | Ashen Graveyard | Crimson Abbey | Magma Rift | Bloodmoon Court |
| Twin Moon | Stargazer’s Terrace | Prism Isles | Twin Moon Sanctum | Gate of Heaven |
| Drowned Stair | Wreck Bay | Coral Court | Glowdeep | Tide Palace |

Eight [new paintings](encounter-art.md) fill the two middle districts on each mountain. The other eight use the existing journal landscapes, including [Tide Palace](../content/panorama/images/custom_game/lotus_ascent/abyss_peak.png). The [stylesheet](../content/panorama/styles/custom_game/encounter.css) lists every image explicitly so the resource compiler includes them in the addon.

## Runtime

- The [HUD](../src/panorama/lotus.ts) calls the [introduction](../src/panorama/encounter/reveal.ts) on a new journey revision. Restoring an initial snapshot skips the introduction. The arrival camera can settle while the artwork is visible.
- The [layout](../src/panorama/lotus.xml.in) reserves one player panel and seven enemy panels (five base enemy types plus Mega Creep and Mega Neutral). The Commander and Mirror panels use the selected CM’s fitted display key. Only the selected pair is visible. The route and journal controls collapse during the introduction. The diagonal fits the window aspect once per arrival. Presentation uses CSS and one-shot callbacks with revision guards.
- The client consumes the dismissing click. [Server movement](../src/vscripts/addon_game_mode.ts) blocks early moves through both the native order path and journal events until the [shared duration](../src/vscripts/shared/intro.ts) elapses or the current player skips that revision. A late skip cannot release the next encounter.
- Only display behavior changes. All seven combat labels describe the current figures (six base map types, with Mega applying to Creep and Neutral). When combat is added, Creep (`C`, Crystal Base) and Mega Creep (`C+`, Crystal Mega) run the Twin-Heart Last-Hit & 100%-HP Deny encounter (no timer, unrestricted abilities; failing grants **no rewards** rather than game over), while a Hero-Creep is a non-hero with a specialized wearable loadout, abilities and items. Legacy Creep/Elite-Creep combat kits (`ED*`/`EC*`, 72 abilities, 37 modifiers) have been purged and archived in [orphan-creep-abilities.html](orphan-creep-abilities.html), and all non-Crystal lane-creep cosmetics are reclassified to Neutral encounters ([neutral-encounters.html](neutral-encounters.html) · [unique-creature-models.html](unique-creature-models.html)). Friendly visits stay at the current pedestal.

## Earlier in-game review

These captures cover Juggernaut and the original three rivals. The Commander picker, Mega Creep, Neutral, Mega Neutral and Mirror previews have only been compiled.

Windows Dota 2 under Proton DX11/DXVK, direct launch, 2560 × 1440. The four-act run reached 25 clears on each mountain and returned to the first ferry with New run. All 16 district paintings appeared in that run. World and journal clicks, both skip buttons, automatic dismissal and courier bypass were exercised. An additional standalone Drowned Stair climb covered the final dragon framing adjustment. See the [raised wings](../../../.cache/lotus_ascent/screens/pearl-wings.png), [full span](../../../.cache/lotus_ascent/screens/pearl-dragon.png) and [return to the boss pedestal](../../../.cache/lotus_ascent/screens/pearl-return.png).

The gallery and original captures are local files in the workspace. Other aspect ratios and the performance cost of the new scenes have not been measured. The [travel baseline](performance.md) predates the introduction.
