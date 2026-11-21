# 02 — Localhost Arcade Maps & the AHB/1 Bridge: Analysis and Linux Design

**Author:** `arcade-bridge-analyst` · **Date:** 2026-11-21 · **Machine:** CachyOS (Btrfs `/home`, `compress=zstd:1`), Python 3.14.10, Dota 2 build `26825343` (native Linux, Steam Linux Runtime 3.0 "sniper")

**Scope:** I only read files and ran tests. I did not modify any Steam file, did not launch Steam or Dota, and did not decrypt any encrypted map code.

---

## 0. Executive summary

| # | Finding | Evidence |
|---|---------|----------|
| 1 | All 18 `aghs_launcher` tests pass on Python 3.14.10, including with `-W error`. The 6 Lua tests were skipped at first (`lupa` is missing) and also pass when run in a throwaway `uv` environment with `lupa`. No `__pycache__` was written to the repo (`git status` is clean). | §1 |
| 2 | **Aghanim's Labyrinth III (2483181385)**: 2,615 of 2,640 Lua files are AES-wrapped `decryptModule("<hex>")` calls. The key comes from an obfuscated local function in `encrypt.lua`, **not** from `GetDedicatedServerKey*`. So the game logic decrypts and runs on a local listen server. Only the encrypted backend HTTP calls fail locally, and that is exactly what `aghs_launcher` replaces. | §2.1 |
| 3 | **DOTA OMG 4+2 (2748923393)**: 125 Lua files are `XDecrypt("<hex>")` blobs. They are decrypted with `GetDedicatedServerKeyV2("dota_0")` as the AES-128-CBC key (`utils/decrypt.lua`). The current `addon_game_mode.lua` also contains a **`CustomServerGate`**: unless `scripts_dedicated/xiuxian_server_key.kv` exists, it swaps `Activate()` for a stub that forces Axe and shows a "custom server required" notice. Its log line says *"Arcade/localhost/official server blocked"*. **No HTTP bridge can fix this map locally.** Without the author's key the encrypted modules cannot be loaded at all. | §2.2 |
| 4 | Server-side Lua is sandboxed: it has no `io`, no sockets, and on a listen server no working HTTP (`CreateHTTPRequestScriptVM` → `nil`). AHB/1 works around this with two channels: **out** through `print()` → `-condebug` `game/dota/console.log`, and **in** through files that a host process writes inside the addon and Lua reads with `LoadKeyValues()`. | §3, §4 |
| 5 | `aghs_launcher` is Windows-only in **4 hard places**: Steam discovery (`winreg`, returns `[]` on Linux), `dota_running()` (always `False` on Linux), `host` launch (`bin/win64/dota2.exe`, not present on this install), and `.cmd` wrappers. There are also several soft issues: a hard-coded Workshop ID/map/addon, no Linux process tracking under `steam -applaunch`, a 1.9 GB streaming copy per build on Btrfs, and an all-or-nothing loopback policy. | §5 |
| 6 | **Design A** is a generic Linux "Arcade Launcher & Bridge" for any Workshop ID. It parses KV1 and KV3 `addoninfo`, builds the addon with a **reflink-aligned VPK** (near-zero copy on Btrfs), launches via `steam -applaunch 570` (sniper-aware), tracks the PID through `/proc`, and routes requests to in-process or exact-origin loopback mock backends. | §6 |
| 7 | **Design B** (`LKV/1`) is a tiny persistence/unlock pattern for **your own** maps. Everything is unlocked by default and nothing goes to a remote server. Optional save state uses the same `console.log` → host → `LoadKeyValues` loop, and the map is fully playable without the host daemon. | §7 |

---

## 1. Baseline: `aghs_launcher` test suite on Python 3.14

```text
$ cd research/repos/aghs_launcher && python3 -B -m unittest discover -s tests -v
test_bridge.FramingTests  (3)  ok      test_bridge.HTTPTests (4)  ok
test_lua.LuaAdapterTests  (6)  skipped 'Optional development dependency lupa is not installed'
test_vpk.ArchiveTests     (5)  ok
Ran 18 tests in 0.534s — OK (skipped=6)

$ python3 -B -W error -m unittest discover -s tests          # no Deprecation/Resource warnings
Ran 18 tests in 0.533s — OK (skipped=6)

$ PYTHONDONTWRITEBYTECODE=1 uv run --no-project --python 3.14 --with 'lupa>=2.6,<3' \
      python -B -m unittest discover -s tests -v              # ephemeral env, repo untouched
Ran 18 tests in 1.140s — OK          # all 6 Lua cross-language tests pass (Lua 5.1 via lupa)
```

* The tests cover framing, fragmented requests, ACK cleanup, the 4 MiB paged response, gzip/deflate, the redirect origin lock, the private-address block, VPK patch/corruption/rebuild, and settings injection. They use only synthetic data; no Dota is involved.
* `HTTPTests` reach a temporary `127.0.0.1` server only by building `DestinationPolicy(..., test_loopback=True)`. Production code never sets that flag (see §5).
* **Recommendation:** add `lupa>=2.6,<3` to our dev group. The project `pyproject.toml` already lists `lupa>=2.2`, so tighten it to `<3`, since the tests target the lupa 2.x API.

---

## 2. Installed Workshop VPK inspection (read-only, via `vpk.Archive`)

Scratch tools: `brain/.../scratch/inspect_vpk.py` and `brain/.../scratch/deob.py`. They only use `Archive.read()` plus a regex to decode `\ddd` string escapes.

| Property | 2483181385 — Aghanim's Labyrinth III | 2748923393 — DOTA OMG 4+2 |
|---|---|---|
| VPK size / version | 1,896,521,787 B, v2, self-contained (`0x7FFF`), signed (md5 50,624 B + 48 B, sig 20 B) | 1,853,887,627 B, v2, self-contained, signed (md5 49,476 B + 48 B, sig 20 B) |
| Directory tree / data offset | 1,300,140 B → data @ 1,300,168 (`% 4096 = 1736`) | 1,023,805 B → data @ 1,023,833 (`% 4096 = 3929`) |
| Entries | 29,026 (20,459 `vpcf_c`, 3,550 `vtex_c`, **2,640 `.lua`**) | 28,365 (18,823 `vpcf_c`, 5,776 `vtex_c`, **315 `.lua`**, 485 `webm`) |
| Top-level map VPKs | `aghanim3`, `ex`, `main_map`, `initial_terrain_map` | `rank`, `fun`, `mid`, `match`, `lab`, `lab_1`, `lab_yushe`, `mid_01`, `mid_02`, `muerta`, `test_map`, `viptexiao` |
| `addoninfo.txt` format | **KV3** (`<!-- kv3 encoding:text ... -->`) | **KV1** (`"AddonInfo" { ... }`) |
| `maps` / `DefaultMap` | `maps = ["ex"]`, `DefaultMap = "ex"`; `map_options`: `aghanim3` (MaxPlayers 4), `ex` (MaxPlayers 1) | `"maps" "rank fun mid"`, `DefaultMap "rank"`; each map MaxPlayers 1; `match` (10p) and `lab` commented out |
| Flags | `IsPlayable=true`, `MinPlayers 1`, `MaxPlayers 4`, `TeamCount -1`, Penalties/AFK off | `IsPlayable "1"`, Penalties/AFK off, `HeroGuidesSupported 0` |
| `publish_data.txt` | source_folder `p2`, published 2026-11-13 17:55 | source_folder `omg_publish`, published 2026-11-13 17:44 |

> [!NOTE]
> Launcher/locator impact: Aghs' playable 4-player map `aghanim3` appears **only** in `map_options`, not in `maps`. Aghs' file is KV3, and `src/arcade_linux/steam_locator.parse_vdf_kv_pairs()` (a flat KV1 regex) cannot parse it. A multi-map launcher must parse KV3 arrays and `map_options`, KV1 `"maps" "a b c"` plus per-map blocks, **and** list `maps/*.vpk` to find unlisted maps (OMG's `match`/`lab`).

### 2.1 Aghanim's Labyrinth III — script anatomy

The API search counts below come from `\ddd`-decoded Lua across the whole VPK:

| API / marker | Hits | Notes |
|---|---|---|
| `CreateHTTPRequest` / `CreateHTTPRequestScriptVM` | **0 plaintext** | The backend calls must live inside the encrypted modules. `aghs_launcher` hooks both names globally, so it does not need to see them. |
| `GetDedicatedServerKey*`, `IsDedicatedServer`, `scripts_dedicated` | **0** | Decryption does **not** depend on Valve's dedicated-server secret. |
| `decryptModule(` | **2,615 files** | Every ability, modifier, AI, etc. looks like `return (function(...) return ... end)(decryptModule("24f8…"))` |
| `encrypt.lua` (`pcall(require,"encrypt")`) | 1 | Defines AES (pure Lua with `bit.*`), `_G.decrypt`, `_G.decryptModule` (`loadstring(decrypt(hex), "@encrypted-module")` + `setfenv`), plus `decryptToken`/`decryptModuleToken`. The token variants assert `IsServer()` and are currently **unused (0 calls)**. |
| `IsInToolsMode` | 2 | Both in `addon_game_mode.lua`, choosing the owner of a `CreateModifierThinker` dummy |
| `SendToServerConsole` | 3 | `dota_combine_model(s) 1`, `dota_max_physical_items_purchase_limit 9999` |
| `LoadKeyValues` | 0 in Lua | Two mentions, both in `scripts/npc/kv_js_config.txt` |
| Progression/monetization data | many | `game_config/game_shop_item.kv` (premium, battlepass), `season_blessing_config.kv`, `privilege_comfig.kv`, `item_player_artifact.kv` (Unlock/BattlePass), `store_item_config.kv` |

`addon_game_mode.lua` is obfuscated: identifiers are renamed to `_OIOOlOl…` and strings are written as `"\101\110…"`. Decoded, it `require`s `internal/aeslua`, `internal/decrypt`, `internal/keyvalues`, `internal/General/json`, `internal/funcs/main`, etc. Its `Activate()` sets console vars and garbage-collection thinkers. **Conclusion:** the gameplay code is self-decrypting and runs on a listen server. Profile, season, artifact and shop state come from an HTTP backend. That backend is unreachable locally because `CreateHTTPRequestScriptVM` returns `nil` (§3). `aghs_launcher`'s HTTP proxy restores exactly that piece.

### 2.2 DOTA OMG 4+2 — script anatomy

| API / marker | Hits | Notes |
|---|---|---|
| `GetDedicatedServerKeyV2("dota_0")` | 1 (`utils/decrypt.lua`) | Used as the **AES-128-CBC key** for `_G.XDecrypt(hex) → loadstring(plain)(...)` |
| `XDecrypt(` | **125 files** | `game_mode.lua`, `global/*`, `loadkv.lua`, `modules/achievement/*`, `scripts/tests/*`, … |
| `CreateHTTPRequest*` | 0 plaintext | Any HTTP calls are inside `XDecrypt` blobs |
| `scripts_dedicated/*.kv` via `LoadKeyValues` | 9 | `xiuxian_server_key.kv` (key), `match_config.kv` (match ID + Steam ID roster), `party_steamids.kv`, `abandon_players.kv` |
| `Script_GetMatchID` override | 1 | Replaced from `match_config.kv` when the key file is present |
| `GetSteamAccountID` | 13 | Roster/auth checks in `utils/match_config.lua`; `GetSteamAccountID` monkey-patched in `extends/playerextends.lua` |
| `IsInToolsMode` | 24 | Tools-mode defaults: `match_config.lua` returns `{status="tools_mode"}` and `_useDefault = config == nil and IsInToolsMode()` |
| `https?://` | 45 | All in comments/library headers (TSTL/lualib, aeslua), not live endpoints |

The beginning of `addon_game_mode.lua`, paraphrased from the decoded plaintext:

```lua
_G.__CUSTOM_SERVER_KEY_OK = false
local config = LoadKeyValues("scripts_dedicated/xiuxian_server_key.kv")
if type(config) == "table" then            -- override all 3 GetDedicatedServerKey* with the file's key
    ... _G.__CUSTOM_SERVER_KEY_OK = true
else
    print("[LocalServerKey] Local key file missing — Arcade/localhost/official server blocked")
end
...
if not _G.__CUSTOM_SERVER_KEY_OK then       -- "CustomServerGate"
    function Activate()  -- zero all timers, force npc_dota_hero_axe, auto-finish setup,
        ...              -- DynamicHud_Create(custom_loading_screen) + send "s2c_custom_server_required"
    end
    function Precache(context) end
else
    -- real TypeScriptToLua game: require("game_mode") → XDecrypt(...)
end
```

**Conclusion:** this build of OMG 4+2 is intentionally unplayable anywhere except the author's own (Linux) dedicated servers, which supply `scripts_dedicated/xiuxian_server_key.kv`. A local player can create that file, but the gate check passes only on file existence. `XDecrypt` would then use the wrong key and every encrypted module would fail in `aeslua.decrypt`/`loadstring`. Getting the real key means extracting a secret the author deliberately withholds. We **will not** do that, and the report recommends no workaround. On localhost, the best possible outcome is the gate's own "custom server required" screen.

---

## 3. Why subscribed Arcade maps fail on localhost today

Locally hosted means `dota_launch_custom_game <addon> <map>` on a listen server, from Workshop Tools or the console.

```mermaid
flowchart TD
    A["Map server Lua starts (listen server)"] --> B{"Needs backend?"}
    B -- no --> OK["Plays normally"]
    B -- yes --> C["CreateHTTPRequestScriptVM(...)"]
    C -->|"Valve dedicated server"| D["Real HTTP; auth via GetDedicatedServerKeyV2/V3"]
    C -->|"listen server / local"| E["returns nil → map errors or stalls at loading"]
    A --> F{"Code encrypted with GetDedicatedServerKey*?"}
    F -- yes --> G["Wrong key locally → loadstring fails → map dead (OMG)"]
    F -- "no (self-keyed)" --> B
    A --> H{"Relies on match ID / lobby / GC?"}
    H -- yes --> I["Script_GetMatchID()=0, no lobby data → backend rejects"]
```

1. **The VScript HTTP lock.** Valve made `CreateHTTPRequestScriptVM` work only for custom games running on Valve's dedicated servers, so Workshop maps cannot be used as general network clients from players' machines. On a local listen server it returns `nil`, and the legacy `CreateHTTPRequest` is gone or unusable. A map whose loading flow waits on a profile/unlock fetch either throws on `nil:Send` or waits forever. `aghs_launcher` relies on exactly this behavior: its factory calls the native function first and falls back only when the result is `nil` (`http_bridge.lua` L222-235).
2. **Dedicated server keys.** On Valve's servers, `GetDedicatedServerKey(V2/V3)(version)` returns a per-custom-game secret. Map authors use it to authenticate to their backend, and some (OMG) use it to **decrypt their own code**. Locally the function does not return the production secret, so backends reject the request and key-encrypted code cannot be decrypted.
3. **Game Coordinator / Arcade lobby context.** Arcade lobbies are created by the GC, which provides a match ID, the lobby roster, party data and custom-game entitlements. Hosting from the console skips all of that. `GameRules:Script_GetMatchID()` is 0, and maps that key saves or anti-cheat on match ID refuse to work. OMG goes further and requires a `scripts_dedicated/match_config.kv` roster.
4. **Author-imposed gates.** OMG's `CustomServerGate` blocks Valve's Arcade servers *and* localhost by design (§2.2).
5. **Engine/tooling issues.** Linux has no native Workshop Tools (`bin/win64` on this install has only `dota.signatures`, `qt5_plugins`, `subtools`, `system.signatures` and `steam_appid.txt`; there is **no `dota2.exe`**). Launch arguments must reach a client that Steam starts inside the sniper container (§5.3).

---

## 4. How AHB/1 works around it

### 4.1 Build step (`prepare`)

`launcher.patch_files()` and `vpk.Archive.write_patched()` produce `game/dota_addons/aghs_public/pak01_dir.vpk`:

* The original `scripts/vscripts/addon_game_mode.lua` is renamed to `scripts/vscripts/ahb_workshop.lua`.
* The new `addon_game_mode.lua` is `lua/entry.lua`: `require('ahb_bridge').install()`, then `require('ahb_workshop')`, then it wraps the map's `Activate` to call `attach()`/`probe()`.
* `scripts/vscripts/ahb_bridge.lua` is `lua/http_bridge.lua`.
* Every other entry keeps its original CRC, offset and length. The data section is copied byte for byte, and the three new files are appended. The md5/signature sections are dropped (header `0,0,0`), which is fine for an unsigned local addon.
* `addoninfo.txt` is copied loose, and `.ahb-owner.json` records the input hashes so unchanged inputs are not rebuilt.

### 4.2 Runtime protocol

```mermaid
sequenceDiagram
    participant L as "Map Lua (listen server)"
    participant C as "game/dota/console.log (-condebug)"
    participant P as "Python bridge (host)"
    participant M as "addon/scripts/ahb_TOKEN/*.kv"
    participant N as "Internet backend"
    P->>M: write scripts/aghs_http_bridge.txt {token, probe}
    L->>M: LoadKeyValues config → install hooks on CreateHTTPRequest(ScriptVM)
    L->>C: print "[AGHS_HTTP_REQUEST] TOKEN:qBOOT_SEQ:i/n:HEX(≤768)"
    P->>C: tail (inode/size aware), reassemble, Request.decode
    P->>N: fetch() — DNS-pinned, public-IP-only, same-origin redirects ≤3
    P->>M: atomic write REQUEST_ID_PAGE.kv (64×384 B hex chunks) + REQUEST_ID.kv, then index.kv done[id]=1
    L->>M: every 50 ms (SetContextThink) LoadKeyValues index.kv → pages → validate → callback(StatusCode, Body, Headers)
    L->>C: print "[AGHS_HTTP_ACK] TOKEN:REQUEST_ID"
    P->>M: delete files, drop index entry
```

**Key properties and limits** (from `PROTOCOL.md`, `bridge.py` and `http_bridge.lua`):

| Aspect | Value |
|---|---|
| Out-channel | `print_Engine or print` → console.log. One frame carries 768 hex chars (384 bytes). Requests are ≤1 MiB, so up to 2,731 log lines each. |
| In-channel | `LoadKeyValues` of files the bridge writes into the addon search path. Responses are ≤4 MiB body, chunked into 384-byte pieces, 64 per page, at most 11,264 chunks / 176 pages. |
| Session isolation | A random 32-hex token per bridge run, plus a boot id `q<µs-hex>_<seq>` per Lua VM, and a dedup cache of 4,096 recently seen IDs. |
| Concurrency | ≤16 requests waiting in Lua, ≤16 active Python workers (thread pool of 4), ≤32 unacknowledged responses, ≤16 partial requests (120 s TTL). |
| Security | `DestinationPolicy` resolves DNS **once**, rejects any non-global IP (`is_global`, IPv4-mapped), pins the socket to the resolved IP (`_PinnedHTTP(S)`), allows optional exact-origin allowlists, never retries, and turns errors into a generic `request_failed`. |
| Failure semantics | Timeouts produce `{StatusCode=0, Error='timeout'}`. Corrupt pages produce `invalid_response`. Each callback runs at most once, inside `pcall`. |
| Dedicated server | `install()` returns `false` if `IsDedicatedServer()`, so on Valve's servers the native API is used untouched. |

**Why it works:** the protocol needs no sockets and no native code inside Dota. It uses only two capabilities every listen server has: writing to the console log and reading KeyValues files from the addon. Because both are plain files, it also works across the **pressure-vessel (sniper) container** boundary. `/home` is shared into the container, so the game and the host-side bridge see the same `game/dota/console.log` and `game/dota_addons/...` paths.

**Costs/caveats:**

* Each response costs three hex expansions (Python hex, then KV text, then Lua `hex_to_bytes` building a table of characters). It also re-reads `index.kv` every 50 ms while requests are pending. This is fine for JSON profile calls but not for megabytes per second.
* The protocol depends on `-condebug` line flushing and on `LoadKeyValues` not caching file contents. Both are proven on Windows by VG, but **not yet verified on Linux** (§8).
* `Mailbox` never deletes the `scripts/ahb_<token>/` directory at shutdown, so old session folders pile up after crashes. A fix should be added (§6.6).

---

## 5. Windows-only assumptions audit (`aghs_launcher`)

| # | Location | Assumption | Linux behavior today | Fix in Design A |
|---|---|---|---|---|
| W1 | `launcher.py` L26-47 `steam_libraries()` | `os.name == 'nt'`: `winreg` (`HKCU\Software\Valve\Steam`), `%ProgramFiles(x86)%\Steam` | Returns `[]`, so `locate_game()` raises *"Dota was not found"* unless `--game-dir` is given | Reuse `src/arcade_linux/steam_locator.steam_roots()` (`$STEAM_DIR`, `~/.local/share/Steam`, `~/.steam/{steam,root}`, Flatpak `~/.var/app/com.valvesoftware.Steam/...`) plus `libraryfolders.vdf`. The `.replace('\\\\','\\')` unescape is harmless on POSIX paths. |
| W2 | `launcher.py` L105-112 `dota_running()` | `tasklist /FI "IMAGENAME eq dota2.exe"` with `CREATE_NO_WINDOW` | Always `False`, so the guard against rebuilding a VPK that Dota has open does nothing | Scan `/proc/*/comm == "dota2"` and `/proc/*/cmdline` for `.../linuxsteamrt64/dota2` (also catches the copy inside the sniper container, which shares the PID namespace). Also check Proton `dota2.exe` when Windows tools are running. |
| W3 | `launcher.py` L203-210 `serve(launch=True)` | `game/bin/win64/dota2.exe -steam ...` via `Popen` | Raises *"Windows Dota executable not found"* (no `dota2.exe` here) | Launch strategies (§6.3): `steam -applaunch 570 <args>` (default), `steam steam://run/570//<args>/`, or expert mode running `dota.sh` directly. |
| W4 | `launcher.py` L214 `while child is None or child.poll() is None` | The launcher is Dota's parent process | Through Steam, Dota is a grandchild of `steam-launch-wrapper → reaper → _v2-entry-point → dota.sh → dota2` (confirmed in `~/.local/share/Steam/logs/`), so `poll()` is meaningless | PID discovery via `/proc` after launch, with a grace period; the loop exits when the `dota2` PID disappears. |
| W5 | `Host Aghs.cmd`, `Prepare.cmd`, README (Windows Firewall, `python`) | cmd.exe wrappers, CRLF files | Not runnable | `arcade` CLI entry point (already in `pyproject.toml`), plus optional `.desktop` files. Note **all repo files use CRLF**. Keep Lua as is (CRLF is fine), but any shell scripts we write must be LF. |
| W6 | `bridge.py` L141-160 `DestinationPolicy` | Loopback/private destinations always blocked unless `test_loopback=True`, and only tests set it | A local mock backend on `127.0.0.1` is impossible | Exact-origin **loopback allowlist** (`http://127.0.0.1:8765` only) plus an **in-process router** that needs no socket at all (§6.5). Keep blanket private-IP blocking for real network traffic. |
| W7 | `launcher.py` L20-21 `DEFAULTS` | One map: `2483181385` / `aghanim3` / `aghs_public`; owner `project='aghs-launcher-public'` | Not generic | Per-Workshop-ID profiles; addon name `arcade_<wid>` (validated `[A-Za-z][A-Za-z0-9_]{0,63}`). |
| W8 | `vpk.py` L95-136 `write_patched()` | Streams the whole data section (≈1.9 GB) through Python in 8 MiB blocks, hashing as it goes | Works, but costs 1.9 GB of writes and roughly 1.9 GB of extra Btrfs space per profile, on every Workshop update. The new data offset (`28 + len(tree)`) has a different 4 KiB residue from the source's (1736 / 3929), so even `cp --reflink` style sharing is impossible. | **Reflink-aligned build** (§6.4): pad the directory tree so `new_data_off ≡ old_data_off (mod 4096)`, then use `FICLONERANGE`/`copy_file_range` for the data section. The "copy" becomes O(metadata). |
| W9 | `bridge.py` L259-272 `atomic_bytes()` | Retries `PermissionError` on `os.replace`, a Windows sharing-violation workaround | Harmless on Linux. `os.replace` is atomic within the same directory. | Keep. Optionally `fsync` the file and directory for save data (Design B). |
| W10 | `launcher.py` L115-147 `AddonLock` | Has a `msvcrt` branch and an `fcntl.flock` branch | **Already portable** | Keep. |
| W11 | `launcher.py` L207 `+sv_lan 0`, `-port 27015`, README "forward UDP 27015" | Internet hosting is the default | Not needed for pure localhost play | Default `sv_lan 1` for solo/LAN profiles; make `sv_lan 0` + port opt-in. |
| W12 | `bridge.py` L423 `LogReader` | Uses `(st_dev, st_ino)` to detect rotation | **Works** on Btrfs, which has stable inode numbers per subvolume | Keep. Add a check that `-condebug` actually created the file, and tell the user to pass `-condebug` if it is missing. |

The Python-version items need no changes. The code uses `from __future__ import annotations`, the walrus operator and `dataclass`, and has no 3.14 deprecations (`-W error` passes).

---

## 6. Design A — Linux-native multi-map Arcade Launcher & Bridge

### 6.1 Goals and non-goals

* **Goals:** support any subscribed Workshop ID and any map in it, Linux-native Dota (sniper), no root, and no modification of Steam-managed files. Builds should be zero-copy on Btrfs. The bridge must be safe by default: public internet only, or an explicit mock backend.
* **Non-goals:** we will not decrypt, re-key or extract secrets from protected maps (OMG), and we will not fake Valve GC/lobby state.

### 6.2 Module layout (proposal for `src/arcade_linux/`)

```text
src/arcade_linux/
  steam_locator.py   (exists)  + is_dota_running() via /proc, Flatpak paths
  addoninfo.py       NEW  KV1 + KV3 parser → AddonInfo(maps, map_options, max_players, default_map)
  vpk_build.py       NEW  wraps vendored vpk.Archive; reflink-aligned write_patched_aligned()
  profiles.py        NEW  per-workshop profile TOML/JSON (see 6.6)
  launch.py          NEW  steam -applaunch / steam:// / direct dota.sh strategies + PID tracking
  bridge/            NEW  vendored AHB/1 (bridge.py, lua/) + router.py (mock backends)
  backends/          NEW  user-authored in-process mock handlers (own maps first)
  lkv/               NEW  Design B: lkv_store.lua + host daemon
  cli.py             NEW  `arcade list|inspect|prepare|host|bridge|clean`
```

AHB/1 itself should be vendored without changes to the wire protocol, so behavior stays identical to the tested Windows build. Only `launcher.py`'s responsibilities are rewritten.

### 6.3 Launch strategy

The observed Steam launch chain on this machine (`logs/*.txt`, 2026-11-19/20) is:

```text
steam-launch-wrapper -- reaper SteamLaunch AppId=570 -- SteamLinuxRuntime_sniper/_v2-entry-point
  --verb=waitforexitandrun -- ".../dota 2 beta/game/dota.sh" <user LaunchOptions> <args>
```

The user's LaunchOptions are `LD_PRELOAD="" %command% -novid -language schinese`.

| Strategy | Command | Pros | Cons |
|---|---|---|---|
| **S1 (default)** | `steam -applaunch 570 -console -condebug +sv_lan 1 +customgamesetup_enable_auto_launch 0 +dota_launch_custom_game arcade_<wid> <map>` | Honors the sniper runtime, user LaunchOptions, the overlay and the Steam auth ticket | Not our child, so the PID is tracked via `/proc`. If Steam is already running, the arguments are forwarded to the running Steam. |
| S2 | `xdg-open "steam://run/570//-console -condebug +dota_launch_custom_game ...//"` | Works from Hyprland keybinds and `.desktop` files | URL quoting; some Steam versions show a "launch with arguments?" prompt |
| S3 (expert) | `SteamLinuxRuntime_sniper/_v2-entry-point --verb=waitforexitandrun -- "$GAME/dota.sh" <args>` with `SteamAppId=570` | Real child process, so `poll()` works | Bypasses reaper/overlay. Steam must already be running. Fragile across runtime updates. |
| Proton/tools | Only for Windows Workshop Tools (`dota2.exe -tools`) via the `hyprland-tools-auditor` stack | Hammer, compile and `-tools` give `IsInToolsMode()=true` | Separate build (report 03). Never mix with native files while Dota runs. |

**Sequence for `arcade host <wid> [--map M]`:**

1. Refuse to continue if `is_dota_running()`.
2. Run `prepare`.
3. Start the bridge (token, mailbox, `LogReader` at EOF).
4. Launch with S1.
5. Wait up to 120 s for a `dota2` PID.
6. Serve until that PID exits.
7. Clean up the mailbox and old `scripts/ahb_*` folders.

Joining clients only need the same `addoninfo.txt` + `pak01_dir.vpk`. Because builds are deterministic, the build IDs match.

**Hyprland note:** `dota.sh` forces `SDL_VIDEO_DRIVER=x11` (XWayland) unless it is already set. For the launcher, leave it unset. Wayland-native SDL3 is opt-in and belongs to report 03.

### 6.4 Zero-copy VPK build on Btrfs (reflink-aligned)

The source data section starts at `28 + T_old`. The output data section starts at `28 + T_new`. Entry offsets are relative to the data section, so the data bytes are identical and only their **file offset** shifts. Btrfs can share extents (`FICLONERANGE`, or `copy_file_range`, which tries `remap_file_range` first on the same filesystem) **only for 4 KiB-aligned file offsets**. The trick is to make both offsets share the same residue:

```python
# Pad entry with exact preload size so (28 + T_new) % 4096 == (28 + T_old) % 4096
PAD = 'scripts/vscripts/.arcade_pad'   # zero-length file whose bytes live in the directory preload
def aligned_tree(entries, old_tree_len):
    base = directory(entries | {PAD: Entry(crc32(b''), 0x7FFF, 0, 0, b'')})
    need = (old_tree_len - len(base)) % 4096          # bytes to add
    pre = b'\0' * need                                # 0 ≤ need ≤ 4095 < 65535 (preload limit)
    entries[PAD] = Entry(zlib.crc32(pre), 0x7FFF, 0, 0, pre)
    tree = directory(entries); assert (len(tree) - old_tree_len) % 4096 == 0
    return tree

# Build: A = old_off - r, B = new_off - r, where r = old_off % 4096 (both block-aligned)
# 1. dst = open(tmp); FICLONERANGE(src, src_offset=A, length=0 /*to EOF*/, dest_offset=B)
# 2. ftruncate(dst, new_off + data_size)          # drop cloned md5/signature trailer
# 3. pwrite(dst, header + tree, 0)                 # CoW only the first partial block
# 4. append replacement files at new_off + data_size; fsync; verify; os.replace(tmp, target)
# Fallback (EXDEV/EOPNOTSUPP/EINVAL, ext4, other FS): existing streaming copy.
```

* The cost becomes a few MiB of writes (header, tree and the first block) instead of 1.9 GB. Extra disk space is around 1 MiB per profile.
* Steam updates (new inode or modified extents) never affect the clone, because CoW keeps the snapshot of the bytes taken at build time. The `(size, mtime_ns)` check before and after the build stays in place.
* The verification step must not fully re-hash 1.9 GB. Re-parse the directory, check the patched entries, and compare the `tree_hash` of the original entries.
* The pad file is a legal VPK entry: length 0, data stored in the preload, valid CRC. It needs a live test in Dota, but preload entries are standard VPK v2. Until then, ship it behind a `--reflink` flag and fall back automatically.
* **Alternative to evaluate (unverified):** a loose-file overlay, where `game/dota_addons/arcade_<wid>/pak01_dir.vpk` is a *symlink* to the Workshop VPK and loose `scripts/vscripts/addon_game_mode.lua`, `ahb_workshop.lua` and `ahb_bridge.lua` sit beside it. This only works if Source 2 gives loose addon files precedence over the addon's `pak01`. Also, `ahb_workshop.lua` must be **extracted** from the VPK, because it shadows the original filename. This needs one test launch; reflink is the safe default.

### 6.5 Mock / local backend routing

Bridge dispatch becomes: `Request → Router → {InProcess handler | Pinned public fetch | Exact loopback origin}`.

```toml
# ~/.config/arcade-linux/profiles/<wid>.toml
[profile]
workshop_id = "1234567890"
addon_name  = "arcade_1234567890"
map         = "main"
sv_lan      = 1

[[route]]                       # in-process: no socket, no DestinationPolicy needed
origin  = "https://api.example-map.dev"
handler = "backends.mymap:handle"    # def handle(req: Request) -> Response

[[route]]                       # optional external mock you run yourself
origin  = "https://stats.example-map.dev"
rewrite = "http://127.0.0.1:8765"    # allowed loopback origin is exactly this one

[network]
allow_public = false            # offline profile: unrouted requests → Response(error='offline')
```

* `DestinationPolicy` gets `allowed_loopback: set[(scheme, host, port)]` instead of the blanket `test_loopback`. DNS pinning and the redirect origin lock stay unchanged. Rewrites can only point at `127.0.0.1`/`::1` on a port listed in the profile.
* **Record mode** (`--record`) logs the method, origin, path and body *shape* for unrouted requests, redacting values, into `~/.local/state/arcade-linux/<wid>/requests.jsonl`. This is how an author learns what their own map (or a TSTL template) calls.
* The in-process handler runs inside the bridge's thread pool and returns a `Response`, so mocks reuse the same mailbox, paging and ACK path. AHB/1 is untouched.
* No inbound listening is needed for in-process routes. A loopback mock server must bind `127.0.0.1` only.

> [!WARNING]
> **Scope of "offline unlocks".** The router is meant for (1) your **own** maps, and (2) letting a third-party map's *gameplay* proceed offline: empty profile, default season, no-op saves. Writing handlers that pretend a third-party map's **paid/premium entitlements** are owned (Aghs III ships `game_shop_item.kv` with premium/battlepass items) circumvents that creator's monetization and likely breaches the Steam Workshop/subscriber terms. We should not ship such profiles. Third-party backends are also unknown without decrypting their code, which we will not do. A map like OMG, which encrypts its logic with the dedicated server key, cannot be helped at all.

### 6.6 Housekeeping fixes over upstream

* Remove stale `scripts/ahb_*/` directories at startup and shutdown, and the `aghs_http_bridge.txt` config, so a crashed session's token cannot be reused.
* Use a lock per Workshop ID (`AddonLock` is already portable), and store the owner manifest as `{"project":"arcade-linux","workshop_id":…}`.
* Check that `console.log` grows within 30 s of the Dota PID appearing. Otherwise warn that `-condebug` was dropped (for example because LaunchOptions lack `%command%`).
* `arcade inspect <wid>` prints the addoninfo maps, map VPKs, and red flags found by a static scan: plaintext `GetDedicatedServerKey*` used as an AES key, `scripts_dedicated/` gates, `XDecrypt`/`decryptModule` wrappers. The user gets a verdict ("bridge can help" / "blocked by design") **before** building 1.9 GB of anything.

---

## 7. Design B — `LKV/1` localhost persistence & unlock pattern for your own maps

**Principles:**

1. **Unlocked by default.** There is no entitlement code path at all: `UNLOCK_ALL = true` and every cosmetic, hero and level is available.
2. **Zero remote servers.** The map never calls `CreateHTTPRequestScriptVM`.
3. **Persistence is optional.** Without the host daemon the map is 100% playable and state lives only for the match.
4. **Same proven transport** as AHB/1: console.log out, `LoadKeyValues` in. It needs no Python inside Dota and works in Workshop Tools (`-tools`), native Linux Dota and the sniper container.

### 7.1 Files

```text
game/dota_addons/<my_addon>/
  scripts/vscripts/lkv_store.lua          -- shipped with the map
  scripts/lkv/session.kv                  -- written by daemon at start: { token, enabled }
  scripts/lkv/<slot>.kv                   -- persisted state, written by daemon (KeyValues)
content/dota_addons/<my_addon>/.gitignore -- ignore scripts/lkv/ ; never publish it
```

The `scripts/lkv/` folder must be excluded from Workshop uploads; the Workshop Tools upload `game/dota_addons/<addon>`. Make `arcade publish-check` fail if it exists.

### 7.2 Lua side (≈60 lines, sketch)

```lua
-- lkv_store.lua — LKV/1: local-only persistence. SPDX: MIT
local Store = { UNLOCK_ALL = true, cache = {}, enabled = false }
local out = print_Engine or print

function Store.init()
    local s = LoadKeyValues('scripts/lkv/session.kv')          -- nil when daemon absent
    Store.enabled = type(s) == 'table' and type(s.token) == 'string' and #s.token == 32
    Store.token = Store.enabled and s.token or nil
end

function Store.load(slot, defaults)                             -- slot: "p<SteamAccountID>" or "settings"
    assert(slot:match('^[%w_]+$'))
    local kv = LoadKeyValues('scripts/lkv/' .. slot .. '.kv')
    local data = (type(kv) == 'table' and kv.data) or {}
    for k, v in pairs(defaults or {}) do if data[k] == nil then data[k] = v end end
    Store.cache[slot] = data
    return data                                                 -- always works, daemon or not
end

local function hex(s) return (s:gsub('.', function(c) return string.format('%02x', c:byte()) end)) end
local function kv_encode(t)                                     -- flat string/number table → "k\31v\30..."
    local parts = {}
    for k, v in pairs(t) do parts[#parts + 1] = tostring(k) .. '\31' .. tostring(v) end
    table.sort(parts); return table.concat(parts, '\30')
end

function Store.save(slot)                                       -- best effort, idempotent (full snapshot)
    if not Store.enabled then return false end
    local wire = hex(kv_encode(Store.cache[slot] or {}))
    if #wire > 131072 then return false end                     -- 64 KiB state cap
    Store.seq = (Store.seq or 0) + 1
    local n = math.ceil(#wire / 768)
    for i = 1, math.max(n, 1) do
        out(string.format('[LKV_SAVE] %s:%s:%x:%d/%d:%s', Store.token, slot, Store.seq, i, n,
            wire:sub((i - 1) * 768 + 1, i * 768)))
    end
    return true
end
return Store
```

**Usage in your game mode:**

* In `Activate()`: `Store.init()`, then for each player `Store.load('p' .. PlayerResource:GetSteamAccountID(id), {best_wave = 0})`.
* Publish the result to Panorama with `CustomNetTables:SetTableValue('lkv', slot, data)`.
* Call `Store.save(slot)` at checkpoints and in `DOTA_GAMERULES_STATE_POST_GAME`.
* Leaderboards are just one more slot (`"leaderboard"`) that the host keeps sorted.

### 7.3 Host daemon (`arcade lkv serve <addon>`)

* At start it writes `scripts/lkv/session.kv` with a fresh token. It tails `console.log` with the same `LogReader` and reassembles `[LKV_SAVE]` frames per `(slot, seq)`.
* It validates each snapshot: 64 KiB cap, flat keys matching `[A-Za-z0-9_./-]+`, values without `"`/`\`/control characters (the same rules as `bridge.keyvalues()`). It keeps only the highest `seq` per slot.
* It writes `scripts/lkv/<slot>.kv` atomically (`atomic_bytes` + `fsync`) and a copy to `~/.local/share/arcade-linux/saves/<addon>/<slot>.kv` with 5 rotating backups. This guards against a Workshop Tools "clean" or an addon reinstall.
* The out-channel needs no ACK, because every save is a full, idempotent snapshot. The next match reads the new file through `LoadKeyValues`.
* On stop it removes `session.kv`, so a later match without the daemon runs in pure in-match mode.
* Multiplayer: on a listen server only the host machine stores state. Joining players' slots are keyed by their account ID. This is fine for co-op progression with friends, and no trust model is needed because nothing is competitive or monetized.

### 7.4 Even simpler tiers

| Tier | Mechanism | When |
|---|---|---|
| 0 | Pure in-match state; `UNLOCK_ALL`; difficulty and options from the `map_options`/`map` name and the custom game setup UI | Default for every new map |
| 1 | Read-only settings: hand-edited `scripts/lkv/settings.kv`, loaded with `LoadKeyValues` (no daemon) | Personal tuning and cheats-on toggles |
| 2 | LKV/1 daemon (above) | Saves, unlock history, local leaderboards |
| 3 | AHB/1 + in-process router (§6.5) | Prototyping code written for a future online backend; the same Lua runs offline today |

---

## 8. Verification plan (needs one live Dota session; not done here)

| # | Question | Test | Expected / fallback |
|---|---|---|---|
| V1 | Does `-condebug` on native Linux write `game/dota/console.log` with line-level flushing? | `arcade host` with `--probe` (AHB/1 robots.txt probe) | `[AGHS_HTTP_PROBE] status=200`. If buffered: add `+con_logfile`-style alternatives or poll at a lower rate. |
| V2 | Does `LoadKeyValues` re-read changed files (no cache) on Linux? | Probe round-trip, then a second request | Callback fires. If it caches: unique file name per request is already the design; `index.kv` would need to rotate names. |
| V3 | Are `-console -condebug +dota_launch_custom_game` honored through `steam -applaunch` with the user's `%command%` LaunchOptions? | Check `cmdline` of the `dota2` PID | Arguments present. Otherwise use S2/S3. |
| V4 | Does a reflink-aligned VPK with a preload pad entry load? | `filefrag -v` shows shared extents; the map loads | Otherwise use a streaming build. |
| V5 | Do loose addon files override `pak01_dir.vpk`? | Overlay experiment (§6.4) | Optional optimization only. |
| V6 | `CreateHTTPRequestScriptVM` returns `nil` on a native Linux listen server | Probe log shows the bridge path was used | Confirms the §3 premise on this build. |

---

## 9. Recommendations (priority order)

1. **P0:** Vendor AHB/1 unchanged, and port `launcher.py` to `arcade_linux` with fixes W1-W4, W7 and W11. Default profile: Aghs III, `aghanim3`, `sv_lan 1`.
2. **P0:** Add `addoninfo.py` (KV1 + KV3 + `maps/*.vpk` discovery) and the `arcade inspect` red-flag scan. Mark OMG 4+2 as **"blocked by author (dedicated-key-encrypted code + CustomServerGate)"**.
3. **P1:** Reflink-aligned `vpk_build` with automatic fallback, plus the stale-mailbox cleanup.
4. **P1:** LKV/1 (`lkv_store.lua` + daemon) as the template default for the user's own maps, alongside the TypeScriptAddonTemplate/barebones scaffolds from report 01.
5. **P2:** Router with in-process handlers, exact-origin loopback, and record mode, documented with the entitlement-scope warning in §6.5.
6. **P2:** `lupa>=2.6,<3` in dev dependencies, CI running upstream's 18 tests plus new Linux tests (`/proc` detection, KV3 parser, aligned tree math using a synthetic VPK on a tmpfs/Btrfs loop mount).
