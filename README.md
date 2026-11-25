# dota2-arcade-linux

Native **CachyOS + Hyprland + NVIDIA/AMD** toolkit and custom Dota 2 Arcade studio:
1. **Hybrid Proton Workshop Tools + Native Linux Dota 2** — runs `resourcecompiler.exe`, `dmxconvert.exe`, and Hammer via Proton (`SteamLinuxRuntime_4` / `sniper` auto-matched) alongside native Linux Dota 2 via Btrfs `FICLONE` reflinks.
2. **Localhost Arcade Launcher & Bridge (`./arcade`)** — launches local custom addons and subscribed Steam Workshop maps (`AHB/1` HTTP + `LKV/1` KeyValues bridge) with `-language schinese`, `60 FPS` default cap, and automatic `machine_convars.vcfg` / `video.txt` snapshot & restore.
3. **`outworld_tavern` (*幽冥酒馆：虚空试炼 / Outworld Tavern: Sovereign's Trial*)** — 16-round 10-Faction Sandbox Roguelite OMG + `3×3` Squad Auto-Battler Tactical RPG built with TypeScriptToLua (`luaTarget: "JIT"`) and Panorama TypeScript (`esbuild`).
4. **`homm_troop_sandbox` (*十阵营百兵团独立测试沙盒*)** — standalone unit, boss & tactical AI testbed (`-bench200` / `-bench300`) generated from `addons/homm_troop_sandbox/data/*.jsonl`.

## Quick Start

```bash
# Play Outworld Tavern on Native Linux Dota 2 (Simplified Chinese, 60 FPS cap):
./arcade play --addon outworld_tavern --launch-mode direct --language schinese

# Fast incremental VScript + Panorama builds:
./arcade build outworld_tavern --skip-maps

# Launch Native Dota 2 Armory & Hero Demo ("试玩英雄") and auto-log customized cosmetic mixtures to JSONL on exit
# (includes `~` console shortcuts `bot_store` / `bot_axe` / `bot_lc` / `bot_oracle` / `bot_morph` / `bot_bb` for Automaton Personas):
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl

# Regenerate Outworld Tavern unit/ability KV tables or 11-biome .vmap terrains and full-compile:
.venv/bin/python addons/outworld_tavern/scripts/gen_tavern_kv.py
.venv/bin/python addons/outworld_tavern/scripts/gen_outworld_vmap.py && ./arcade build outworld_tavern

# System health check & subscribed Steam Workshop map playback:
./arcade doctor
./arcade inspect 2483181385
./arcade play --workshop-id 2483181385 --map aghanim3
```

## `outworld_tavern` Architecture

- **10-Faction `127`-Commander Strategy UI, Two-Stage OMG (`[F7]`) & Constellation (`[N]`)**: Static-DOM 10-Faction Hero Pick (`45s`) + Strategy Time (`15s`) War-Council (`hud_faction_select`), curated Commander `Loadout #1` cosmetics, Stage 1 `1->3` Birth-Skill Mutation Awakening (`844` `YCoCg-DXT5` `spellicons/ot_crpg/` AI icons + `5–6`-button native kit preservation), Stage 2 Cross-Hero OMG Pool + `+1 Basic / +1 Ultimate / +1 Innate` slots, `103`-node `AttributeTalentEngine`, and Instant Commander Last Stand.
- **110 Ally Troops (`5`-Faction Match Pool), `3 / 5 / 8` Synergies, `512` Unit Spells & `100`-Slot Armory (`[F9]`)**: `data/units/` + `src/vscripts/units/` (`UnitEventHub`, `unit_dresser`, `512` `ot_u_*` abilities, `10 Hz` IAUS `P1..P4` locomotion & spell AI), `SquadArmoryManager` `10 × (6 + 1[TP·时空] + 3)` real-item matrix (`主帅` + `3×3` `AH*` Captains in `Loadout #2` + `1..3` `AC*` Retinues in `Loadout #3`) + `30`-slot War-Chest.
- **11-Biome Submaps & 16-Round Boss Campaign**: Home Tavern + `11` `6,144 × 6,144u` (`7` `Z=0` ring slots, `7,680u` stride) battlegrounds aligned 1-to-1 with `53` Faction Enemy Troops (`R1,2,5,6,7,10,11,14,15`), `3` Pre-Timewarp `451.5u` Act Boss Encounters (`R3, R8, R12` from `EB001..010` in `Loadout #4`), `3` Timewarped Neutral Gauntlets + Triple-Grid Bazaars (`R4, R9, R13`), and Kalman/KKT `AmonDirector` culminating in the `R16` 3-Phase Sovereign (`#2 FROSTSPIRE_GLACIER`).

## Repository Layout

```text
dota2-arcade-linux/
├── AGENTS.md                     # Engineering & live-client verification invariants
├── arcade                        # Unified CLI: doctor, build, play, demo-logger, vmap, inspect, tools
├── package.json                  # Node toolchain: typescript, typescript-to-lua, @moddota/*-types, esbuild
├── src/arcade_linux/             # Native Linux launcher, demo-logger, AHB/LKV bridge, Workshop builder
├── hyprland/                     # Optional Hyprland window rules for Proton Workshop Tools
├── vendor/                       # Vendored dota2-tools-linux & aghs_launcher runtime modules
└── addons/
    ├── outworld_tavern/          # "幽冥酒馆：虚空试炼" (data/units/, scripts/, src/, content/, game/)
    └── homm_troop_sandbox/       # Standalone 10-Faction Unit & Ability Testbed
```
