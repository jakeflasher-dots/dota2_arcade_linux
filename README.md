# dota2-arcade-linux

CachyOS + Hyprland + NVIDIA/AMD toolkit and custom Dota 2 Arcade studio:
1. **Proton `dx11` (`DXVK`) Primary Baseline + Self-Healing Headless Workshop Tools + Native Linux Fallback** — launches `win64/dota2.exe` (`-dx11` $\rightarrow$ DXVK) or native Linux Dota 2 alongside headless Proton `resourcecompiler.exe` and `dmxconvert.exe` (`./arcade tools update` auto-dispatches & verifies Steam Console `download_depot 570 381450` + Proton `800 MB` Btrfs `FICLONE` fast-path, `0` GUI/third-party Python deps).
2. **Pure-Stdlib Localhost Arcade Launcher, Bridge & Automated Skinchanger (`./arcade`)** — `100%` Python `3.11+` stdlib (`0` `vendor/` dependencies): runs local custom addons (`100% SANDBOX` default) and inline or multi-chunk Steam Workshop VPKs (`AHB/1` HTTP + `LKV/1` KeyValues bridge) with `-language schinese`, `60 FPS` default cap, automatic `machine_convars.vcfg` / `video.txt` snapshot & restore, port `29000` VConsole shell, and post-quit Hero Demo cosmetic replacement (`./arcade demo-logger`).
3. **`outworld_tavern` (*幽冥酒馆：虚空试炼 / Outworld Tavern: Sovereign's Trial*)** — 16-round 10-Faction Sandbox Roguelite OMG + `3×3` Squad Auto-Battler Tactical RPG built with TypeScriptToLua (`luaTarget: "JIT"`) and 4-layer Panorama TypeScript (`esbuild` syntax/whitespace-minified bundles with readable VConsole symbols).

## Quick Start

```bash
# Play Outworld Tavern (Proton dx11 primary baseline, Simplified Chinese, 60 FPS cap; pass `--runtime native` for native Linux):
./arcade play --addon outworld_tavern --language schinese

# Fast incremental KV + VScript LuaJIT + Panorama build & Btrfs sync (preserves compiled map .vpk outputs):
./arcade build outworld_tavern --skip-maps

# Launch Dota 2 Armory & Hero Demo ("试玩英雄"), capture customized loadouts (`-o` & `-m` required; overwrites `-o` by default),
# and transactionally sync VPK/wargame specs + rebuild `outworld_tavern` when Dota 2 quits:
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl -m auto
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl -m pair
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl -m pair --apply-only --uids CM100 AH079 AC056 EB001 - --dry-run
./arcade demo-logger -o save_data/cm024.jsonl --mode pair --uids CM024 # quick replacemnt and apply, then recompile

# Regenerate Outworld Tavern unit/ability KV tables or 12-submap .vmap arenas (Official 7.42 + Overthrow 3) and full-compile:
.venv/bin/python addons/outworld_tavern/scripts/gen_tavern_kv.py
.venv/bin/python addons/outworld_tavern/scripts/build_dota742_maps.py && .venv/bin/python addons/outworld_tavern/scripts/build_overthrow_maps.py && ./arcade build outworld_tavern

# System health check, Workshop Tools compiler update & subscribed Steam Workshop map playback:
./arcade doctor
./arcade tools update
./arcade inspect 2483181385
./arcade play --workshop-id 2483181385 --map aghanim3
```

## Automated Hero Demo Skinchanger (`./arcade demo-logger`)

Every unit and commander in `outworld_tavern` displays its Roman tier (`I..VI`) or role title directly in the in-game `#unitname` header (e.g. `★ 主帅 · 马格纳斯`, `VI · 圣坛幽魂`, `II · 蛇行之石`, `◈ 时空 · 时空棱镜`). Both `-o / --output <path.jsonl>` and `-m / --mode {auto,pair}` are mandatory on every run:

- **Mode 1 (`--mode auto` — Hero-Ordered)**: Groups `--output` loadouts by `hero_npc` in appearance order:
  - **1st skin** $\rightarrow$ `CM*` Commander (`commanders.jsonl`)
  - **2nd skin** $\rightarrow$ `AH*` Recruitable Ally Hero (`troops.jsonl`), falling back to `EH*[0]` when the hero has `0` `AH*` entries
  - **3rd skin** $\rightarrow$ first unassigned `EH*` Enemy Captain (`troops.jsonl`; errors transactionally if none remains)
  - **4th+ skin** $\rightarrow$ explicit validation error (`0` partial writes)
- **Mode 2 (`--mode pair` — Explicit UID Pairing)**: Prints `#1..#N` logged loadouts on normal Dota 2 exit (or immediately under `--apply-only`) and pairs them 1-by-1 with `--uids` or interactive TTY input (`CM001..127` / `CMD_<short>`, `AH001..110`, `EH001..106`, `EB001..022` including `EB001` `451.5u` hero-boss promotion, `AC001..180`, `EC001..078`, `-`/`SKIP` to skip, `q` to cancel).
- **GSI Fidelity, VPK Sync & Atomic Rollback**: Resolves `items_game.txt` `"type": "model_skin"` rig material groups, suppresses `prop_null.vmdl` refits, captures Tiny `model_player3` (`tiny_04`), inspects `.vmdl_c` / `.vpcf_c` via `/usr/bin/source2viewer-cli` (with pure-stdlib `vpk_loadout_lib.py` + `VpkArchive` fallback) to sync `data/units/_vpk_cache/{model_meshgroups,econ_itemdefs,econ_vfx,wearable_act_mods,vmdl_bboxes}.jsonl` and consolidated single-row unit `.jsonl` schemas (`rig_and_vfx_rules.jsonl`), enforces `SM01..20` summon / `EC*` `gauntlet_role` / `UNIT_BENCH200_POOLS` guards, snapshots `save_data/backups_<YYYYMMDD_HHMMSS>/`, and auto-rolls back if `./arcade build outworld_tavern --skip-maps` fails (`Ctrl+C` flushes `--output` safely without mutating `data/units/`).

## Changing Hero / Unit Model Size & Recompiling Collision Hulls (`碰撞体积`)

In `outworld_tavern`, visual model scale (`SetModelScale` / KV `ModelScale`) and `CGridNav` pathfinding / unit-vs-unit / projectile / HP-bar bounds (`碰撞体积`) are driven from canonical single-row `.jsonl` specs under `addons/outworld_tavern/data/units/` and compiled into KV, Lua SoA tables, and server FFI hull setters by `./arcade build outworld_tavern --skip-maps`.

### 1. Canonical Files & Scale Fields by Unit Category

| Unit Category | UID Range | Canonical Data File | Primary Scale Field | Collision Hull Fields (`碰撞体积`) |
|---|---|---|---|---|
| **Commanders** (`主帅`) | `CM001..CM127` | `addons/outworld_tavern/data/units/commanders.jsonl` | `combat.new_scale` | `combat.set_hull_radius_arg`, `combat.effective_padded_hull_radius` |
| **Ally & Enemy Hero Leaders** (`战团英雄 / 敌方统领`) | `AH001..AH110`, `EH001..EH106` | `addons/outworld_tavern/data/units/troops.jsonl` | `combat.new_scale` | `combat.set_hull_radius_arg`, `combat.effective_padded_hull_radius` |
| **Enemy Squad Creeps** (`敌方随从兵`) | `AC001..AC180`, `EC001..EC078` | `addons/outworld_tavern/data/units/units_creeps.jsonl` | `combat.new_scale` | `combat.set_hull_radius_arg`, `combat.effective_padded_hull_radius` |
| **Act Bosses & Sovereign** (`镇界/终局首领`) | `EB001..EB022` | `addons/outworld_tavern/data/units/units_bosses.jsonl` | `combat.new_scale` | `combat.set_hull_radius_arg`, `combat.effective_padded_hull_radius` |
| **Constructs, Guardians & Summons** | `TW001..006`, `NG001..004`, `SM01..20`, `SB001`, `DUMMY` | `addons/outworld_tavern/data/units/units_constructs.jsonl` | `scale` & `combat.new_scale` | `hull_radius`, `combat.set_hull_radius_arg`, `combat.effective_padded_hull_radius` |
| **Board Star-Rank Multipliers** (`1★ / 2★ / 3★`) | All deployed `AH*` / `TW*` | `addons/outworld_tavern/data/balance/combat_and_scaling.jsonl` | `starModelScale` (`[1.0, 1.0, 1.1, 1.2]`) | Multiplies dressed `baseModelScale` in `ApplyStarVisuals` (bench clamped `<= 0.96`) |

### 2. Workflow A — Change Hero Size & Auto-Recompute Collision Hull (`Recommended`)

Whenever `combat.new_scale` differs from the baseline `unit_scale_ref` cached in `data/units/_vpk_cache/vmdl_bboxes.jsonl`, `gen_unit_roster.py` automatically invokes `sync_unit_row_scale_bounds()` (`src/arcade_linux/vpk_loadout_lib.py`) during build to recompute all `7` physical/spatial bounds from the model's unscaled frame-0 `ACT_DOTA_IDLE` skeleton/mesh bounding box:

1. **`set_hull_radius_arg` & `effective_padded_hull_radius` (`CGridNav` Pathfinding & Body Collision Radius)**:
   - **Air units** (`loco == "AIR"` / `fly_z > 0`): `0.0` (uses `sep_radius` `76..116` for air flock separation)
   - **Bosses** (`EB*`): `clamp(round(28.0 + 0.22 * core_torso_r), 46, 58)`
   - **Commanders** (`CM*`): `clamp(round(19.0 + 0.17 * core_torso_r), 24, 36)`
   - **Hero Leaders** (`AH*`, `EH*`, `TW*`, `NG*`): `clamp(2 * round((18.5 + 0.18 * core_torso_r - (1.0 if ranged else 0.0)) / 2), 24, 36)`
   - **Creeps & Ground Summons** (`AC*`, `EC*`, `SM*`): `clamp(2 * round((10.5 + 0.20 * core_torso_r - (1.0 if ranged else 0.0)) / 2), 16, 28|32)`
2. **`body_vis_r`**, **`world_z`**, & **`world_xy`**: Scaled torso/crown/wingspan dimensions used by `10 Hz` IAUS steering (`rts_combat_steering.ts`) and tier aura radius (`unit_dresser.ts`).
3. **Melee `attack_range` floor**: Auto-increases `combat.attack_range` if `max(front_snout_x, 0.95 * core_torso_r) - set_hull + 16` exceeds base range so upscaled melee heroes never get blocked by their own hull.
4. **`proj_collision_size`**, **`ring_radius`**, & **`health_bar_offset`**: Auto-scales linear projectile hit width (`20..68`), selection ring (`44..150`), and overhead HP bar Z-offset (`world_z + 37`).

**Step-by-step (auto-recompute & persist to `.jsonl`, then recompile):**

```bash
# 1. Update `combat.new_scale` for specific UIDs (or batch-multiply) AND persist recomputed hull/bounds into `.jsonl`:
.venv/bin/python - <<'PY'
from pathlib import Path
import sys
sys.path.insert(0, "src")
from arcade_linux.vpk_loadout_lib import (
    load_econ_item_slots, load_jsonl, load_unit_scale_refs,
    load_vmdl_bboxes, sync_unit_row_scale_bounds, write_jsonl,
)

units_dir = Path("addons/outworld_tavern/data/units")
bboxes = load_vmdl_bboxes(units_dir)
scale_refs = load_unit_scale_refs(units_dir)
econ_slots = load_econ_item_slots(units_dir)

# Example: set exact `new_scale` by UID (works across commanders.jsonl, troops.jsonl, units_creeps.jsonl, units_bosses.jsonl)
TARGET_SCALES = {
    "CM001": 1.05,
    "AH001": 1.12,
}

for fname in ("commanders.jsonl", "troops.jsonl", "units_creeps.jsonl", "units_bosses.jsonl", "units_constructs.jsonl"):
    fpath = units_dir / fname
    rows = load_jsonl(fpath)
    changed = False
    for r in rows:
        uid = r.get("uid")
        if uid in TARGET_SCALES:
            new_sc = round(float(TARGET_SCALES[uid]), 3)
            if "scale" in r:
                r["scale"] = new_sc
            if isinstance(r.get("combat"), dict):
                r["combat"]["new_scale"] = new_sc
            # Force recompute against unscaled `.vmdl` bbox metrics:
            sync_unit_row_scale_bounds(r, bboxes, {uid: -1.0}, econ_slots)
            cb = r.get("combat", {})
            print(f"{uid}: scale={new_sc} -> hull={cb.get('effective_padded_hull_radius')} body_vis_r={cb.get('body_vis_r')} atk_rng={cb.get('attack_range')} hb_offset={cb.get('health_bar_offset')}")
            changed = True
    if changed:
        write_jsonl(fpath, rows)
PY

# 2. Recompile KV (`npc_units_custom.txt` / `npc_heroes_custom.txt`), `roster_specs.lua`, VScript LuaJIT & Panorama:
./arcade build outworld_tavern --skip-maps
```

### 3. Workflow B — Manual Collision Hull Override (`Custom 碰撞体积` Outside Formula Clamps)

Notice two engine details enforced by `unit_dresser.ts` (`applyExactPaddedHull`) and `vpk_loadout_lib.py`:
1. **`unit_scale_ref` Lock**: `sync_unit_row_scale_bounds()` skips auto-overwriting `combat.*` fields **only** when `combat.new_scale` equals the unit's `ref_scale` in `data/units/_vpk_cache/vmdl_bboxes.jsonl` (`record_type == "unit_scale_ref"`). Therefore, if you want a custom manual hull radius (for example `set_hull_radius_arg = 18.0` or `42.0`, outside the default `24..36` hero clamp) to survive `gen_tavern_kv.py`, sync that UID's `unit_scale_ref` to match `combat.new_scale` first, then set `combat.set_hull_radius_arg` and `combat.effective_padded_hull_radius` to your target radius.
2. **Automatic C++ Hull Padding Compensation (`3.0u` Hero vs `0.0u` `HUGE` Creature)**: Native `CDOTA_BaseNPC_Hero` entities (`Commander` & `AH001..110` board heroes) add `+3.0u` internal C++ collision padding (`GetPaddedCollisionRadius() - GetHullRadius() == 3.0`), whereas `DOTA_HULL_SIZE_HUGE` creatures (`EH*`, `EB*`, `AC*`, `EC*`) add `0.0u`. You do **not** need to subtract `3.0` manually in JSONL — `applyExactPaddedHull()` in `src/vscripts/units/unit_dresser.ts` measures `livePad` at spawn/respawn/model-swap via FFI, calls `SetHullRadius(effective_padded_hull_radius - livePad)`, and invalidates the IAUS spatial cache so in-game `CGridNav` collision matches `effective_padded_hull_radius` to `0.01u`.

```bash
# Lock a manual collision hull (e.g. `AH001` scale=1.15, exact collision hull=30.0u) without formula overwrite:
.venv/bin/python - <<'PY'
from pathlib import Path
import sys
sys.path.insert(0, "src")
from arcade_linux.vpk_loadout_lib import load_jsonl, write_jsonl

UID, NEW_SCALE, MANUAL_HULL = "AH001", 1.15, 30.0
units_dir = Path("addons/outworld_tavern/data/units")

# 1. Update `new_scale` + manual hull fields in the unit `.jsonl`:
troops_path = units_dir / "troops.jsonl"
rows = load_jsonl(troops_path)
for r in rows:
    if r.get("uid") == UID:
        r["combat"]["new_scale"] = NEW_SCALE
        r["combat"]["set_hull_radius_arg"] = MANUAL_HULL
        r["combat"]["effective_padded_hull_radius"] = MANUAL_HULL
write_jsonl(troops_path, rows)

# 2. Match `ref_scale` in `_vpk_cache/vmdl_bboxes.jsonl` so `sync_unit_row_scale_bounds` preserves manual hull:
bbox_path = units_dir / "_vpk_cache" / "vmdl_bboxes.jsonl"
b_rows = load_jsonl(bbox_path)
found = False
for br in b_rows:
    if br.get("record_type") == "unit_scale_ref" and br.get("uid") == UID:
        br["ref_scale"] = NEW_SCALE
        found = True
if not found:
    b_rows.append({"record_type": "unit_scale_ref", "uid": UID, "ref_scale": NEW_SCALE})
write_jsonl(bbox_path, b_rows)
PY

./arcade build outworld_tavern --skip-maps
```

### 4. Workflow C — Rebuilding `.vmdl_c` 3D Mouse-Selection / Raycast Hitbox Sets (`patch_unit_hitboxes.py`)

Source 2 automatically scales `.vmdl_c` bone hitboxes (`default`, `select_low`, `select_high`) in proportion to `SetModelScale`, so normal scale edits never require recompiling `.vmdl_c` meshes. Only if you add or modify a Valve unit model that lacks native `m_hitboxsets` (`PATCHED_MODEL_REMAP` / `ZERO_HITBOX_UNIT_MODELS` in `src/arcade_linux/vpk_loadout_lib.py` $\rightarrow$ `game/models/ot_hitbox_units/*.vmdl_c`), force-regenerate the patched `.vmdl_c` containers before building:

```bash
.venv/bin/python addons/outworld_tavern/scripts/patch_unit_hitboxes.py --force
./arcade build outworld_tavern --skip-maps
```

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

- **Unified UIDs & Data-Oriented (`DoD`) Roster/Dresser Pipeline**: Single-source `data/units/*.jsonl` (`CM001..127` Commanders, solo `AH001..110` Ally Heroes across Roman Tiers `I..VI` with `0` spawned ally retinues, `106` Enemy Heroes [`53` `EH001..053` `TANK` + `53` `EH054..106` `ASSASSIN` twins across `53` `EH` encounters] + `EC001..078` / `AC001..180` Creeps, `22` `451.5u` Bosses [`11` `EB001..011` `TANK` + `11` `EB012..022` `ASSASSIN` twins], `SM01..20` Summons, `TW001..006` / `NG001..004` / `SB001` Constructs) compile via `gen_unit_roster.py` into flat UID-keyed `roster_specs.lua` (`643` `UNIT_ENTRIES[uid]`, `651` `npc_ot_u_*` units, pre-merged `rbg`/`wbg` bodygroups, pre-baked `am` activity modifiers, integer `flags` bitmasks, and `wi` wearable-slot VFX indices) driving `IsServer()`-gated `entindex` `UnitStateSoA` (`0..16382`, `asize = 16384, hmask = 0` auto-hydrated `SOA_COLUMN_DEFAULTS` + unified `safeRemoveManagedNpc` teardown), `DresserSoA` (`unit_dresser.ts`), `EnemyStatBaker` / `FightFrenzy` / `FurArmyGuard` (`core/{enemy_stat_baker,fight_frenzy,fur_army_guard}.ts` over `archetypes_and_edicts.jsonl` & `neutral_creep_tiers.jsonl`), and `10 Hz` `512`-slot `TeamSpatialCache` IAUS AI (`iaus_core.ts`, `1,053` `AI_CAST_SPECS` + micro/kit drivers).
- **10-Faction `127`-Commander Hero Pick (`0s` Strategy Time), Sanctuary Soul-Furnace Anvil (`玄炉锻体`, `[N]`), Single-Screen War-Room (`[F7]`), Board Hero Star Mutators & `110`-Slot Armory (`[F9]`)**: Static-DOM 4-layer Panorama (`tavern/` + `warroom/` + `shared/{ui_helpers,armory_ui_shared,mutator_ui_shared}.ts`, `data/ui/hud_fontsizes.kv` -> `ot_fontsizes_generated.css` `@define fs_*` tokens with `0` hardcoded CSS `px`, `0` `$.CreatePanel` churn, `0 Hz` post-pick `hud_faction_select`, coalesced Sanctuary Court/Anvil overlay timer, vanilla `DOTA_DEFAULT_UI_ACTION_MINIMAP`, dirty-guarded `native_hud.ts` `#unitname` Roman-tier cache, and `[F7]` single-screen War-Room uniting `OMG Sanctum + Timewarped Bazaar`), unified Sanctuary Soul-Furnace Anvil (`BodyForgeEngine` + `body_forge_catalog.ts` + `body_forge_panel.ts`: `18` Legend-native stat affixes incl. `STR/AGI/INT` forges, `炉温 I–VI`, `23%–78%` Tier/Star `神躯映照` inheritance, passive per-round/milestone free `淬火锻体令` with `0` Valuation `V` + infinite `400g–1,000g` Gold quenches, and `12` `天罡神通` Signature Keystones — `max 4`/run, guaranteed `1-of-3` Breakthrough drafts at `5 / 12 / 20` forges + `炉温 ≥ IV` rolls), Stage 1 `1->3` Birth-Skill Mutations + `24` Orthogonal Ability Mutators (`L/H` potency tiers: `13` Ally, `8` Boss-Only, `3` Neutral-Overdrive in `data/omg/ability_mutator_pools.jsonl`, `omg/` + `modifiers/ot_mutator_status_modifiers.ts`, `844` `YCoCg-DXT5` `spellicons/ot_crpg/` AI icons) + Stage 2 Cross-Hero OMG Pool + `AllyStarMutator` (`ally_star_mutator.ts` + `hero_star_mut.ts`: `1★/2★/3★` `4-pick-2` Board Hero Ability Mutators), `512` `ot_u_*` unit abilities (`UnitEventHub` single-dummy funnel), `74` `[F4]` Timewarped Shop Items + `76` Bazaar Historical Items across `49` custom `item_lua` classes (`ot_timewarped_common.ts` + `ot_timewarped_items_a..f.ts` + `tw_debug_shop.ts`), and `SquadArmoryManager` (`10 × (6 + 2[时空特备] + 3) = 110` carrier slots + `7` Consumed Blessings + `120`-slot [`4×30`] War-Chest).
- **12 Submaps (Official Dota 2 7.42 + Unified Overthrow 3 Arena) & 16-Round Boss Campaign**: Home Tavern Sanctuary `(0, 0, 128)` + `12` Submaps (`1` Static `WOODLAND_SHRINE` + `10` Modular Official Dota 2 7.42 `10,624 × 7,040u` Terrain Submaps `ot_biome_1..10` via `build_dota742_maps.py` + `1` Unified Overthrow 3 Milestone Arena `ot_biome_11` [`OVERTHROW_GARDENS` / `ot3_gardens_duo`] shared by `R4/R9/R13` via `build_overthrow_maps.py`, per-biome `models/ot_terrains/biome_0..11/`, `0`-edict swaying trees & GPU-instanced groundcover with `0` `ent_dota_tree`), `3` Pre-Timewarp `451.5u` Act Boss Encounters (`R3, R8, R12` from `EB001..010` + `EB012..021` `ASSASSIN` twins), `3` Overthrow Timewarped Neutral Gauntlets + Triple-Grid Bazaars (`R4, R9, R13`), and Kalman/KKT `AmonDirector` culminating in the `R16` 3-Phase Sovereign (`EB011` + `EB022` twin on `#2 FROSTSPIRE_GLACIER`).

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
