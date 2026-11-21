# Console Commands & ConVars for Local Custom-Game Development

*Source: `research/repos/GameTracking-Dota2/DumpSource2/commands.txt` and `convars.txt` (SteamDatabase GameTracking-Dota2, dumped from the live client on 2026-11-21). The flags are Valve's: `cheat` needs `sv_cheats 1`, `developmentonly` exists only in dev builds or `-dev`, `client_can_execute` can be run from a client, `release` is always available.*

## Launching & lifecycle

| Command | Flags | Description (Valve help text) |
|---|---|---|
| `dota_launch_custom_game <addon> <map>` | clientdll release | Launch a custom game (local listen server). |
| `restart` | cheat | "Poor man's restart: reload the current map from disk." |
| `disconnect` | release | Disconnect from server. |
| `jointeam good\|bad` | gamedll client_can_execute | Join a team. |
| `customgamesetup_auto_assign_players` | client_can_execute | Automatically assign all unassigned players to teams. |
| `customgamesetup_enable_auto_launch 0\|1` | client_can_execute | Auto-launch when all players are assigned. |
| `customgamesetup_set_auto_launch_delay <s>` | client_can_execute | Remaining time once everyone is assigned. |
| `customgamesetup_set_remaining_time <s>` | client_can_execute | Seconds before the game starts. |
| `customgamesetup_lock_team_selection`, `customgamesetup_select_team`, `customgamesetup_shuffle_players` | client_can_execute | Team setup controls. |
| `sv_lan 0\|1` | release | "Server is a lan server (no heartbeat, no authentication, no non-class C addresses)". |
| `sv_cheats 0\|1` | release, replicated | Allow cheats on the server. |
| `dota_test_custom_game_save` | cheat | "Test custom game saving, only available from dota_launch_custom_game". |

## Scripting & UI iteration

| Command | Flags | Description |
|---|---|---|
| `script_reload` / `cl_script_reload` | cheat | Reload server / client VScripts. |
| `script_reload_code <file>` | cheat | Execute a vscript file, replacing existing functions. |
| `script_help2` / `cl_script_help2` | developmentonly | Dump the script API for auto-completion. This is the origin of `API/dump/*.lua`. |
| `script_attach_debugger`, `script_debug`, `script_add_watch` | cheat | Lua debugger hooks. |
| `dota_hud_reload` | developmentonly | Recreate the HUD panel (Panorama reload). |
| `lua_report_memory` | developmentonly | Lua memory usage. |
| `panorama_dispatch_event`, `panorama_dump_symbols` | developmentonly | Panorama debugging. |

## Gameplay testing (cheats)

| Command | Description |
|---|---|
| `dota_easybuy 1` | "Everything is free, all shops are in range, and you can purchase for other heroes". |
| `dota_create_fake_clients` | Populate remaining slots with fake clients. |
| `dota_bot_populate` | Populate remaining slots with bots (`client_can_execute`). |
| `dota_create_unit <name>` | Create a unit. |
| `dota_all_vision 1`, `dota_ability_debug 1` | Full vision, no cooldowns/mana. |
| `host_timescale <f>` | Prescale the clock. |
| `dota_bot_give_item`, `dota_bot_give_level`, `dota_bot_give_gold` | Bot helpers. |

## Launch options seen in tooling

- TypeScriptAddonTemplate `scripts/launch.js`: `dota2.exe -novid -tools -addon <name>` (append `+dota_launch_custom_game <addon> <map>` to auto-load).
- aghs_launcher `launcher.py`: `-steam -console -condebug -port <n> +sv_lan 0 +customgamesetup_enable_auto_launch 0 +dota_launch_custom_game <addon> <map>`.
- dota2-tools-linux: `dota2-tools launch --addon NAME --map MAP [--vconsole-terminal] -- <args>` (Proton). VConsole runs on TCP port 29000 with `-vconsole`.

See also: `research/docs/moddota/tools__useful-console-commands.md`, `research/docs/source2wiki/EngineTools__VConsole__index.md`.
