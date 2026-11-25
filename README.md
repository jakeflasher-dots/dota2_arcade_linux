# dota2-arcade-linux

Native **CachyOS + Hyprland + NVIDIA/AMD** toolkit and custom Dota 2 Arcade studio:
1. **Hybrid Proton Workshop Tools + Native Linux Dota 2** — runs `resourcecompiler.exe`, `dmxconvert.exe`, and Hammer via Proton (`SteamLinuxRuntime_4` / `sniper` auto-matched) alongside native Linux Dota 2 via Btrfs `FICLONE` reflinks.
2. **Localhost Arcade Launcher & Bridge (`./arcade`)** — launches local custom addons and subscribed Steam Workshop maps (`AHB/1` HTTP + `LKV/1` KeyValues bridge) with `-language schinese`, `60 FPS` default cap, and automatic `machine_convars.vcfg` / `video.txt` snapshot & restore.
3. **`outworld_tavern` (*幽冥酒馆：虚空试炼 / Outworld Tavern: Sovereign's Trial*)** — 13-round Sandbox Roguelite OMG + `3×3` Squad Auto-Battler Tactical RPG built with TypeScriptToLua (`luaTarget: "JIT"`) and Panorama TypeScript (`esbuild`).
4. **`homm_troop_sandbox` (*魔法门英雄无敌：十阵营百兵团沙盒 / HoMM 10-Faction Troop & Ability Sandbox*)** — standalone 10-faction (`853`-entry, `512`-spell) wargame troop, boss & tactical AI sandbox (`-bench200` / `-bench300`) generated from `addons/homm_troop_sandbox/data/*.jsonl`.

## Quick Start

```bash
# Play Outworld Tavern or HoMM Troop Sandbox on Native Linux Dota 2 (Simplified Chinese, 60 FPS cap):
./arcade play --addon outworld_tavern --launch-mode direct --language schinese
./arcade play --addon homm_troop_sandbox --launch-mode direct --language schinese

# Fast incremental VScript + Panorama builds:
./arcade build outworld_tavern --skip-maps
./arcade build homm_troop_sandbox --skip-maps

# Regenerate Outworld Tavern KV tables or 11-biome .vmap terrains and full-compile:
.venv/bin/python addons/outworld_tavern/scripts/gen_tavern_kv.py
.venv/bin/python addons/outworld_tavern/scripts/gen_outworld_vmap.py && ./arcade build outworld_tavern

# System health check & subscribed Steam Workshop map playback:
./arcade doctor
./arcade inspect 2483181385
./arcade play --workshop-id 2483181385 --map aghanim3
```

## `outworld_tavern` Architecture

- **127-Hero Roster, Two-Stage OMG War-Room (`[F7]`) & Constellation (`[N]`)**: Async `HeroPrecacheQueue`, Stage 1 `1->3` Birth-Skill Mutation Awakening (`844` `YCoCg-DXT5` `spellicons/ot_crpg/` AI mutated icons + full `5–6`-button native kit preservation), Stage 2 paid Cross-Hero OMG Pool + stepwise `+1 Basic / +1 Ultimate / +1 Innate` freeform slots, `@both` Shard upgrades, `103`-node `AttributeTalentEngine`, and Instant Commander Last Stand.
- **Unified `F4` Shop & `100`-Slot Squad Armory (`[F9]`)**: Bidirectional `PlayerResource` gold sync, `SquadArmoryManager` `10 × (6 + 1[TP·时空] + 3)` matrix (`主帅` + `3×3` Board) + `30`-slot War-Chest, and zero-allocation proxy item AI.
- **11-Biome Submaps (`1` Static + `10` Modular `DOTA_SpawnMapAtPosition`)**: Home Tavern + `11` `6,144 × 6,144u` (`7` `Z=0` ring slots, `7,680u` stride) battlegrounds (`landform_erosion.py`, `ecotone_kits.py`, `handcrafted_*.py`), `FLYING_FOR_PATHING_PURPOSES_ONLY` traversal, `214px` minimap, `3`-lane creature Milestone Gauntlets + Triple-Grid Bazaar (`R3/R7/R10`), and Kalman/KKT `AmonDirector` (`R1–R13`).

## Repository Layout

```text
dota2-arcade-linux/
├── AGENTS.md                     # Engineering & live-client verification invariants
├── arcade                        # Unified CLI: doctor, build, play, vmap, inspect, list-workshop, tools
├── package.json                  # Node toolchain: typescript, typescript-to-lua, @moddota/*-types, esbuild
├── src/arcade_linux/             # Native Linux launcher, config snapshot/restore, AHB/LKV bridge, Workshop builder
├── hyprland/                     # Optional Hyprland window rules for Proton Workshop Tools
├── vendor/                       # Vendored dota2-tools-linux & aghs_launcher runtime modules
└── addons/
    ├── outworld_tavern/          # "幽冥酒馆：虚空试炼" (scripts/, src/{shared,vscripts,panorama}/, content/, game/)
    └── homm_troop_sandbox/       # HoMM 10-Faction Troop & Ability Sandbox (data/, scripts/, src/, content/, game/)
```
