# dota2-arcade-linux

A unified **CachyOS + Hyprland + NVIDIA/AMD** toolkit and **100% agentic custom Dota 2 Arcade studio** for:
1. **Running Valve's Windows-only Dota 2 Workshop Tools (`resourcecompiler.exe`, `dmxconvert.exe`, Hammer, Asset Browser, VConsole) via Proton alongside native Linux Dota 2** — without duplicating the ~77 GB install or switching Steam branches.
2. **Agile live-client authoring & verification of custom Dota 2 Arcade games** (`Antigravity` + `codex exec`) using **TypeScriptToLua (`tstl`, `luaTarget: "JIT"`)** for zero-allocation VScript, **TypeScript (`esbuild`) + native Panorama UI**, programmatic `.kv2.vmap -> .vmap` PCG terrain generation, and hands-on Native Linux Dota 2 playtesting (`-language schinese`, `60 FPS` cap, automatic user `video.txt` / `machine_convars.vcfg` snapshot & restore).
3. **Playing our flagship 100%-localhost Roguelite OMG + Auto-Battler Tactical RPG — `outworld_tavern` (*幽冥酒馆：虚空试炼 / Outworld Tavern: Sovereign's Trial*)** as well as `localhost_arena` and subscribed Steam Workshop maps.

---

## Featured Custom Game — `outworld_tavern` (*幽冥酒馆：虚空试炼*)

```bash
# Play Outworld Tavern on Native Linux Dota 2 (Simplified Chinese, Sandbox Mode, 60 FPS default):
./arcade play --addon outworld_tavern --launch-mode direct --language schinese

# Regenerate 11-terrain PCG battlefields + Panorama minimaps, compile addon, and verify all 11 .gnv navmeshes:
.venv/bin/python addons/outworld_tavern/scripts/gen_outworld_vmap.py
./arcade build outworld_tavern
.venv/bin/python addons/outworld_tavern/scripts/gen_outworld_vmap.py --verify-gnv
```

### Core Systems & Architecture Highlights

- **Full 128-Hero Commander Roster + OMG Myriad Forge (`万象熔炉 [F7]`)**:
  - Pick any Dota 2 hero (8 showcase Commanders synchronously precached + full 128-hero roster asynchronously streamed via `HeroPrecacheQueue` with deterministic birth-kit normalization in `hero_birth_generated.ts`).
  - Swap abilities and innates freely at **0 gold** inside **Myriad Forge (`[F7]`)**, upgrade spell slots (`Q/W/E/D/F/R` + dual innates) with Universal `@both` OMG Shards, and toggle between **Frontline (`披挂亲征`)** manual hero combat and **Standby (`坐镇压阵`)** squad command with a **30s Last Stand Timefreeze (`决死时停`)** item-rearrangement safety net.
- **Unified Gold Economy <-> Native `F4` Shop + 9-Slot Commander Armory**:
  - Single unified gold pool (`50,000` Sandbox starting gold) synced bidirectionally with Dota 2's native `F4` Shop (`PlayerResource.SetGold` + reliable/unreliable reconciliation).
  - Buy/sell/combine any native Dota 2 item via `F4` into the **9-slot Commander Armory** (`0.0s` backpack swap across all `ent_dota_shop` islands) and project active/passive item stats + active proxy item AI (`Blink`, `BKB`, `Force Staff`, `Hex`, `Dagon`, `Shiva's`, `Refresher`) onto recruited Squad Heroes (`0` per-retinue `CDOTA_Item` bloat).
- **11-Terrain Parametric Nested Landforms (`10` HoMM Faction Biomes + `1` Final `Amon-Challenge` Sovereign Boss Arena)**:
  - **Home Tavern Hub (`(0, 0, 128)`)**: South-facing `(0, -1, 0)` 3-Door Encounter Portals, `3x2` Board slots, visible `0.78x` 3D 8-slot South Bench, and native Shopkeeper.
  - **11 Procedural `9,728 × 9,728` Multi-Tier Battlefields (`3` Static Sectors + `8` Modular `DOTA_SpawnMapAtPosition` Submaps `ot_biome_3..10` across `5` `Z=0` Ring Slots inside `±16,384u`)**:
    - **10 HoMM Faction Terrains**: `#0 WOODLAND_SHRINE` (*翠微灵森*), `#1 DEEPSEA_REEF` (*北溟霜湾*), `#3 CRYSTAL_CAVERN` (*九渊影庭*), `#4 KEEN_IRONWORKS` (*蜃楼机枢*), `#5 RISTUL_COLOSSEUM` (*劫火魔渊*), `#6 SANCTUM_DIVINE` (*钧天圣堂*), `#7 OUTWORLD_ABYSS` (*太虚星垣*), `#8 PRIMEVAL_MARSH` (*瘴泽蛊巢*), `#9 NECROPOLIS_CRYPT` (*幽都诡园*), and `#10 STRONGHOLD_BADLANDS` (*大荒战庭*).
    - **Unique Round 13 `Amon-Challenge` Sovereign Boss Terrain**: `#2 FROSTSPIRE_GLACIER` (*凛渊终焉冰封王座 / Frozen Eclipse Throne*) featuring `616u` black-ice & violet-aurora eclipse spires, Twin Crypt Colossi, and a Grand Central Frozen Throne.
    - **Asymmetric Ambush Battlefield + Grand Central Temple Arena**: Every battlefield features an `(0, 0)` Grand Central Temple Arena + NW Elevated Acropolis (`(-860, +860, Z=256)`), a wide SW->Center cobblestone main boulevard (`1100–1560u`), **`0.5X`-width (`590u`) NW & SE flanking side-lanes & bridges** strictly in the Left-Bottom (`u <= 0`) triangle, and a **roadless Right-Top (`u > 0`) Asymmetric Ambush Wilderness** of multi-tier nested `高地 (256u) -> 高台 (384u) -> 高山 (536..616u)` landforms, unpaved mountain passes, 3D staircases, ankle-deep streams, waterfalls, dense woods, wildflowers, and `ambient_creatures`.
    - **Cross-Landform Combat (`地形穿越`)**: `modifier_ot_free_terrain_pathing` (`FLYING_FOR_PATHING_PURPOSES_ONLY`) enables smooth cross-mountain traversal while preserving **highground FOW (`高地视野`)**, **25% uphill ranged miss (`高地miss`)**, and **unit-to-unit hull body-blocking (`聚团卡位`)**.
  - **Interactive Panorama Tactical Minimap (`214x238px` bottom-left) + CHC QoL Suite**: Baked `256x256` hypsometric relief minimaps (`home_png` + `biome_0..10_png`) synced to dynamic stage origins, `#OtDps0..6` per-spell damage breakdown tooltips, F4 Shop right-column auto-tuck, F7 Myriad Forge synergy badges, and `[近镜/标镜/远镜]` camera zoom presets.
- **3-Lane Hero-Chassis Milestone Gauntlets (`R3 / R7 / R10`) + Triple-Grid Timewarped Bazaar**:
  - Neutral Guardians spawn across all **3 lanes** on genuine `CDOTA_BaseNPC_Hero` chassis disguised with Neutral Guardian `.vmdl` models (`isHero=true`, `isRealHero=true`), making `100%` of hero-only spells (`Duel` `决斗`, `Reaper's Scythe`, `Sunder`, `Culling Blade`, etc.) work natively while suppressing all C++ hero kill-streak/multikill banners, First Blood headers, announcer lines, and combat-event toasts.
  - Earned Timewarped Score carries `+15%` compound interest across milestones and funds the `3x3` Unit + Item + OMG Shard Bazaar.
- **Amon Game-Theoretic Threat Director (`R1–R13`)**:
  - Evaluates squad + OMG synergy prior $S_{\text{prior}}$ and empirical clear telemetry $\mu$ to scale enemy archetypes, Mountain Cliff-Ambush (`高地打低地`) ranged perches, Edict mutators, Trial Counter-Sigils, and the Round 13 3-phase **Outworld Sovereign**.

---

## Other CLI Commands

```bash
# System, GPU, Proton & Workshop Tools health check:
./arcade doctor

# Fast TypeScript VScript + Panorama incremental build (skipping map recompilation):
./arcade build outworld_tavern --skip-maps

# Custom FPS cap override (automatically snapshotted & restored on exit):
./arcade play --addon outworld_tavern --launch-mode direct --fps-max 120

# Inspect & play subscribed Steam Workshop maps (e.g. Aghanim's Labyrinth III `2483181385`):
./arcade inspect 2483181385
./arcade play --workshop-id 2483181385 --map aghanim3
```

---

## Repository Layout

```text
dota2-arcade-linux/
├── AGENTS.md                      # Studio engineering & live-client verification doctrine
├── arcade                         # Unified CLI: doctor, build, smoke, vmap, play, inspect, tools
├── package.json                   # Node toolchain: typescript, typescript-to-lua, @moddota/*-types, esbuild
├── src/arcade_linux/              # Native Linux launcher, config snapshot/restore, LKV/AHB bridge, Workshop compiler
├── addons/
│   ├── outworld_tavern/           # Flagship 13-Round OMG + Auto-Battler Tactical RPG ("幽冥酒馆：虚空试炼")
│   │   ├── scripts/
│   │   │   ├── gen_outworld_vmap.py    # 11-terrain (.kv2.vmap + ot_biome_3..10 submaps) + minimap + layout generator
│   │   │   ├── landform_erosion.py     # Nested 高地/高台/高山 + asymmetric ambush routing & modular cliff/stair engine
│   │   │   ├── ecotone_kits.py         # 11-biome stratified woodland flora, flower hedges, riparian & wildlife kits
│   │   │   └── gen_tavern_kv.py        # pak01-verified unit/item KV & 128-hero birth-kit generator
│   │   ├── src/shared/contracts.d.ts   # Shared VScript <-> Panorama NetTable & Custom Event contracts
│   │   ├── src/vscripts/               # TSTL LuaJIT server: GameMode, omg_engine, armory_engine, neutral_trial, amon_director, auto_ai
│   │   ├── src/panorama/               # Panorama TS controllers: hud_tavern.ts, hud_omg_forge.ts
│   │   ├── content/                    # Compiled .vmap, Panorama XML/CSS/JS, 256x256 tactical minimap PNG/VTEX
│   │   └── game/                       # Emitted LuaJIT, KV tables, Simplified Chinese localization, compiled .vpk/_c
│   └── localhost_arena/           # Minimal reference custom Arcade map
└── research/                      # Curated Workshop VPK teardowns, PCG landform studies & Codex audit reports
```
