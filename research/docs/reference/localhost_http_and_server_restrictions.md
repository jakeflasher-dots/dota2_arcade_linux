# Localhost, HTTP, and Dedicated-Server Restrictions for Dota 2 Custom Games

*Compiled 2026-11-21 by `literature-harvester` for the dota2-arcade-linux project. This is a synthesis. Each claim names its source.*

## 1. What "localhost" means for a Dota 2 custom game

`dota_launch_custom_game <addon> <map>` (a `clientdll release` command, per `DumpSource2/commands.txt`) starts a custom game on a **listen server** inside your own Dota 2 client. Nothing goes through Valve's matchmaking or dedicated-server (SDR) infrastructure:

| Mode | How it is started | Server type | `IsDedicatedServer()` | `IsInToolsMode()` |
|---|---|---|---|---|
| Tools mode | `dota2.exe -tools -addon <name>` (Windows build, via Proton on Linux), then Hammer F9 or `dota_launch_custom_game` | Local listen server | `false` | `true` |
| Plain local client | Native Linux `dota2` + console `dota_launch_custom_game <addon> <map>` (addon must already be compiled under `game/dota_addons/<addon>`) | Local listen server | `false` | `false` |
| Arcade / Workshop lobby | Steam Workshop + Custom Games tab lobby | Valve dedicated server | `true` | `false` |

Sources: the ModDota `useful-console-commands` article; the `scripts/launch.js` script in TypeScriptAddonTemplate (`-novid -tools -addon <name>`); `launcher.py` in aghs_launcher (`-steam -console -condebug -port N +sv_lan 0 +customgamesetup_enable_auto_launch 0 +dota_launch_custom_game <addon> <map>`); dota-data `api.json` (`IsDedicatedServer`, `IsInToolsMode`).

## 2. VScript HTTP API surface (from `ModDota/dota-data` `files/vscripts/api.json`)

- `CreateHTTPRequest(method, url)` / `CreateHTTPRequestScriptVM(method, url)`: both return `CScriptHTTPRequest`, and both are listed as available on server and client.
- `CScriptHTTPRequest:SetHTTPRequestGetOrPostParameter`, `SetHTTPRequestHeaderValue`, `SetHTTPRequestRawPostBody(contentType, body)`, `SetHTTPRequestAbsoluteTimeoutMS`, `SetHTTPRequestNetworkActivityTimeout`, `Send(callback(response))`.
- `GetDedicatedServerKey(version)`, `GetDedicatedServerKeyV2(version)`, `GetDedicatedServerKeyV3(version)`: server only. They return a per-addon secret that exists only on Valve dedicated servers. Community backends use it to authenticate their own game servers.

## 3. The restriction that matters

Community reports (Reddit/ModDota, gathered through web search) and the design of `aghs_launcher` agree on two points:

1. **On a local listen server, `CreateHTTPRequestScriptVM` returns `nil`.** Script-driven outbound HTTP only gets a real request object on Valve dedicated servers. `aghs_launcher`'s README says: "*Native HTTP requests are used when Dota supplies them. A replacement request object is supplied when the native factory returns no object.*"
2. `GetDedicatedServerKey*` is meaningless on localhost because there is no dedicated-server identity.

Historical note: the 2018 *Dota 2 AI Framework* (arXiv:2103.02943, §3.3) sent **HTTP POST JSON to `http://localhost:8080/Dota2AIService/`** from Lua in tools mode. Local HTTP did work in some older builds. Don't rely on that now.

## 4. Consequences for a 100% localhost, zero-external-server design

| Need | Online-Arcade approach | Localhost approach (recommended) |
|---|---|---|
| Unlocks and progression | HTTP backend plus `GetDedicatedServerKey` | Unlock **everything statically in KV/Lua at game start** (see §5). No backend. |
| Persistence across sessions | HTTP backend | Optional. Use a local file mailbox: Lua prints framed lines to `console.log` (start Dota with `-condebug`), a local Python process parses them and writes KV files under `game/dota_addons/<addon>/scripts/...`, and Lua reads them back with `LoadKeyValues`. This is the AHB/1 design in `research/repos/aghs_launcher/PROTOCOL.md`. |
| External AI / tooling | HTTP | VConsole2 TCP protocol (port 29000, `-vconsole`), console log tailing, `SendToServerConsole`. |
| Leaderboards | HTTP | Not needed. Optionally use the local mailbox above. |
| Multiplayer with friends | Valve lobby | `sv_lan 1` for LAN only, or `sv_lan 0` plus `connect HOST:27015` (aghs_launcher README). Every client needs an identical addon VPK. |

Guard every HTTP call:

```lua
local req = CreateHTTPRequestScriptVM and CreateHTTPRequestScriptVM("GET", url)
if not req then --[[ local listen server: use local defaults / mailbox ]] return end
```

## 5. GameRules and GameMode switches for "everything unlocked from the start"

All of these appear in dota-data `api.json`. Full list: [vscripts_api_localhost_subset.md](vscripts_api_localhost_subset.md).

- `GameRules:SetStartingGold(n)`, `GameRules:SetGoldPerTick(n)`, `GameRules:SetUseUniversalShopMode(true)`
- `GameRules:SetSameHeroSelectionEnabled(true)`, `SetHeroSelectionTime`, `SetStrategyTime(0)`, `SetShowcaseTime(0)`, `SetPreGameTime`
- `GameRules:SetCustomGameSetupTimeout(0)`, `EnableCustomGameSetupAutoLaunch(true)`, `SetCustomGameSetupAutoLaunchDelay(0)`
- `GameMode:SetFreeCourierModeEnabled(true)`, `SetUseTurboCouriers(true)`, `SetCanSellAnywhere(true)`, `SetStashPurchasingDisabled(false)`
- `GameMode:SetUseCustomHeroLevels(true)` + `SetCustomXPRequiredToReachNextLevel{...}`, `SetFixedRespawnTime`, `SetBuybackEnabled`, `SetLoseGoldOnDeath(false)`
- `GameMode:SetFogOfWarDisabled`, `SetUnseenFogOfWarEnabled`, `SetDaynightCycleDisabled`, `SetRuneEnabled`, `SetAllowNeutralItemDrops`, `SetBotThinkingEnabled`
- Cheats on a local listen server: `sv_cheats 1`, `dota_easybuy 1` ("Everything is free, all shops are in range, and you can purchase for other heroes"), `dota_create_fake_clients`, `dota_bot_populate`, `host_timescale`.
- Cosmetics and "unlock" UI: local custom games have no Plus or battle-pass gates. Heroes are all available unless `addoninfo.txt` / `EnablePickRules` / custom pick logic restricts them. Custom heroes and items come from `npc_heroes_custom.txt` / `npc_items_custom.txt` / `npc_abilities_custom.txt`.

## 6. References

- `research/repos/aghs_launcher/README.md`, `PROTOCOL.md`, `launcher.py`
- `research/repos/dota-data/files/vscripts/api.json`
- `research/repos/GameTracking-Dota2/DumpSource2/{commands,convars}.txt`
- `research/papers/arXiv-2103.02943.pdf` (Dota 2 Bot Competition, localhost HTTP architecture)
- Valve Developer Community: Dota 2 Workshop Tools/Scripting/API. This page **could not be fetched automatically** because developer.valvesoftware.com sits behind an Anubis proof-of-work bot gate. See [vdc_wiki_index.md](vdc_wiki_index.md).
