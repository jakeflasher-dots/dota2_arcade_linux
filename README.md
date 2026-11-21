# dota2-arcade-linux

A unified **CachyOS + Hyprland + Hybrid NVIDIA/AMD** toolkit and **100% agentic custom Arcade game development workspace** for:
1. **Running Valve's Windows-only Dota 2 Workshop Tools (`dota2cfg.exe`, Hammer, Asset Browser, Particle Editor, `resourcecompiler.exe`, `dmxconvert.exe`, `vconsole`) via Proton alongside your native Linux Dota 2 install** — *without ever switching Dota 2 builds back and forth or duplicating the ~77 GB game*.
2. **Agentic authoring & verification of custom Dota 2 Arcade maps** (Antigravity + `codex exec` `gpt-6.2-astra:max`) using **TypeScriptToLua (`tstl`, `luaTarget: "JIT"`)** for zero-allocation VScript + **TypeScript (`esbuild` -> V8 JS) + pure native Panorama UI** + programmatic `.vmap` <-> KeyValues2 (`dmxconvert.exe`) + automated VConsole `:29000` smoke verification (`./arcade smoke`).
3. **Playing our custom 100%-localhost Roguelite Auto-Battler Puzzle Game — `outworld_tavern` (*幽冥酒馆：虚空试炼 / Outworld Tavern: Sovereign's Trial*)** as well as `localhost_arena` and subscribed Workshop maps.

---

## Featured Custom Game — `outworld_tavern` (*幽冥酒馆：虚空试炼*)

```bash
# Play Outworld Tavern on native Linux Dota 2 (Sandbox Puzzle Mode default — infinite prep time, recruits & rerolls):
./arcade play --addon outworld_tavern

# Rebuild & run automated VConsole :29000 smoke verification + 50-build balance corpus:
.venv/bin/pytest -v
./arcade build outworld_tavern
./arcade smoke outworld_tavern --no-build
```

### Key Gameplay & Engineering Highlights
- **Pure Auto-Battler + Native Dota 2 Skill & Talent Trees**:
  - Pick 1 of **8 Curated Tavern Commanders** (`Slardar`, `Elder Titan`, `Sven`, `Vengeful Spirit`, `Abaddon`, `Magnus`, `Dazzle`, `Crystal Maiden`), each wearing a distinct native Valve cosmetic set (`Role A`) and pre-equipped at **Lv.1** with **1× `item_ristuls_devotion` (`瑞斯图尔的奉献` / 大祭品: 20% Attack Lifesteal + 18% Spell Lifesteal + 18% Damage + 2 Armor aura)** + **5× `item_ultimate_orb` (`极限法球`)** (item shop & dropping banned server-side).
  - **Two Recruitable Unit Classes**:
    1. **Recruitable Hero-Units (`带英雄棋子` — Normal Shop)**: Use clean **Default Hero Skins** (`Role B`), start at **Lv.1** with locked `大祭品 + 5× 极限法球`, merge 3-of-a-kind into `★Golden` squads, and **earn Battle EXP & level up after combat** — click any Hero-Unit on your board during Prep to spend points directly in **Dota 2's native Ability `+` buttons and native `10/15/20/25` Talent Tree**!
    2. **Timewarped Special Units (`时空扭曲特殊棋子` — Rounds 3, 7, 10)**: Unique, non-levellable eldritch constructs excluded from the normal shop, drafted at milestone rounds with **0 Tech Valuation ($V$)** rule-bending passives.
  - **Aghs3-Style 3-Door Encounter Routing (Rounds 1–12) -> Round 13 Outworld Sovereign**:
    - Each round offers **3 Encounter Doors** (`Normal / Elite / Sovereign Trial`) with Role-C cosmetic enemy sets, Edict mutators (`Volatile Swarm`, `Iron Bulwark`, `Prismatic Carapace`), **Loot Gold drops** (`装备工坊` stubbed for v2), Tactical Tomes, and **Trial Counter-Sigils**.
    - **Anti-Sandbox `虚空投影` (Astral Projection) Puzzle**: Even with infinite Sandbox resources/rerolls, **$\ge 90\%$ of naive Tier-6 max-supply builds lose** (verified via automated 50-policy simulation in `tests/test_outworld_tavern_sim.py`); winning requires condensing into low-Valuation ($V \le 105$), high-Synergy ($E$) builds (such as **Ristul Executioner Cycle-Crit + Armor-Shred Commander + Timewarped Anchors**).

---

## Other CLI Commands

```bash
# System & GPU / Workshop Tools health check:
./arcade doctor

# Play starter sandbox/progression test map (`localhost_arena`):
./arcade play --addon localhost_arena
./arcade play --addon localhost_arena --normal

# Inspect & play subscribed Steam Workshop maps (e.g. Aghanim's Labyrinth III `2483181385`):
./arcade inspect 2483181385
./arcade play --workshop-id 2483181385 --map aghanim3

# Selectively extract compiled `_c` icons/assets from local Aghs3 VPK (2483181385) if ever needed:
./arcade extract-aghs3 --pattern "panorama/images/spellicons/*_png.vtex_c" --addon outworld_tavern
```

---

## Repository Layout

```text
dota2-arcade-linux/
├── AGENTS.md                      # Agentic development protocol (Antigravity + Codex, TSTL LuaJIT, Panorama TS, .vmap DMX)
├── arcade                         # Unified CLI: doctor, build, smoke, vmap, extract-aghs3, play, inspect, tools
├── package.json                   # Shared Node toolchain: typescript@6.0.2, typescript-to-lua, @moddota/*-types, esbuild
├── src/arcade_linux/              # Core Linux & agentic pipeline modules
├── addons/
│   ├── outworld_tavern/           # 13-Round Pure Auto-Battler Roguelite Puzzle ("幽冥酒馆：虚空试炼")
│   │   ├── scripts/gen_tavern_kv.py   # Build-time pak01_dir.vpk cosmetic ItemDef & creature KV generator
│   │   ├── src/shared/contracts.d.ts  # Shared VScript <-> Panorama NetTable & Event types
│   │   ├── src/vscripts/              # TSTL LuaJIT engine: valuation_math, catalog, inventory_lock, auto_ai, modifiers
│   │   ├── src/panorama/hud_tavern.ts # Pure native Dota 2 Panorama UI controller
│   │   ├── content/                   # Arena .vmap + Panorama .xml/.css/.js
│   │   └── game/                      # Emitted LuaJIT, verified AttachWearables KV, localization, compiled .vpk/_c
│   └── localhost_arena/           # Minimal reference custom Arcade map
├── research/                      # Offline research archive (21 repos, 60+ docs, 6 arXiv papers, 4 audit reports)
└── tests/                         # Pytest suite + 50-build deterministic Sandbox balance & pak01 asset verifier
```
