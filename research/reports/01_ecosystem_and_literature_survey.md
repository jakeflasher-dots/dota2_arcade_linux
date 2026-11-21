# 01: Ecosystem & Literature Survey: Dota 2 Custom Games (Arcade) on Linux, Localhost-Only

*Author: `literature-harvester` (swarm agent) · Date: 2026-11-21 · Project: `/home/jakeshea/dota2-arcade-linux`*
*Scope: open-source tooling inventory, Source 2 custom-game architecture, a localhost-only / everything-unlocked design, and a summary of the collected docs and papers.*

---

## 0. Executive summary

1. **Custom games can be authored and played on Linux without Windows.** In the native Linux client, an addon made only of Lua/TypeScript and KeyValues needs **no compilation step**. It can be launched with `dota_launch_custom_game <addon> <map>`, including on the stock `dota` map. One example is `dota-2-lua-abilities`, whose README says `dota_launch_custom_game dota-2-lua-abilities dota`.
2. **Windows tools are needed only for compiled assets.** Hammer maps (`.vmap` → map `.vpk`), Panorama (`.xml/.js/.css` → `_c`), particles, models, materials, and sounds all go through Windows-only tools: Hammer, `resourcecompiler.exe`, and `-tools` mode. On Linux, the best path is **`dota2-tools-linux`**. It runs the Windows tools through Proton Experimental while sharing `game/dota_addons` and `content/dota_addons` with the native client, and it downloads only about 2 GB of Windows depots.
3. **Localhost means a listen server.** Valve's backend features are unavailable there:
   - `CreateHTTPRequestScriptVM` reportedly returns **nil** off Valve dedicated servers.
   - `GetDedicatedServerKey*` has no meaning on localhost.
   - A 100%-local design should therefore (a) **unlock everything statically** through GameRules/GameMode settings and KV, (b) avoid HTTP entirely, or (c) if persistence is needed, use a **console-log → local process → KV mailbox → `LoadKeyValues`** bridge. The AHB/1 protocol in `aghs_launcher` is the reference for (c).
4. **Collected:** 21 reference repos in `research/repos/` (19 new shallow clones), 60+ curated docs plus 5 synthesized references in `research/docs/`, and 6 arXiv papers with metadata in `research/papers/`.
5. **Blocked:** the Valve Developer Community wiki is behind an Anubis proof-of-work bot gate. It was **not bypassed**. Equivalent content comes from ModDota, Source2Wiki, dota-data API dumps, and Valve's own example addons tracked by SteamDB. A manual reading list is in `research/docs/reference/vdc_wiki_index.md`.

---

## 1. Method & provenance

- **Repos:** each repo URL was checked with `git ls-remote` (GIT_TERMINAL_PROMPT=0), then cloned with `git clone --depth 1`. `GameTracking-Dota2` is a multi-GB repo, so it is a `--filter=blob:none` **sparse** checkout of only example addons, vscripts, NPC KV, and command/convar dumps (33 MB).
- **Papers:** found and verified through the arXiv Atom API (`export.arxiv.org/api/query`). PDFs came from `arxiv.org/pdf/<id>`. One search-engine misattribution was corrected: the SIR paper is 2201.08724, not 2201.07135.
- **Docs:** copied from Markdown sources in the cloned repos (ModDota site, Source2Wiki, Dota2_Workshop_MCP) with provenance headers, plus project-specific syntheses I wrote in `research/docs/reference/`.
- **Not used:** web.archive.org or other mirrors of gated sites (policy). Steam and Dota 2 were not launched.

---

## 2. Cloned repository inventory (`research/repos/`)

| Repo (dir) | Upstream | Commit | Size* | License | What it provides |
|---|---|---|---|---|---|
| `TypeScriptAddonTemplate` | ModDota/TypeScriptAddonTemplate | cc021e2 (2025-02-08) | 0.3 MB | MIT | **Modern starter.** `src/vscripts/*.ts` → TSTL → `game/scripts/vscripts/*.lua`; `src/panorama/*.ts` → `content/panorama/scripts`; `scripts/install.js` symlinks `game/` and `content/` into `dota 2 beta/{game,content}/dota_addons/<name>`; `scripts/launch.js` runs `dota2.exe -novid -tools -addon <name>`. Ships `@moddota/dota-lua-types`, `@moddota/panorama-types`, `typescript-to-lua ^1.26`, and a Timers lib. |
| `barebones` | bmddota/barebones (branch `source2`) | 873bcb9 (2017) | 17 MB | Apache-2.0 | Classic pure-Lua framework from BMD: gamemode skeleton plus libraries (timers, physics, projectiles, animations, notifications, containers, playertables, worldpanels). |
| `barebones-darkonius` | DarkoniusXNG/barebones | ec5f404 (2026-02-21) | 16 MB | Apache-2.0 | **Maintained barebones fork** (linked by ModDota's Getting Started). KV3 `addoninfo.txt`, a `settings.lua` with ~80 documented switches (universal shop, same-hero, gold, XP, fog, buyback…), filters, and a `custom_net_tables.txt`. |
| `dota-data` | ModDota/dota-data | 5a6b445 (2026-04-26) | 4 MB | Apache-2.0 | **Machine-readable API**: `files/vscripts/api.json` (339 classes/globals), `enums.json`, `events.json`, Panorama `css.json`/`events.json`/`enums.json`, plus the dumper. |
| `API` | ModDota/API | 570fff4 (2023-05-15) | 4 MB | — | Older docs.moddota.com source: `dump/script_help2.lua` (8k lines, server), `cl_script_help2.lua` (client), Panorama events/CSS dumps, bot API docs. |
| `TypeScriptDeclarations` | ModDota/TypeScriptDeclarations | df7722b (2026-04-26) | 1.6 MB | MIT | `packages/dota-lua-types` (VScript typings + transformer) and `packages/panorama-types`. |
| `TypeScriptToLua` | TypeScriptToLua/TypeScriptToLua | 20dd6ca (2026-11-17) | 4.3 MB | MIT | TS → Lua transpiler (`luaTarget: "JIT"` for Dota's LuaJIT). |
| `moddota.github.io` | ModDota/moddota.github.io | 3a80903 (2026-03-28) | 55 MB | per-author | Source of moddota.com: 83 guide articles in `_articles/`. |
| `Source2Wiki` | Source2Wiki/Source2Wiki | 734f9bc (2026-11-06) | 162 MB | MIT code / CC BY-SA 4.0 content | Community Source 2 wiki (Docusaurus): content/game trees, ResourceCompiler CLI, VPK format, vmap format, VConsole, Hammer. |
| `Dota2_Workshop_MCP` | ex3lite/Dota2_Workshop_MCP | db04afc (2026-06-11) | 5.5 MB | MIT | MCP server (107 tools) for AI-assisted custom-game dev: KV edit, scaffolding, VScript/Panorama API search, VConsole2 live loop, map generation, `resourcecompiler.exe` fallback, and pattern docs distilled from 34 shipping games. Windows-focused for build/launch. |
| `dota-2-lua-abilities` | Elfansoer/dota-2-lua-abilities | e9688c6 (2024-01-17) | 37 MB | — | Hundreds of Dota hero abilities re-implemented in Lua. Drop into `game/dota_addons/` and play on the stock `dota` map, no compile needed. |
| `SpellLibrary` | Pizzalol/SpellLibrary | 6ae5100 (2017) | 9.4 MB | see LICENSE.md | Older Lua/DataDriven re-implementations of Dota spells. |
| `GameTracking-Dota2` (sparse) | SteamDatabase/GameTracking-Dota2 | 76ab894 (2026-11-21) | 33 MB | Valve content (reference only) | **Valve's own example addons** (`addon_template`, `overthrow`, `hero_demo`, `conquest`, `npx_2019`, `last_hit_trainer`, `manyplayer_example`, `tutorial_*`, `workshop_testbed`) in `game/` and `content/`. Also the base-game `npc_heroes.txt`/`npc_abilities.txt`/`items.txt`/`npc_units.txt`, core vscripts, and `DumpSource2/{commands,convars}.txt`. |
| `vpk` | ValvePython/vpk | 3ff641e (2021) | 84 KB | MIT | Python VPK read/write (`pip install vpk`). |
| `ValvePak` | SteamDatabase/ValvePak | c3add49 (2026-11-13) | 0.7 MB | MIT | .NET VPK v1/v2 reader/writer. |
| `ValveKeyValue` | SteamDatabase/ValveKeyValue | cbabd33 (2026-11-18) | 1.8 MB | MIT | .NET KV1 (text/binary) + KV3 parser/serializer. |
| `ValveResourceFormat` | ValveResourceFormat/ValveResourceFormat | 8d9f7d9 (2026-11-19) | 41 MB | MIT | **Source 2 Viewer** + `source2viewer-cli`: decompiles `_c` resources, browses VPKs, renders maps. Runs natively on Linux (AUR `source2viewer-cli`). |
| `DepotDownloader` | SteamRE/DepotDownloader | b62cf6a (2026-11-17) | 0.3 MB | GPL-2.0 | Downloads specific Steam depots/manifests. dota2-tools-linux uses it for depots 373302/373303/381450. |
| `steam` | ValvePython/steam | 26166e0 (2023) | 7.9 MB | MIT | Python Steam client, CDN, and WebAPI library. |
| `dota2-tools-linux` *(pre-existing)* | leamare/dota2-tools-linux | eaa725e (2026-10-28) | 0.7 MB | — | **Linux Workshop Tools launcher** (Proton, shared addons, VConsole terminal, builds manager, map renderer). |
| `aghs_launcher` *(pre-existing)* | xGinzx/aghs_launcher | 9a06b3b (2026-11-21) | 0.2 MB | MIT | Local addon builder + **localhost HTTP bridge (AHB/1)** for a Workshop map. Shows how to run a Workshop game as a local `dota_launch_custom_game` addon and replace server-side HTTP. |

\*Size is the working tree without `.git`. Total for `research/repos/` is about 660 MB.

> [!NOTE]
> Each clone keeps its own `.git` directory (shallow). If the top-level `dota2-arcade-linux` repo is committed, decide whether to add `research/repos/*/` to `.gitignore`, convert the clones to submodules, or strip their `.git` directories. That decision belongs to the coordinator.

**Searched but not found or not cloned:** `ark120202/dota-ts`, `ModDota/BMD-Lua-Libraries`, `DarkoniusXNG/dota-2-lua-abilities` (none exist or all are private); `ValveSoftware/source-sdk-2013` (Source 1, not relevant); `ex3lite` MCP's sibling repos. Other relevant projects mentioned in docs: [VPKEdit](https://github.com/craftablescience/VPKEdit), [CS2ResourceCompiler GUI](https://github.com/dirtkiller23/CS2ResourceCompiler), [dota-interactive-map](https://github.com/devilesk/dota-interactive-map), [D2-LRG-Metadata](https://github.com/leamare/D2-LRG-Metadata).

---

## 3. Source 2 custom-game architecture

### 3.1 Two mirrored trees: `content/` vs `game/`

From Source2Wiki *content/ and game/*, ModDota, and Valve's example addons:

```
<Steam>/steamapps/common/dota 2 beta/
├── content/dota_addons/<addon>/        # AUTHORED SOURCES — never loaded by the game
│   ├── maps/<map>.vmap                 # Hammer map source
│   ├── panorama/layout|scripts|styles/custom_game/*.xml|*.js|*.css   # UI source
│   ├── particles/*.vpcf  materials/*.vmat  models/*.vmdl  soundevents/*.vsndevts  sounds/*.wav
└── game/dota_addons/<addon>/           # RUNTIME — what the engine mounts
    ├── addoninfo.txt                   # addon manifest (KV1 or KV3)
    ├── maps/<map>.vpk                  # compiled map (self-contained VPK, built by Hammer/resourcecompiler)
    ├── panorama/**/*.vxml_c|vjs_c|vcss_c (compiled UI) ; panorama/localization? / resource/addon_<lang>.txt
    ├── particles/*.vpcf_c  materials/*.vmat_c  models/*.vmdl_c  soundevents/*.vsndevts_c
    └── scripts/
        ├── vscripts/addon_game_mode.lua   # ENTRY POINT (Precache(context), Activate())
        ├── vscripts/**.lua                # loose Lua — no compile needed
        ├── npc/npc_heroes_custom.txt  npc_units_custom.txt  npc_abilities_custom.txt
        │   npc_items_custom.txt  herolist.txt  (KV1; `#base` includes supported)
        ├── custom_net_tables.txt          # KV3 list of net-table names
        ├── custom.gameevents              # KV declaring custom game events + typed fields
        └── shops.txt, attachments.txt, ...
```

- The compiler writes `<file>.<ext>_c` from `content/...` to the mirrored path under `game/...` (Source2Wiki *Resource Compiler*).
- **Published or packed addons:** `game/dota_addons/<addon>/pak01_dir.vpk` + `addoninfo.txt`. `aghs_launcher` builds exactly these two files to make a playable local addon from a Workshop download, so the engine mounts an addon that is just a VPK.
- Workshop subscriptions live under `steamapps/workshop/content/570/<id>/` and are launched with `dota_launch_custom_game <workshop_id> <map>`.

### 3.2 `addoninfo.txt`

There are two syntaxes in the wild:

- **KV1** (Valve's `overthrow`): `"maps" "desert_duo mines_trio ..."`, `"IsPlayable" "1"`, `"EnablePickRules"`, `"PenaltiesEnabled"`, `"HeroGuidesSupported"`, and per-map blocks `{ "MaxPlayers" "10" }`. The template uses `"IsTemplate" "1"`, `"IsPlayable" "0"`.
- **KV3** (DarkoniusXNG barebones, current tools output): `TeamCount`, `maps = [ ... ]`, `map_options = [ { map = "dota", MaxPlayers = 10 } ]`, `IsPlayable`, `PenaltiesEnabled = 0`, `CheckAFKPlayers = false`, `EnablePickRules`, `MinPlayers`/`MaxPlayers`, `HideInTools`, `hero_picker = {}`.

Copies are in `research/docs/valve_example_addons/`.

### 3.3 Compilation pipeline (`resourcecompiler.exe`)

- Location: `game/bin/win64/resourcecompiler.exe`. Windows only, so use Proton or Wine on Linux.
- Usage: `resourcecompiler -i <abs path under content/...> [-r] [-f] [-game <gameinfo.gi>] [-novpk] [-v]`. Wildcards need `-r`. `-vpkincr` is now a no-op because map compiles always merge into the previous VPK (Source2Wiki).
- Hammer's **Build (F9)** runs the map compile stages (geometry, vis, lighting, navigation…) and can "Load in engine after building".
- **What needs compiling:** maps, Panorama, particles, materials, textures, models, soundevents. **What doesn't:** Lua, `scripts/npc/*.txt` KV, `addoninfo.txt`, `custom_net_tables.txt`, `custom.gameevents`, and `resource/addon_*.txt` localization. Those are read loose from `game/`.

### 3.4 VScript (Lua 5.1 / LuaJIT)

- `addon_game_mode.lua` must define `Precache(context)` (where `PrecacheResource`, `PrecacheUnitByNameSync` and similar are called) and `Activate()`, which creates the gamemode object and calls `GameRules:GetGameModeEntity()` setters. Valve's `overthrow` and the TS template's `GameMode.ts` both follow this.
- **Realms:** server (`IsServer()`) versus client. Modifiers run on both. Abilities and modifiers are classes registered through KV `"BaseClass" "ability_lua"` + `"ScriptFile"`, plus `LinkLuaModifier(name, file, LUA_MODIFIER_MOTION_*)`.
- **Ability styles:** legacy **DataDriven** KV (`ability_datadriven`, events/actions in KV) or **Lua abilities/modifiers** (current best practice). See the ModDota articles copied to `docs/moddota/`.
- Events: `ListenToGameEvent("npc_spawned", …)`, `game_rules_state_change`, and `GameRules:State_Get()` with `DOTA_GAMERULES_STATE_CUSTOM_GAME_SETUP` → `HERO_SELECTION` → `STRATEGY_TIME` → `PRE_GAME` → `GAME_IN_PROGRESS`.
- Filters: `GameMode:SetExecuteOrderFilter`, `SetDamageFilter`, `SetModifyGoldFilter`, `SetModifyExperienceFilter`, `SetItemAddedToInventoryFilter` (ModDota *using-dota-filters*).
- Hot reload: `script_reload` (server) and `cl_script_reload`. The TS template's `@reloadable` decorator keeps instances across reloads.
- API reference: `repos/dota-data/files/vscripts/api.json`. Curated subset: `docs/reference/vscripts_api_localhost_subset.md`.

### 3.5 TypeScriptToLua (TSTL) workflow

- `src/vscripts/tsconfig.json` sets `outDir: ../../game/scripts/vscripts`, `tstl.luaTarget: "JIT"`, types `@moddota/dota-lua-types/normalized`, and the transformer plugin `@moddota/dota-lua-types/transformer`.
- `npm run dev` watches both TS projects (vscripts → Lua, panorama → JS). The output is plain Lua and JS, so **TSTL runs natively on Linux (Node)**.
- **Linux caveat:** `scripts/utils.js` finds Dota with `@moddota/find-steam-app("dota 2 beta")`, which should resolve the Linux Steam library. `scripts/launch.js` hard-codes `game/bin/win64/dota2.exe -tools`. On Linux, replace it with `dota2-tools launch --addon <name>` (tools via Proton) or the native client + `+dota_launch_custom_game`.

### 3.6 Panorama UI

- Entry: `content/dota_addons/<addon>/panorama/layout/custom_game/custom_ui_manifest.xml`, which includes HUD layouts (`hud.xml`) with `<scripts>` (JS) and `<styles>` (CSS).
- JS API: `GameEvents.Subscribe`, `GameEvents.SendCustomGameEventToServer`, `CustomNetTables.GetTableValue` / `SubscribeNetTableListener`, `GameUI.SetDefaultUIEnabled(DotaDefaultUIElement_t.…, false)` to hide native HUD parts. React via `panorama-polyfill`/`react-panorama` and webpack bundling are covered in ModDota articles.
- Compiled to `_c` by the resource compiler (automatically in tools mode). Typings: `@moddota/panorama-types`. Event and CSS dumps: `repos/dota-data/files/panorama/`.

### 3.7 Server ↔ client data flow

| Mechanism | Declaration | Server (Lua) | Client (Panorama) | Notes |
|---|---|---|---|---|
| **CustomNetTables** | `scripts/custom_net_tables.txt` (KV3 `custom_net_tables = [ "game_state", … ]`) | `CustomNetTables:SetTableValue(t, key, tbl)` | `CustomNetTables.GetTableValue`, `SubscribeNetTableListener` | Persistent replicated state. A whole key is resent on change; there is a ~16 KB per-update cap, so split hot keys. |
| **Custom game events** | `scripts/custom.gameevents` (optional typing) | `CustomGameEventManager:Send_ServerToPlayer/…ToTeam/…ToAllClients`, `:RegisterListener` | `GameEvents.Subscribe`, `GameEvents.SendCustomGameEventToServer` | Fire-and-forget RPC both ways. |
| **Modifier stack count / `AddCustomTransmitterData`** | n/a | `SetStackCount` / transmitter | Read in modifier client code | ModDota *server-to-client*. |
| **Engine events** | n/a | `ListenToGameEvent` | `GameEvents.Subscribe("dota_player_gained_level", …)` | Event list: `dota-data/files/events.json`. |

### 3.8 KeyValues files (KV1 / KV3)

`npc_heroes_custom.txt` (override or define heroes, `"override_hero"`), `npc_abilities_custom.txt`, `npc_items_custom.txt`, `npc_units_custom.txt`, `herolist.txt` (which heroes are pickable), `shops.txt`, and localization `resource/addon_english.txt`. Use `#base "heroes/meepo.kv"` to split files (TS template, ModDota *combining-kv-files-using-base*). Base-game definitions for reference are in `repos/GameTracking-Dota2/game/dota/pak01_dir/scripts/npc/`. Parsers: ValveKeyValue (.NET), `vdf`/`vpk` (Python), `LoadKeyValues`/`LoadKeyValuesFromString` in Lua.

### 3.9 Bots / AI

- The **custom-game** side uses `GameMode:SetBotThinkingEnabled(true)` (default heroes on the `dota` map only), `Tutorial.AddBot(...)` (used by the TS template in tools mode), and `dota_bot_populate`. Custom AI is unit think functions (`SetContextThink`), as in the ModDota *simple-neutral-ai* article.
- The separate **Bot Scripting API** (`game/dota/scripts/vscripts/bots*`, `API/lua_bots*.md`) is the one OpenAI Five used, according to arXiv:1912.06680 App. K.

---

## 4. Linux-specific toolchain (summary)

Full detail is in `research/docs/reference/linux_workshop_tools_proton.md`.

| Task | Native Linux? | Tool |
|---|---|---|
| Write Lua / KV / TS / Panorama source | ✅ | Any editor; TSTL via Node |
| Play / test a Lua+KV-only addon | ✅ | Native `dota2` + `dota_launch_custom_game <addon> dota` |
| Compile Panorama, particles, models, materials | ❌ (Proton) | `resourcecompiler.exe` / tools mode via `dota2-tools-linux` |
| Build Hammer maps | ❌ (Proton) | Hammer via `dota2-tools-linux` (Proton Experimental; flicker workaround `PROTON_USE_WINED3D=1`) |
| Inspect or decompile VPK and `_c` | ✅ | `source2viewer-cli` (ValveResourceFormat), `vpk` (Python), ValvePak |
| Pack an addon VPK | ✅ | `vpk` (Python), ValvePak, `aghs_launcher/vpk.py` |
| Live console / reload | ✅ | `dota2-tools vconsole --terminal` (TCP 29000) or `-condebug` + tail `game/dota/console.log` |

---

## 5. Designing 100% localhost, zero-external-server, everything-unlocked Arcade maps

### 5.1 Principles

1. **Single process, listen server.** Launch with `dota_launch_custom_game <addon> <map>` from the native client, or from tools mode during development. No Valve lobby, dedicated server, or Workshop publish is required.
2. **No outbound network dependency.** Never require `CreateHTTPRequest*`; guard it with `if req then … end`. Never use `GetDedicatedServerKey*`. Bot and AI logic runs in-process, or out-of-process via the console log or VConsole.
3. **Everything unlocked at t=0.** Configure it in `Activate()`; there is no progression backend.
4. **Deterministic local content.** All heroes, items, and abilities are defined in local KV/Lua, and any Workshop content is converted once into a local addon (the aghs_launcher "prepare" pattern).
5. **Reproducible builds on Linux.** TSTL (native) → Lua; one Proton pass for compiled assets; VPK packing in Python.

### 5.2 Reference architecture

```mermaid
flowchart LR
  subgraph Dev["Linux dev box (CachyOS + Hyprland)"]
    TS["src/*.ts (TSTL)"] -->|npm run build| LUA["game/dota_addons/X/scripts/vscripts/*.lua"]
    KV["scripts/npc/*.txt (KV)"]
    PSRC["content/.../panorama/*.xml|js|css"] -->|"resourcecompiler.exe (Proton, dota2-tools-linux)"| PC["game/.../panorama/*_c"]
    VMAP["content/.../maps/*.vmap"] -->|"Hammer F9 (Proton)"| MVPK["game/.../maps/*.vpk"]
  end
  subgraph Run["Native Linux Dota 2 client (listen server)"]
    L["dota_launch_custom_game X map"] --> GM["addon_game_mode.lua Activate(): unlock-all GameRules"]
    GM <-->|"CustomNetTables / CustomGameEvents"| UI["Panorama HUD"]
    GM -->|"print framed lines (-condebug)"| LOG["game/dota/console.log"]
  end
  LOG -.optional.-> BR["local Python bridge (AHB/1-style)"]
  BR -.writes KV mailbox.-> MB["game/dota_addons/X/scripts/mailbox/*.kv"]
  MB -.LoadKeyValues.-> GM
```

### 5.3 "Unlock everything" configuration sketch (Lua)

All of these functions are in dota-data `api.json`.

```lua
function Activate()
  local GM = GameRules:GetGameModeEntity()
  GameRules:SetCustomGameSetupTimeout(0)            -- skip team-select (or -1 + FinishCustomGameSetup)
  GameRules:EnableCustomGameSetupAutoLaunch(true)
  GameRules:SetSameHeroSelectionEnabled(true)
  GameRules:SetHeroSelectionTime(30); GameRules:SetStrategyTime(0); GameRules:SetShowcaseTime(0)
  GameRules:SetPreGameTime(5)
  GameRules:SetStartingGold(99999); GameRules:SetGoldPerTick(0)
  GameRules:SetUseUniversalShopMode(true)
  GM:SetFreeCourierModeEnabled(true); GM:SetUseTurboCouriers(true)
  GM:SetCanSellAnywhere(true); GM:SetStashPurchasingDisabled(false)
  GM:SetLoseGoldOnDeath(false); GM:SetBuybackEnabled(true); GM:SetFixedRespawnTime(3)
  GM:SetSelectionGoldPenaltyEnabled(false); GM:SetPauseEnabled(true)
  -- optional: max level instantly / custom XP table
  -- GM:SetUseCustomHeroLevels(true); GM:SetCustomXPRequiredToReachNextLevel(xpTable)
  -- dev-only: SendToServerConsole("sv_cheats 1"); SendToServerConsole("dota_easybuy 1")
end
```

In KV: list every hero in `herolist.txt` (or leave the default pool), do **not** enable `EnablePickRules`, set `PenaltiesEnabled 0`, and define custom items with `"ItemCost" "0"` and `"ItemPurchasable" "1"` where needed. barebones-darkonius `settings.lua` exposes most of these as named constants (`UNIVERSAL_SHOP_MODE`, `ALLOW_SAME_HERO_SELECTION`, `NORMAL_START_GOLD`, `LOSE_GOLD_ON_DEATH`, …).

### 5.4 Optional local persistence (no server)

Use the AHB/1 pattern from `repos/aghs_launcher/PROTOCOL.md`:

- **Lua → host:** `print("[TAG] TOKEN:ID:PART/TOTAL:HEX")` frames, read from `console.log` (needs `-condebug`).
- **Host → Lua:** atomically written KV files under `scripts/<mailbox>/`, polled with `LoadKeyValues`.
- **ACK:** Lua prints an ACK line and the host deletes the files.

There is **no inbound listener and no network**. This can store unlock-free stats, saves, or settings in `~/.local/share/...` on the host. Keep tokens per session and treat the mailbox as untrusted input.

### 5.5 Local multiplayer (optional)

- LAN: `sv_lan 1`.
- Internet direct-connect: `sv_lan 0` + forward UDP 27015, then friends run `connect HOST:27015` and `jointeam good` or `customgamesetup_auto_assign_players`.
- Every client needs a **byte-identical** `game/dota_addons/<addon>` (`addoninfo.txt` + `pak01_dir.vpk`). Source: aghs_launcher README.

### 5.6 Risks & open questions

- **The HTTP-nil behavior is community-reported**, not stated in an official Valve doc we could fetch (VDC is gated). It's confirmed indirectly by aghs_launcher's fallback design. Verify with a 3-line Lua probe on first run.
- **Native-client Panorama:** confirm that compiled `panorama/*_c` loose files load in the native Linux client outside tools mode. Otherwise pack them into the addon VPK.
- **Proton version sensitivity:** dota2-tools-linux reports Proton 11.0 and 9.0 fail. Use Proton Experimental.
- **Workshop content licensing:** converting subscribed maps into local addons is for personal use only. aghs_launcher's PROVENANCE.md discusses this.
- **Patch drift:** Valve updates can rename API functions, as happened with `CreateHTTPRequest` → `CreateHTTPRequestScriptVM`. Pin dota-data and TS declarations, and re-dump with `script_help2`.

---

## 6. Collected documentation (`research/docs/`)

| Set | Files | Highlights |
|---|---|---|
| `reference/` (synthesized) | 5 | `localhost_http_and_server_restrictions.md` (key design doc), `vscripts_api_localhost_subset.md` (74 API entries), `console_commands_custom_games.md` (Valve help text from DumpSource2), `linux_workshop_tools_proton.md`, `vdc_wiki_index.md` (manual reading list) |
| `moddota/` | 31 | Getting Started; Beginner Scripting; TS intro/ability/modifier/events; Panorama+TS, React, webpack, keybindings, HUD hiding; ability/item/unit KV (75 KB ability KV reference); DataDriven events; Lua modifiers; filters; precache; item drops; neutral AI; console commands; VConsole; `#base`; GitHub setup |
| `source2wiki/` | 17 | content vs game, directory layout, Dota 2 addons, compiling maps, content mounting, decompiling, ResourceCompiler CLI, MapCompiler, VConsole, Hammer, VPK spec, asset types, vmap format |
| `community_patterns/` | 5 | Custom-game cookbook, architecture patterns, advanced engine-limit workarounds, HUD/UX patterns, native-HUD hijacking (from Dota2_Workshop_MCP) |
| `valve_example_addons/` | 7 | `addoninfo.txt` ×2, `custom_net_tables.txt`, `custom.gameevents`, `addon_game_mode.lua` ×3 |

**Blogs and guides consulted through web search (not saved, cited):** ModDota localhost launch (`dota_launch_custom_game`, `jointeam good`); Reddit and Steam threads on Proton Workshop Tools (`PROTON_USE_WINED3D=1`); Reddit and ModDota notes on `CreateHTTPRequestScriptVM` returning nil on listen servers; customgames.ru notes on `addoninfo.txt` and HTTP.

---

## 7. Literature (`research/papers/`)

Full table: `research/papers/README.md`. Metadata: `research/papers/metadata.json`.

| arXiv | Title | Relevance |
|---|---|---|
| 1912.06680 | Dota 2 with Large Scale Deep RL (OpenAI Five) | Uses Valve's Lua bot-scripting API for observation and action (App. K). Template for AI opponents or RL harnesses. |
| 1912.06721 | Long-Term Planning & Situational Awareness in OpenAI Five | Interpretability of agent plans. Background for AI design. |
| **2103.02943** | **The Dota 2 Bot Competition** | **A Workshop custom-game mod that proxies game state as JSON over HTTP POST to `localhost:8080`**: a direct precedent for local external control. HTTP behavior has since changed (§5.6), so the console-log/mailbox bridge is the modern equivalent. |
| 2412.13743 | UGC and Editors in Games: A Comprehensive Survey | Positions Dota 2 Workshop/Arcade within UGC editor taxonomies. |
| 2103.07528 | Empirical study of game modifications (Nexus Mods) | Official tooling → higher mod quality. Supports investing in templates and launchers. |
| 2201.08724 | Sequential Item Recommendation in Dota 2 (Dota-350k) | Telemetry dataset. Could seed shop or recommendation logic. |

**Takeaway from the literature:** academic work treats Dota 2 as an AI benchmark (OpenAI Five, the Bot Competition) or as a telemetry source. Only the Bot Competition paper documents a **custom-game mod as a local research harness**, and it is the closest scholarly precedent for this project's localhost-only goal. UGC and modding studies support the value of good tooling.

---

## 8. Recommendations for the rest of the swarm

1. **Scaffold from `TypeScriptAddonTemplate`** for type safety and hot reload. Borrow `settings.lua` switches from barebones-darkonius and ability implementations from `dota-2-lua-abilities`.
2. **Patch the template's `launch.js` for Linux:** native client + `+dota_launch_custom_game`, or `dota2-tools launch --addon`.
3. **Ship a "zero-compile" first milestone:** Lua + KV only, on the stock `dota` map, runnable from the native client. Add Hammer maps and Panorama after setting up `dota2-tools-linux`.
4. **Add a Lua `Net.safeRequest()` guard** plus an optional AHB/1-style local mailbox for persistence. Never depend on HTTP.
5. **Use `source2viewer-cli` and `vpk`** for CI checks: verify that the VPK contains the expected `_c` files and run a KV lint (ValveKeyValue or the Python `vdf` package).

---

## References (local paths)

- Repos: `research/repos/*` (§2)
- Docs: `research/docs/README.md`
- Papers: `research/papers/README.md`, `research/papers/metadata.json`, `research/papers/arXiv-*.pdf`
- Key sources: `repos/aghs_launcher/{README,PROTOCOL}.md`, `repos/dota2-tools-linux/README.md`, `repos/dota-data/files/vscripts/api.json`, `repos/GameTracking-Dota2/DumpSource2/{commands,convars}.txt`, `repos/Source2Wiki/docs/EngineTools/ResourceCompiler/index.mdx`, `repos/TypeScriptAddonTemplate/{package.json,scripts/*.js,src/vscripts/tsconfig.json}`
