# Outworld Tavern · 幽冥酒馆：虚空试炼

Modular Prep + Single-Arena gameplay testbed for Dota 2 Arcade (`addons/outworld_tavern` branch). Packages 108 Commanders (107 hero NPCs grouped by Dota's four primary attributes), a `4+2` skill bar, 125 hero ability overhauls, 157 custom/classic items with Item Potency, 17 passive Boss Relics, 17 dedicated Act Boss kits/rigs, deduplicated `ED*`/`EC*` PvE creeps, 15 curated combat Edicts, Body Forge (`N`), Skill Bazaar (`F7`, 25 mutators), and smart small-grid micro AI.

[Addon rules](AGENTS.md) · [Data authoring](docs/data-authoring.md) · [Runtime guide](docs/runtime.md) · [Toolkit setup](../../README.md#setup-and-build)

## Build and play

Run from the repository root:

```bash
# Incremental code / data / UI build (skips maps):
./arcade build outworld_tavern --skip-maps

# Regenerate maps from local research/unpacked/ sources and run full build:
.venv/bin/python addons/outworld_tavern/scripts/build_dota742_maps.py
.venv/bin/python addons/outworld_tavern/scripts/build_overthrow_maps.py
./arcade build outworld_tavern

# Launch in Dota 2 (Proton DX11/DXVK):
./arcade play --addon outworld_tavern --runtime proton --renderer dx11
```

## Controls

| Control | Action |
| --- | --- |
| **#OtRoundPill** (`小怪战` / `英雄战` / `首领战`) | Launch a Creep, Hero, or Act Boss arena fight from Home Tavern Prep, or toggle `自动战斗 / 手动控制` |
| **技能战利品** | Choose one of five native skills after combat victory, or pass to bank a redraw |
| **N** (**锻体属性**) | Exchange Score for Forge Tokens, allocate stats/effects, and earn Commander XP |
| **F4** | Buy equipment with gold (**金币**) across 11 physical slots (`0–8, 15, 16`) and 5 permanent Blessings |
| **F7** (**技能集市** + **首领遗物**) | Buy/replace single-level skill mutations and equip up to 3 passive [boss relics](docs/boss-relics.md) |

## Reference guides

| Topic | Guides |
| --- | --- |
| Progression and skills | [Forge and Bazaar](docs/forge-and-bazaar.md) · [Spell rules and mutations](docs/ability-mutators-and-modifiers.md) |
| Equipment | [Item design](docs/item-design.md) · [Potency](docs/item-potency.md) · [Boss relics](docs/boss-relics.md) |
| Combat stats | [Invested attributes](docs/static-stats.md) · [Heroes](docs/static-stats-heroes.md) · [Equipment](docs/static-stats-items.md) · [Temporary effects](docs/temporary-effects-and-polling.md) |
| Models and cosmetics | [Wearable animation](docs/WEARABLE_ANIMATIONS.md) · [Ambient effects](docs/AMBIENT_COSMETICS.md) · [Spell visuals](docs/ABILITY_COSMETICS.md) · [Cast effects](docs/HERO_CAST_EFFECTS.md) |
| HUD and terrain | [HUD implementation](docs/HUD_RENDERING.md) · [Terrain guide](docs/ARCADE_TERRAIN.md) |
