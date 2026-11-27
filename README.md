# dota2-arcade-linux

CachyOS + Hyprland + NVIDIA/AMD toolkit and custom Dota 2 Arcade studio:
1. **Proton `dx11` (`DXVK`) Primary Baseline + Self-Healing Headless Workshop Tools + Native Linux Fallback** — launches `win64/dota2.exe` (`-dx11` $\rightarrow$ DXVK) or native Linux Dota 2 alongside headless Proton `resourcecompiler.exe` and `dmxconvert.exe` (`./arcade tools update` auto-dispatches & verifies Steam Console `download_depot 570 381450` + Proton `800 MB` Btrfs `FICLONE` fast-path, `0` GUI/third-party Python deps).
2. **Pure-Stdlib Localhost Arcade Launcher, Bridge & Automated Skinchanger (`./arcade`)** — `100%` Python `3.11+` stdlib (`0` `vendor/` dependencies): runs local custom addons (`100% SANDBOX` default) and inline or multi-chunk Steam Workshop VPKs (`AHB/1` HTTP + `LKV/1` KeyValues bridge) with `-language schinese`, `60 FPS` default cap, automatic `machine_convars.vcfg` / `video.txt` snapshot & restore, port `29000` VConsole shell, and post-quit Hero Demo cosmetic replacement (`./arcade demo-logger`).
3. **`outworld_tavern` (*幽冥酒馆：虚空试炼 / Outworld Tavern: Sovereign's Trial*)** — 16-round 10-Faction Sandbox Roguelite OMG + `3×3` Squad Auto-Battler Tactical RPG built with TypeScriptToLua (`luaTarget: "JIT"`) and 4-layer Panorama TypeScript (`esbuild`).

## Quick Start

```bash
# Play Outworld Tavern (Proton dx11 primary baseline, Simplified Chinese, 60 FPS cap; pass `--runtime native` for native Linux):
./arcade play --addon outworld_tavern --language schinese

# Fast incremental KV + VScript LuaJIT + Panorama build & Btrfs sync:
./arcade build outworld_tavern --skip-maps

# Launch Dota 2 Armory & Hero Demo ("试玩英雄"), capture customized loadouts (`-o` & `-m` required; overwrites `-o` by default),
# and transactionally sync VPK/wargame specs + rebuild `outworld_tavern` when Dota 2 quits:
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl -m auto
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl -m pair
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl -m pair --apply-only --uids CM100 AH079 AC056 EB001 - --dry-run

# Regenerate Outworld Tavern unit/ability KV tables or 11-biome .vmap terrains and full-compile:
.venv/bin/python addons/outworld_tavern/scripts/gen_tavern_kv.py
.venv/bin/python addons/outworld_tavern/scripts/gen_outworld_vmap.py && ./arcade build outworld_tavern

# System health check, Workshop Tools compiler update & subscribed Steam Workshop map playback:
./arcade doctor
./arcade tools update
./arcade inspect 2483181385
./arcade play --workshop-id 2483181385 --map aghanim3
```

## Automated Hero Demo Skinchanger (`./arcade demo-logger`)

Every unit and commander in `outworld_tavern` displays its compact UID directly in the in-game `#unitname` header (e.g. `CM100 马格纳斯`, `AH079 牤角狂潮`, `AC056 星蝶假面巫女`, `EB001 苍穹太岁年兽`, `EH010 霜卫裂冰剑魄`). Both `-o / --output <path.jsonl>` and `-m / --mode {auto,pair}` are mandatory on every run:

- **Mode 1 (`--mode auto` — Hero-Ordered)**: Groups `--output` loadouts by `hero_npc` in appearance order:
  - **1st skin** $\rightarrow$ `CM*` Commander (`commanders.jsonl`)
  - **2nd skin** $\rightarrow$ `AH*` Recruitable Ally Captain (`troops.jsonl`), falling back to `EH*[0]` when the hero has `0` `AH*` captains
  - **3rd skin** $\rightarrow$ first unassigned `EH*` Enemy Captain (`troops.jsonl`; errors transactionally if none remains)
  - **4th+ skin** $\rightarrow$ explicit validation error (`0` partial writes)
- **Mode 2 (`--mode pair` — Explicit UID Pairing)**: Prints `#1..#N` logged loadouts on normal Dota 2 exit (or immediately under `--apply-only`) and pairs them 1-by-1 with `--uids` or interactive TTY input (`CM001..127` / `CMD_<short>`, `AH001..110`, `EH001..053`, `EB001..011` including `EB001` `451.5u` hero-boss promotion, `AC001..180`, `EC001..078`, `-`/`SKIP` to skip, `q` to cancel).
- **GSI Fidelity, VPK Sync & Atomic Rollback**: Resolves `items_game.txt` `"type": "model_skin"` rig material groups, suppresses `prop_null.vmdl` refits, captures Tiny `model_player3` (`tiny_04`), inspects `.vmdl_c` / `.vpcf_c` via `/usr/bin/source2viewer-cli` (with pure-stdlib `vpk_loadout_lib.py` + `VpkArchive` fallback) to sync `data/units/_vpk_cache/{model_meshgroups,econ_itemdefs,econ_vfx,wearable_act_mods,vmdl_bboxes}.jsonl` and consolidated single-row unit `.jsonl` schemas (`rig_and_vfx_rules.jsonl`), enforces `SM01..20` summon / `EC*` `gauntlet_role` / `UNIT_BENCH200_POOLS` guards, snapshots `save_data/backups_<YYYYMMDD_HHMMSS>/`, and auto-rolls back if `./arcade build outworld_tavern --skip-maps` fails (`Ctrl+C` flushes `--output` safely without mutating `data/units/`).

## Upgrading the Node Toolchain (`pnpm`)

`typescript` stays pinned to the **exact** version that `typescript-to-lua` requires as a peer (currently `6.0.2`). TypeScript 7.x is the Go-native compiler and has **no in-process JS compiler API**, so TSTL cannot run on it — ignore `7.x` in `pnpm outdated` and **never run `pnpm update --latest` / `pnpm up -L`** (it would jump `typescript` to `7.x` and break `tstl`).

```bash
# 1. See what's outdated (ignore `typescript` 7.x)
pnpm outdated

# 2. Check which TypeScript the target TSTL release requires before upgrading
pnpm view typescript-to-lua@1.37.3 peerDependencies

# 3. Upgrade TSTL + esbuild to explicit versions
pnpm add -D typescript-to-lua@^1.37.3 esbuild@^0.28.2

# 4. Only if a future TSTL release bumps its TypeScript peer (e.g. to 6.0.3), pin TypeScript to match exactly:
#    pnpm add -D --save-exact typescript@6.0.3

# 5. Dota/Panorama type declarations (peer-range warnings are silenced by pnpm-workspace.yaml)
pnpm add -D @moddota/dota-lua-types@latest @moddota/panorama-types@latest

# 6. Verify versions, then rebuild (the pnpm-lock.yaml change invalidates the build stamp -> full tstl + Panorama rebuild)
node_modules/.bin/tstl --version; node -p "require('typescript').version"; node_modules/.bin/esbuild --version
./arcade build outworld_tavern --skip-maps
```

After a TSTL bump, diff the generated Lua (gitignored, so snapshot `addons/outworld_tavern/game/scripts/vscripts/` before upgrading and `diff -r` after) and live-test the affected flows in the real client — TSTL `1.37.3` changes `__TS__StringIndexOf` / `StringIncludes` / `StringSubstring` / `ParseInt` semantics (used by the OMG loadout CSV parser in `ot_omg_modifiers.ts`). An esbuild bump from `0.25` to `0.28` produces byte-identical Panorama bundles.

## `outworld_tavern` Architecture

- **Unified UIDs & Data-Oriented (`DoD`) Roster/Dresser Pipeline**: Single-source `data/units/*.jsonl` (`CM001..127` Commanders, `AH001..110` Ally Captains + `{ uid, count }` `AC001..180` Retinues, `EH001..053` Enemy Captains + `EC001..078` Creeps, `EB001..011` Bosses, `SM01..20` Summons, `TW001..006` / `NG001..004` / `SB001` Constructs) compile via `gen_unit_roster.py` into flat UID-keyed `roster_specs.lua` (`579` `UNIT_ENTRIES[uid]`, `587` `npc_ot_u_*` units, pre-merged `rbg`/`wbg` bodygroups, pre-baked `am` activity modifiers, integer `flags` bitmasks, and `wi` wearable-slot VFX indices) driving `IsServer()`-gated `entindex` `UnitStateSoA` (`0..16382`), `DresserSoA` (`unit_dresser.ts`), and `10 Hz` `512`-slot `TeamSpatialCache` IAUS AI (`iaus_core.ts`, `1,014` `AI_CAST_SPECS` + micro/kit drivers).
- **10-Faction `127`-Commander Hero Pick (`0s` Strategy Time), Two-Stage OMG (`[F7]`), Constellation (`[N]`) & `100`-Slot Armory (`[F9]`)**: Static-DOM 4-layer Panorama (`tavern/` + `warroom/`, `236` `@define` tokens from `229` `fs_*` KV keys, `0` `$.CreatePanel` churn, vanilla `DOTA_DEFAULT_UI_ACTION_MINIMAP`, and `native_hud.ts` zero-FFI `#unitname` `<UID> <NameZh>` cache), Stage 1 `1->3` Birth-Skill Mutations + `28L/28H` Orthogonal Accelerators (`omg/`, `844` `YCoCg-DXT5` `spellicons/ot_crpg/` AI icons) + Stage 2 Cross-Hero OMG Pool, `103`-node `AttributeTalentEngine`, `512` `ot_u_*` unit abilities (`UnitEventHub` single-dummy funnel), `24` custom `item_lua` Timewarped Relics (`items/`), and `SquadArmoryManager` (`10 × (6 + 1[TP·时空] + 3)` slots + `30`-slot War-Chest).
- **11-Biome Submaps & 16-Round Boss Campaign**: Home Tavern + `1` static (`WOODLAND_SHRINE`) + `10` dynamic `6,144 × 6,144u` submaps (`7` `Z=0` ring slots, `7,680u` stride), `3` Pre-Timewarp `451.5u` Act Boss Encounters (`R3, R8, R12` from `EB001..010`), `3` Timewarped Neutral Gauntlets + Triple-Grid Bazaars (`R4, R9, R13`), and Kalman/KKT `AmonDirector` culminating in the `R16` 3-Phase Sovereign (`EB011` on `#2 FROSTSPIRE_GLACIER`).

## Repository Layout

```text
dota2-arcade-linux/
├── AGENTS.md                     # Studio invariants, architecture map & playtest guardrails
├── arcade                        # Unified CLI: doctor, build, play, demo-logger, vmap, inspect, tools
├── pyproject.toml                # Pure Python 3.11+ stdlib package definition (`0` external runtime deps)
├── package.json                  # Node toolchain: typescript, typescript-to-lua, @moddota/*-types, esbuild
├── src/arcade_linux/             # Launcher, self-healing Workshop Tools updater, VConsole, demo_logger, skinchanger, vpk_loadout_lib, unified VpkArchive & AHB/LKV bridge
├── hyprland/                     # Optional Hyprland window rules for Proton Workshop Tools
└── addons/
    └── outworld_tavern/          # "幽冥酒馆：虚空试炼" (data/, scripts/, src/{vscripts,panorama,shared}/, content/, game/)
```
