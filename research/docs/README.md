# research/docs: Curated Reference Documentation

Harvested 2026-11-21 by `literature-harvester`. Every copied file starts with an HTML comment that gives its source URL, the repo path and commit, and its license.

| Folder | Contents | Source / License |
|---|---|---|
| [reference/](reference/) | **Synthesized** project-specific references: localhost and HTTP restrictions, the VScript API subset for unlocked/localhost games, console commands, the Linux/Proton tooling matrix, and the VDC wiki reading list | Written for this project. Cites repos and papers. |
| [moddota/](moddota/) | 31 ModDota guide articles: getting started, Lua/TS scripting, TS abilities/modifiers/events, Panorama (TS, React, webpack, keybindings, HUD hiding), ability/item/unit KeyValues, DataDriven, Lua modifiers, filters, precache, Hammer links, console commands, VConsole, `#base` KV combining | [moddota.com](https://moddota.com) via `repos/moddota.github.io` (per-article authors) |
| [source2wiki/](source2wiki/) | 17 Source2Wiki pages: `content/` vs `game/`, directory layout, addons (Dota 2), compiling maps, content mounting, decompiling, ResourceCompiler CLI options, MapCompiler, VConsole, Hammer, VPK format, asset types, vmap format | [source2.wiki](https://www.source2.wiki) via `repos/Source2Wiki`, CC BY-SA 4.0 |
| [community_patterns/](community_patterns/) | 5 long-form pattern docs distilled from shipping custom games: cookbook, architecture, advanced engine-limit workarounds, HUD/UX patterns, native HUD hijacking | `repos/Dota2_Workshop_MCP`, MIT |
| [valve_example_addons/](valve_example_addons/) | Valve's own example addon files: `addoninfo.txt` (template, overthrow), `custom_net_tables.txt`, `custom.gameevents`, `addon_game_mode.lua` (overthrow, hero_demo, template) | Valve, via `repos/GameTracking-Dota2` (reference only) |

## Quick links

- Start here: [reference/localhost_http_and_server_restrictions.md](reference/localhost_http_and_server_restrictions.md)
- Linux setup: [reference/linux_workshop_tools_proton.md](reference/linux_workshop_tools_proton.md)
- API: [reference/vscripts_api_localhost_subset.md](reference/vscripts_api_localhost_subset.md), with the full machine-readable API in `../repos/dota-data/files/`
- Console: [reference/console_commands_custom_games.md](reference/console_commands_custom_games.md)
- Valve wiki (manual, bot-gated): [reference/vdc_wiki_index.md](reference/vdc_wiki_index.md)

> [!NOTE]
> developer.valvesoftware.com (VDC) is behind an Anubis proof-of-work gate, so it was **not** scraped. Equivalent material comes from ModDota, Source2Wiki, dota-data, and Valve's example addons.
