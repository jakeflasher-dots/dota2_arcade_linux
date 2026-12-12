# dota2-arcade-linux

CachyOS + Hyprland + NVIDIA/AMD toolkit and custom Dota 2 Arcade studio:
1. **Proton `dx11` (`DXVK`) Primary Baseline + Self-Healing Headless Workshop Tools + Native Linux Fallback** — launches `win64/dota2.exe` (`-dx11` $\rightarrow$ DXVK) or native Linux Dota 2 alongside headless Proton `resourcecompiler.exe` and `dmxconvert.exe` (`./arcade tools update` auto-dispatches & verifies Steam Console `download_depot 570 381450` + Proton `800 MB` Btrfs `FICLONE` fast-path, `0` GUI/third-party Python deps).
2. **Pure-Stdlib Localhost Arcade Launcher, Bridge & Automated Skinchanger (`./arcade`)** — `100%` Python `3.11+` stdlib (`0` `vendor/` dependencies): runs local custom addons (`100% SANDBOX` default) and inline or multi-chunk Steam Workshop VPKs (`AHB/1` HTTP + `LKV/1` KeyValues bridge) with `-language schinese`, native in-game video settings untouched, port `29000` VConsole shell, and post-quit Hero Demo cosmetic replacement (`./arcade demo-logger`).
3. **`outworld_tavern` (*幽冥酒馆：虚空试炼 / Outworld Tavern: Sovereign's Trial*)** — 34-round 5-Act 10-Faction Sandbox Roguelite OMG + 3-Pillar Hero Card Auto-Battler Tactical RPG built with TypeScriptToLua (`luaTarget: "JIT"`) and 4-layer Panorama TypeScript (`esbuild` syntax/whitespace-minified bundles with readable VConsole symbols).

## Quick Start

```bash
# Play Outworld Tavern (Proton dx11 primary baseline, Simplified Chinese; pass `--runtime native` for native Linux):
./arcade play --addon outworld_tavern --language schinese

# Fast incremental KV + VScript LuaJIT + Panorama build & Btrfs sync (preserves compiled map .vpk outputs):
./arcade build outworld_tavern --skip-maps

# Launch Dota 2 Armory & Hero Demo ("试玩英雄"), capture customized loadouts (`-o` & `-m` required; overwrites `-o` by default),
# and sync VPK/wargame specs + rebuild `outworld_tavern` when Dota 2 quits:
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl -m auto
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl -m pair
./arcade demo-logger -o save_data/hero_demo_loadouts.jsonl -m pair --apply-only --uids CM100 EC047 EB001 -
./arcade demo-logger -o save_data/cm024.jsonl --mode pair --uids CM024

# Regenerate Outworld Tavern unit/ability KV tables, fast-rebuild the Home Sanctuary `.vmap`, or full-rebuild all 3-Location `.vmap` arenas:
.venv/bin/python addons/outworld_tavern/scripts/gen_tavern_kv.py
.venv/bin/python addons/outworld_tavern/scripts/build_dota742_maps.py --host-only && ./arcade build outworld_tavern
.venv/bin/python addons/outworld_tavern/scripts/build_dota742_maps.py && .venv/bin/python addons/outworld_tavern/scripts/build_overthrow_maps.py && ./arcade build outworld_tavern

# Workshop Tools compiler update, VConsole `--probe` launch & subscribed Steam Workshop map playback:
./arcade tools update
./arcade play --addon outworld_tavern --probe
./arcade play --workshop-id 2483181385 --map aghanim3
```

## Automated Hero Demo Skinchanger (`./arcade demo-logger`)

Every unit and commander in `outworld_tavern` displays its Roman tier (`I..VI`) or role title directly in the in-game `#unitname` header (e.g. `★ 主帅 · 马格纳斯`, `VI · 圣坛幽魂`, `II · 蛇行之石`, `◈ 时空 · 时空棱镜`). Both `-o / --output <path.jsonl>` and `-m / --mode {auto,pair}` are mandatory on every run:

- **Mode 1 (`--mode auto` — Hero-Ordered)**: Groups `--output` loadouts by `hero_npc` in appearance order:
  - **1st..Kth skin** $\rightarrow$ matching `CM*` Commander(s) (`commanders.jsonl`, including multi-kit heroes such as Kez `CM022` / `CM137`)
  - **Next skin(s)** $\rightarrow$ matching `HERO_CREEP_UNIT` `ED*` / `EC*` (`units_creeps.jsonl`; errors transactionally if none remains)
- **Mode 2 (`--mode pair` — Explicit UID Pairing)**: Prints `#1..#N` logged loadouts on normal Dota 2 exit (or immediately under `--apply-only`) and pairs them 1-by-1 with `--uids` or interactive TTY input (`CM002..138` / `CMD_<short>`, `EB001..026`, `ED001..026`, `EC001..047`, `-`/`SKIP` to skip, `q` to cancel).
- **GSI Fidelity & VPK Sync**: Resolves `items_game.txt` `"type": "model_skin"` rig material groups, suppresses `prop_null.vmdl` refits, captures Tiny `model_player3` (`tiny_04`), inspects `.vmdl_c` / `.vpcf_c` via `/usr/bin/source2viewer-cli` (with pure-stdlib `vpk_loadout_lib.py` + `VpkArchive` fallback) to sync `data/units/_vpk_cache/{model_meshgroups,econ_itemdefs,econ_vfx,wearable_act_mods,vmdl_bboxes}.jsonl` and consolidated single-row unit `.jsonl` schemas (`rig_and_vfx_rules.jsonl`), and runs `./arcade build outworld_tavern --skip-maps` (`Ctrl+C` flushes `--output` safely without mutating `data/units/`).

## Changing Hero / Unit Model Size & Recompiling Collision Hulls (`碰撞体积`)

In `outworld_tavern`, visual model scale (`SetModelScale` / KV `ModelScale`) and `CGridNav` pathfinding / unit-vs-unit / projectile / HP-bar bounds (`碰撞体积`) are driven from canonical single-row `.jsonl` specs under `addons/outworld_tavern/data/units/` and compiled into KV, Lua SoA tables, and server FFI hull setters by `./arcade build outworld_tavern --skip-maps`.

### 1. Canonical Files & Scale Fields by Unit Category

| Unit Category | UID Range | Canonical Data File | Primary Scale Field | Collision Hull Fields (`碰撞体积`) |
|---|---|---|---|---|
| **Commanders & Hero Cards** (`主帅 / 助战英雄卡`) | `CM002..CM138` (`117` Commanders across `116` unique heroes) | `addons/outworld_tavern/data/units/commanders.jsonl` | `combat.new_scale` | `combat.set_hull_radius_arg`, `combat.effective_padded_hull_radius` |
| **Unified Enemy Creeps** (`基础魔物与精英魔物`) | `ED001..ED026` (`26` Base) + `EC001..EC047` (`47` Elite) | `addons/outworld_tavern/data/units/units_creeps.jsonl` | `combat.new_scale` | `combat.set_hull_radius_arg`, `combat.effective_padded_hull_radius` |
| **Act Bosses & Sovereign** (`章节/终局首领`) | `EB001..EB026` (`26` Bosses) | `addons/outworld_tavern/data/units/units_bosses.jsonl` | `combat.new_scale` | `combat.set_hull_radius_arg`, `combat.effective_padded_hull_radius` |
| **Constructs, Props & Summons** | `HT001`, `EP002..004`, `SB001`, `DUMMY`, `SM01..04`, `UT1` | `addons/outworld_tavern/data/units/units_constructs.jsonl` | `scale` & `combat.new_scale` | `hull_radius`, `combat.set_hull_radius_arg`, `combat.effective_padded_hull_radius` |
| **Board Star-Rank Multipliers** (`1★ / 2★ / 3★`) | Deployed `CM*` Pillars | `addons/outworld_tavern/data/balance/combat_and_scaling.toml` | `starModelScale` (`[1.0, 1.0, 1.1, 1.2]`) | Multiplies dressed `baseModelScale` in `ApplyStarVisuals` (bench clamped `<= 0.96`) |

### 2. Workflow A — Change Hero Size & Auto-Recompute Collision Hull (`Recommended`)

Whenever `combat.new_scale` differs from the baseline `unit_scale_ref` cached in `data/units/_vpk_cache/vmdl_bboxes.jsonl`, `scripts/roster/` (`gen_tavern_kv.py`) automatically invokes `sync_unit_row_scale_bounds()` (`src/arcade_linux/vpk_loadout_lib.py`) during build to recompute all `7` physical/spatial bounds from the model's unscaled frame-0 `ACT_DOTA_IDLE` skeleton/mesh bounding box:

1. **`set_hull_radius_arg` & `effective_padded_hull_radius` (`CGridNav` Pathfinding & Body Collision Radius)**:
   - **Air units** (`loco == "AIR"` / `fly_z > 0`): `0.0` (uses `sep_radius` `76..116` for air flock separation)
   - **Bosses** (`EB*`): `clamp(round(28.0 + 0.22 * core_torso_r), 46, 58)`
   - **Commanders** (`CM*`): `clamp(round(19.0 + 0.17 * core_torso_r), 24, 36)`
   - **Constructs & Props** (`HT001`, `EP*`, `SB001`): explicit `hull_radius` (`120u` on `HT001` at `1.0×`, `180u` at `1.5×` Boss scale)
   - **Creeps & Ground Summons** (`ED*`, `EC*`, `SM*`): `clamp(2 * round((10.5 + 0.20 * core_torso_r - (1.0 if ranged else 0.0)) / 2), 16, 28|32)`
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
    load_vmdl_bboxes, serialize_jsonl, sync_unit_row_scale_bounds,
)

units_dir = Path("addons/outworld_tavern/data/units")
bboxes = load_vmdl_bboxes(units_dir)
scale_refs = load_unit_scale_refs(units_dir)
econ_slots = load_econ_item_slots(units_dir)

# Example: set exact `new_scale` by UID (works across commanders.jsonl, units_creeps.jsonl, units_bosses.jsonl, units_constructs.jsonl)
TARGET_SCALES = {
    "CM002": 1.05,
    "EC047": 1.12,
}

for fname in ("commanders.jsonl", "units_creeps.jsonl", "units_bosses.jsonl", "units_constructs.jsonl"):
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
        fpath.write_text(serialize_jsonl(rows), encoding="utf-8")
PY

# 2. Recompile KV (`npc_units_custom.txt` / `npc_heroes_custom.txt`), `roster_specs.lua`, VScript LuaJIT & Panorama:
./arcade build outworld_tavern --skip-maps
```

### 3. Workflow B — Manual Collision Hull Override (`Custom 碰撞体积` Outside Formula Clamps)

Notice two engine details enforced by `unit_dresser.ts` (`applyExactPaddedHull`) and `vpk_loadout_lib.py`:
1. **`unit_scale_ref` Lock**: `sync_unit_row_scale_bounds()` skips auto-overwriting `combat.*` fields **only** when `combat.new_scale` equals the unit's `ref_scale` in `data/units/_vpk_cache/vmdl_bboxes.jsonl` (`record_type == "unit_scale_ref"`). Therefore, if you want a custom manual hull radius (for example `set_hull_radius_arg = 18.0` or `42.0`, outside the default `24..36` hero clamp) to survive `gen_tavern_kv.py`, sync that UID's `unit_scale_ref` to match `combat.new_scale` first, then set `combat.set_hull_radius_arg` and `combat.effective_padded_hull_radius` to your target radius.
2. **Automatic C++ Hull Padding Compensation (`3.0u` Hero vs `0.0u` `HUGE` Creature)**: Native `CDOTA_BaseNPC_Hero` entities (`CM002..138` Commanders, Wingman Phantoms & Off-Faction Enemy Heroes) add `+3.0u` internal C++ collision padding (`GetPaddedCollisionRadius() - GetHullRadius() == 3.0`), whereas `DOTA_HULL_SIZE_HUGE` creatures (`ED*`, `EC*`, and `EB*` Bosses) add `0.0u`. You do **not** need to subtract `3.0` manually in JSONL — `applyExactPaddedHull()` in `src/vscripts/units/unit_dresser.ts` measures `livePad` at spawn/respawn/model-swap via FFI, calls `SetHullRadius(effective_padded_hull_radius - livePad)`, and invalidates the IAUS spatial cache so in-game `CGridNav` collision matches `effective_padded_hull_radius` to `0.01u`.

```bash
# Lock a manual collision hull (e.g. `EC047` scale=1.15, exact collision hull=30.0u) without formula overwrite:
.venv/bin/python - <<'PY'
from pathlib import Path
import sys
sys.path.insert(0, "src")
from arcade_linux.vpk_loadout_lib import load_jsonl, serialize_jsonl

UID, NEW_SCALE, MANUAL_HULL = "EC047", 1.15, 30.0
units_dir = Path("addons/outworld_tavern/data/units")

# 1. Update `new_scale` + manual hull fields in the unit `.jsonl`:
creeps_path = units_dir / "units_creeps.jsonl"
rows = load_jsonl(creeps_path)
for r in rows:
    if r.get("uid") == UID:
        r["combat"]["new_scale"] = NEW_SCALE
        r["combat"]["set_hull_radius_arg"] = MANUAL_HULL
        r["combat"]["effective_padded_hull_radius"] = MANUAL_HULL
creeps_path.write_text(serialize_jsonl(rows), encoding="utf-8")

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
bbox_path.write_text(serialize_jsonl(b_rows), encoding="utf-8")
PY

./arcade build outworld_tavern --skip-maps
```

### 4. Workflow C — Rebuilding `.vmdl_c` 3D Mouse-Selection / Raycast Hitbox Sets (`patch_unit_hitboxes.py`)

Source 2 automatically scales `.vmdl_c` bone hitboxes (`default`, `select_low`, `select_high`) in proportion to `SetModelScale`, so normal scale edits never require recompiling `.vmdl_c` meshes. Only if you add or modify a Valve unit model that lacks native `m_hitboxsets` (`PATCHED_MODEL_REMAP` / `ZERO_HITBOX_UNIT_MODELS` in `src/arcade_linux/vpk_loadout_lib.py` $\rightarrow$ `game/models/ot_hitbox_units/*.vmdl_c`), force-regenerate the patched `.vmdl_c` containers before building:

```bash
.venv/bin/python addons/outworld_tavern/scripts/patch_unit_hitboxes.py --force
./arcade build outworld_tavern --skip-maps
```

### 5. Mandatory `"DisableWearables" "1"` Invariant & Composite `.vmdl_c` Synthesis for `C_OP_RenderModels` Afterimages

1. **Never Set `"DisableWearables" "0"` on Any Hero (`scripts/tavern/kv_heroes.py`)**:
   - Every `npc_dota_hero_*_ot` entry in `npc_heroes_custom.txt` **must** keep `"DisableWearables" "1"` and `"Model" "models/props_gameplay/dummy/dummy_large.vmdl"`.
   - Enabling engine wearables (`"DisableWearables" "0"`) causes Dota 2's C++ client/server econ pipeline to spawn the player's equipped Steam Armory / default `dota_item_wearable` (`C_EconWearable` / `m_hMyWearables`) entities, which double-render on top of `outworld_tavern`'s custom `loadout` cosmetics (or break as soon as Valve releases new cosmetics for a previously cosmetic-less hero).
2. **Why `C_OP_RenderModels` Ability Phantoms / Afterimages Miss `prop_dynamic` Wearables**:
   - At spawn, `unit_dresser.ts` calls `hero.SetOriginalModel(spec.rig)` + `hero.SetModel(spec.rig)` and attaches `spec.w` cosmetics as Lua `prop_dynamic` children.
   - Certain C++ ability particles — such as Kez's Echo Slash (`kez_katana_echo_strike_{hero,cast_hero,cast_image}.vpcf_c`) and Falcon Rush (`kez_sai_afterimage_*.vpcf_c`) — render 3D translucent afterimages via Source 2's `C_OP_RenderModels` operator (`m_modelInput: PM_TYPE_CONTROL_POINT`, `m_bOriginalModel: true`).
   - In C++, `C_OP_RenderModels` reads **only** the target entity's root `.vmdl_c` (`m_szOriginalModelName` / `GetModelName()`) plus `m_hMyWearables`, completely ignoring Lua `prop_dynamic` children. When a hero's base rig (e.g. `kez_base.vmdl`) only contains a partial body (upper torso + head + arms) and puts legs/tail/weapons in separate wearable `.vmdl`s, the phantom would otherwise render half-naked.
3. **Canonical Fix — Build-Time Content-Addressed Composite `.vmdl_c` (`synthesize_composite_hero_vmdl`)**:
   - Instead of touching `"DisableWearables" "1"`, `RosterBuilder.add_hero_creature_npc()` (`addons/outworld_tavern/scripts/roster/builder.py`) calls `synthesize_composite_hero_vmdl()` in `addons/outworld_tavern/scripts/patch_unit_hitboxes.py` during `gen_tavern_kv.py`.
   - `synthesize_composite_hero_vmdl()` losslessly merges the skin's `rig_model` + all `loadout.items` wearable `.vmdl_c` containers into a single multi-mesh `.vmdl_c` (`game/models/ot_hitbox_units/<hero>_composite_<sha1>.vmdl_c`): unpacking older `MBUF` (VBIB) buffers into `MVTX`/`MIDX` blocks alongside modern `MVTX`/`MIDX` wearables, baking active material-group styles (`w_mg`) and bodygroup masks (`w_bg`), appending any extra cosmetic jiggle/cloth child bones, merging wearable attachments onto base `MDAT`s, preserving 64-bit `RERL` resource IDs and `MRPH` facial morph textures, and building per-mesh `[bone_remap, flex_controller_remap, fe_cloth_tail]` tables in `DATA.m_remappingTable`.
   - `builder.py` then sets `spec.rig` to the composite model and `spec.w = []` (saving `prop_dynamic` edicts while preventing double-rendering). Because the output filename hashes `(rig, mg, bgs, wearables, w_mg, w_bg)`, updating `CM022` or `CM137` with custom cosmetics in `commanders.jsonl` (even distinct sets per UID) automatically emits separate composite `.vmdl_c` files and prunes stale hashes via `prune_stale_composite_vmdls()`. To extend this to another hero whose C++ `C_OP_RenderModels` VFX exhibits partial-body phantoms, add that `hero_npc` to the `synthesize_composite_hero_vmdl` check in `scripts/roster/builder.py`.

## Gameplay and balance tuning

Edit the sources under [`addons/outworld_tavern/data/`](addons/outworld_tavern/data/). Use JSONL for independently edited rows, ordered JSON for nested definitions, and TOML for commented settings. The TOML sections `[server]` and `[shared]` control which values the HUD receives. Run `./arcade build outworld_tavern --skip-maps` to regenerate the game and UI catalogs. See the [migration plan](addons/outworld_tavern/docs/data-migration-plan.md) for the design and the [item tuning guide](addons/outworld_tavern/docs/item-potency.md) for worked examples.

| Subsystem | Source files | Key Fields & Scope |
|---|---|---|
| **Hero Card Phantom Cooldowns** (`498` `CM002..138` skills) | `addons/outworld_tavern/data/units/phantom_ability_cooldowns.jsonl` | `vpk_cd` (7.42 reference), `cd_override` (`null`, scalar seconds, or per-level `[cd1..cd4]`), `cd_mult_pct` (`100` default). Applies **only to deployed Board Wingman Phantoms** (`modifier_ot_phantom_companion`), leaving Main Commander cooldowns untouched; automatically overrides `"AbilityChargeRestoreTime"` on charge-based abilities and `"AbilityCooldown"` otherwise. |
| **Global Wingman Phantom Knobs** | `addons/outworld_tavern/data/balance/hero_card_pool.jsonl` | `phantomCastFlashSec` (`1.25`s cast + brief auto-attack window), `phantomStatShareByStar` (`[0, 48, 58, 72]`% `1★/2★/3★` Commander STR/AGI/INT, Attack Damage, Bonus AS, Spell Amp, CDR, Cast Range & AoE share; `[0, 75, 82, 90]`% Spell Amp under `机械` `27/27`), `phantomMeleeBonusAtkRange` (`350`u melee strike reach while visible), `phantomBaseCastRangeBonus` (`320`u), `phantomAutoCastCdMultPct` (`75`% global Phantom CD scale), `phantomMinAutoCastCdSec` (`0.5`s floor). |
| **Body Forge (`锻体 [N]`)** | [body_forge.toml](addons/outworld_tavern/data/balance/body_forge.toml) and [body_forge_specs.jsonl](addons/outworld_tavern/data/balance/body_forge_specs.jsonl) | TOML sets progression, XP, odds, costs and masteries. The 34 records define 16 stat affixes, 8 legendary effects and 10 faction keystones. |
| **Factions and ability overhauls** | [factions.json](addons/outworld_tavern/data/units/factions.json) and [ability_overhauls.json](addons/outworld_tavern/data/balance/ability_overhauls.json) | Faction identity, visuals and synergy tiers. The Forge keystones supply ultimate titles. Each ability uses its target ID unless it specifies a runtime override. |
| **Dire Heart (`HT001`) & Creep Promotion** | `addons/outworld_tavern/data/encounters/dire_heart_and_creeps.jsonl` | `DIRE_HEART_RULES` (`model_scale: 1.0`, `boss_model_scale: 1.5`, `wave_interval_sec: 6.5`, `boss_wave_interval_mult: 0.5`, `min_wave_interval_sec: 0.8`, `boss_teleport_interval_sec`, `alive_cap`, HP/armor scaling) + `ELITE_CREEP_PROMOTION_RULES` (`ED001..026` $\rightarrow$ `EC001..047` kill-promotion rules). |
| **Bosses, Mirage & Sovereign** | `addons/outworld_tavern/data/encounters/boss_and_gauntlets.jsonl` | `BOSS_COMBAT_RULES` (`EB001..026` Menace poise/DR/tenacity, Sovereign 3-Phase Authority thresholds, `SB001` crystal & rupture tuning) + `MIRAGE_RULES` (`durationSec`, HP/damage multipliers, previewed spell transformation and fallback rewards). |
| **Combat, economy, OMG and director** | `addons/outworld_tavern/data/balance/{combat_and_scaling,economy_and_shop,omg_and_bazaar,director_curves}.toml` | Attribute scaling, item potency, trial rewards, shop economy, Bazaar prices, director valuation and target times. The schedule and enemy scaling come from [campaign_rounds.jsonl](addons/outworld_tavern/data/encounters/campaign_rounds.jsonl). |
| **Ability mutations** | [Pool and weights](addons/outworld_tavern/data/omg/ability_mutator_pools.jsonl) · [Compatibility and descriptions](addons/outworld_tavern/src/vscripts/shared/omg_mutation_shared.ts) | 23 single-level rules. Per-recipient flags and native events determine eligibility. See the [complete reference](addons/outworld_tavern/docs/ability-mutators-and-modifiers.md) and [encounter edicts](addons/outworld_tavern/docs/encounter-modifiers.md). |
| **AI Flight & Tactical Utility (`10 Hz` IAUS)** | `addons/outworld_tavern/data/ai/{tactical_flight_rules,ability_cast_specs,item_cast_specs}.jsonl` | `AI_FLIGHT_RULES` (`enter_flight_hp_pct: 0.34`, burst/TTD flight triggers, re-engage HP thresholds, dwell/lease timers), `AI_TACTICAL_TUNING` (steering, dodge, focus-fire & item-micro thresholds), plus `1,022` ability & item cast specs. |
| **Shop items and historical relics (`[F4]`)** | [shop.json](addons/outworld_tavern/data/items/shop.json) and [historical.json](addons/outworld_tavern/data/items/historical.json) | 76 shop items including the four Forge purchases and 77 historical items. Edit stats, effects, engine links and potency policies together. The [value index](addons/outworld_tavern/docs/item-values.md) links to each item. |
| **Item economy** | [item_balance_profiles.jsonl](addons/outworld_tavern/data/items/item_balance_profiles.jsonl) | Each purchase has a price (`purchaseGold`), director valuation (`combatValue`) and enemy tier (`enemyAvailabilityTier`). Only extra tags need to be listed. |

Effective Wingman Phantom auto-cast cooldown (displayed live on `#OtSlot0..2`, card hover tooltips, and the `1/3/9`-copy skill choice popup, with star share $S_\star \in \{0.48, 0.58, 0.72\}$):

$$\text{CD}_{\text{phantom}} = \max\!\left(\text{phantomMinAutoCastCdSec},\ \text{BaseOrOverride} \times \frac{\text{cd\_mult\_pct}}{100} \times \frac{\text{phantomAutoCastCdMultPct}}{100}\right) \times \big(1 - \min(0.75,\, S_\star \times \text{CDR}_{\text{CM}})\big)$$

The Phantom learns a basic spell at one copy, gains a transformation on that spell at three copies and drafts its ultimate at nine. If no rule fits, the learned spell remains playable. The Phantom cooldown comes from its own tuning and inherited Commander cooldown reduction.

The [Skill Bazaar](addons/outworld_tavern/data/balance/omg_and_bazaar.toml) offers complete transformations on Q, W, E and R. Each skill holds one. Attaching one costs 190 Score on a basic and 240 on an ultimate. Replacing it costs 25. Check the hover comparison before replacing a combination partner. The four passive slots have a separate price schedule.

At rounds 7, 14, 21 and 28 the Mirage door previews one compatible transformation. Victory fills the previewed empty slot. If all eligible slots already carry rules, the fifth Bazaar cell holds an optional free replacement through refreshes for that market. Changing the target spell forfeits that offer. Without a legal alternative, victory grants an extra 200 Score and one star shard, subject to the shard cap. Elite and boss edicts are independent encounter rules.

Sandbox bookmarks keep the learned ability. The importer translates old variants to their corresponding single-level rule, folds rotation into the combo finisher and drops retired or incompatible effects. New saves use only canonical identifiers such as `lina_dragon_slave:M03`.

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

After a TSTL bump, diff the generated Lua (gitignored, so snapshot `addons/outworld_tavern/game/scripts/vscripts/` before upgrading and `diff -r` after) and verify affected flows in-game.

## `outworld_tavern` Architecture

- **Unified UIDs & Data-Oriented (`DoD`) Roster/Dresser Pipeline**: Roster data in `data/units/` (`CM002..138`: `117` Commanders & Tavern Hero Cards [`1` chosen Main Commander + `116` Hero Cards across `116` unique playable heroes incl. `2` Kez kits `CM022` + `CM137`, `0` Multi-Faction Invokers, `10` 2-char Factions (`圣堂 / 森林 / 虫巢 / 亡灵 / 恶魔 / 机械 / 暗影 / 蛮族 / 深海 / 星界`), and Roman Tiers `I..VI`]; `73` unified `100% BADGUYS` Enemy Creeps [`0` allied creeps; `26` `ED001..026` Base Creeps + `47` `EC001..047` Elite Creeps] backing `6`-Tier Off-Faction `CM*` Real-Hero Encounters, continuous `HT001` Dire Heart waves (`dire_heart_spawner.ts`), & `CREEP_WAVE` trials; `26` Bosses [`13` `EB001..013` `TANK` + `13` `EB014..026` `<= 50%` HP `ASSASSIN` twins]; and `11` `HT001` / `EP002..004` / `SB001` / `DUMMY` / `SM01..04` / `UT1` Constructs, Props & Summons) compile via `gen_tavern_kv.py` into flat UID-keyed `roster_specs.lua` (pre-merged `rbg`/`wbg` bodygroups, pre-baked `am` activity modifiers, integer `flags` bitmasks, and `wi` wearable-slot VFX indices) driving `IsServer()`-gated `entindex` `UnitStateSoA` (`0..16382` + safe entity/item teardown in `unit_roster_bridge.ts`), `DresserSoA` (`unit_dresser.ts`), `EnemyStatBaker` / `FurArmyGuard` (`core/{enemy_stat_baker,fur_army_guard}.ts`), attribute-to-Spell-Amp & independent **Item Potency (`器威`)** scaling (`shared/attr_damage_scaling_shared.ts`), and `10 Hz` `512`-slot `TeamSpatialCache` IAUS AI (`iaus_core.ts`, `1,022` `AI_CAST_SPECS` + `tactical_flight_rules.jsonl` + micro/kit drivers).
- **3-Pillar Hero Cards, `1..6` Match Faction Pool, 4-Passive + Birth-Only OMG, `1.25s` Attacking Wingman Phantoms, 3D Sanctuary Shrines (`[N]` & `[F7]`) & 10-Set Pure Commander Armory (`[F9]`)**: Streamlined static-DOM 4-layer Panorama (`hud_faction_select` with `1..6` enabled match faction stepper [default `5`: Commander's faction + `4` random] & direct inspector hover preview, `#OtRoundPill` folding active encounter telemetry with `0` win/loss forecast simulation badges, `#OtManualCmBtn` manual Commander AI toggle & `#OtResetHeroSelectBtn` Sandbox Hero-Select reset, `tavern/` + `warroom/` + `shared/{ui_helpers,armory_ui_shared,mutator_ui_shared,extra_stats_shared}.ts`, `data/ui/hud_fontsizes.kv` -> `ot_fontsizes_generated.css` `@define fs_*` tokens, `0` `$.CreatePanel` churn, concise plain-Chinese copy) pairs `3` equal-height `Z = 272u` Sanctuary Triangle Podium Pillars + `8` `暂存区` bench stacks (`1..9` single-stack hero copies per slot, `[0, 3, 3, 6, 9, 9, 9]` tavern copy caps, `[6, 15, 27]` faction synergies culminating in `10` `27/27` Faction Ultimate Keystones) with `PhantomMutatorDraftEngine` (strict own-kit `x = 1/3/9` skill choice popups + configurable `phantom_ability_cooldowns.jsonl` powering up to `3` item-less, invincible `2 Hz` invisible Wingman Phantoms that flash visible for `1.25s` on cast to briefly auto-attack while inheriting star-scaled `48% / 58% / 72%` of Main Commander's STR/AGI/INT, Attack Damage, Bonus Attack Speed, Spell Amp, CDR, Cast Range `+320u`, AoE & All-Dmg % + Commander's Aghanim's Scepter/Shard blessings), `8`-slot Main-Commander OMG (`4` Passive Slots `[被动1..4]` with bought `[被动2..4]` shown as independent skills at `#abilities` indices `>= 6`, plus one optional transformation per birth `Q/W/E/R` spell across 23 ability mutations [`ALL_MUTATOR_INDICES`] and `175` hero ability overhauls in the Score-only `[F7]` Skill Bazaar accessed via the 3D `Obscene Eye Ball` Tormentor Shrine at `(-1080, +110)`, clickable `#OtScorePill`, or `[F7]`, with 1-step `#OtTwUndoBtn` revert), `BodyForgeEngine` (`body_forge.toml` and `body_forge_specs.jsonl`, accessed via the 3D Golden Hero Effigy at `(-780, -210)` or `[N]`: sole Hero XP source via `fixedXpPerForge`, `16` Stat Affixes, `8` Legendary Effects, `10` Keystones, `锻体等级 I–V`, `200g` rerolls, `150分` Score `锻体令` exchanges), `442` `ot_u_*` unit abilities (`UnitEventHub`), `153` Gold `[F4]` Shop Items (`76` Shop Items + `77` Historical Relics across `61` custom `item_lua` classes using clean official Dota 2 Chinese names), `#OtDpsMeter` source/damage-taken/healing breakdown, and `SquadArmoryManager` + `CommanderItemSets` (`10` shared-reference Commander Item Sets `set_0..set_9` + `#OtItemSetQuickBar` + innate Aghs Scepter/Shard + `5` Gold Consumed Blessings + `120`-slot [`4×30`] War-Chest).
- **3-Location Session Terrain Architecture & 34-Round 5-Act Campaign**: `outworld_tavern.vmap` bakes the `[-1744..+1744] × [-920..+760]` Home Tavern Sanctuary `(0, 0, 128)` alongside `2` per-session pre-mounted submaps inside `±16,384u` `CGridNav` (`0` `UnloadSpawnGroupByHandle` calls, full arena vision from combat start): **West `(-10880, 0)`** locks `1` startup-selected official Valve 7.42 `10,624 × 7,040u` terrain (`ot_biome_0..10.vmap` via `build_dota742_maps.py`, `+ot_terrain_skin` / `./arcade play --terrain <skin>`, decoupled from factions & `R34`) for all `6`-Tier Off-Faction `CM*` Real-Hero Encounters (`hero_encounter_tiers.jsonl`, procedural `8`-archetype `[F4]`/Neutral loadouts, up to four compatible spell transformations per leader, `<= 50%` HP TI2022 Assassin Twin on Tiers `III..VI`, continuous `1.0×` `HT001` Dire Heart Mainspring waves), `4` Pre-Timewarp Act Boss Encounters (`R6, R13, R20, R27` from `EB001..010` + `EB014..023` `ASSASSIN` twins + `1.5×` Boss-scaled `HT001` Dire Heart Mainspring with faster wave cadence & periodic teleport), and 2-Stage `R34` Final Sovereign (Stage 1 `EB011` Puppet King + `EB024` twin -> Stage 2 `EB012` Bane + `EB013` Enigma Void Sovereign Duo + `EB025`/`EB026` twins, with `1.5×` `HT001` Dire Heart, `SB001` Phase-2 Crystal, and 3-Phase `modifier_ot_sovereign_authority`); **East `(+10880, 0)`** mounts the unified Overthrow 3 8-Octa Arena (`ot_biome_11.vmap` [`OVERTHROW_GARDENS` / `ot3_gardens_duo`] via `build_overthrow_maps.py`, per-biome `models/ot_terrains/biome_0..11/`, `0`-edict swaying trees & GPU-instanced groundcover with `0` `ent_dota_tree`) shared by clear-triggered `CREEP_WAVE` (`限时刷金关`) farming encounters in Acts 1–2 and `4` Overthrow Timewarped Milestone + 4-Act Bazaar rounds (`R7, R14, R21, R28` offering a 2-Door choice between `MILESTONE_GAUNTLET` [`限时刷分关`] and `MIRAGE` Commander Self-Duel [`主帅镜像挑战`]), driven by sawtooth R1–R34 scaling and Kalman/KKT `AmonDirector`.

## Repository Layout

```text
dota2-arcade-linux/
├── AGENTS.md                     # Studio invariants, architecture map & build guardrails
├── arcade                        # Unified CLI: build, play, demo-logger, vmap, tools
├── pyproject.toml                # Pure Python 3.11+ stdlib package definition (`0` external runtime deps)
├── package.json                  # Node toolchain: typescript, typescript-to-lua, @moddota/*-types, esbuild
├── src/arcade_linux/             # Launcher, self-healing Workshop Tools updater, VConsole, demo_logger, skinchanger, vpk_loadout_lib, unified VpkArchive & AHB/LKV bridge
└── addons/
    └── outworld_tavern/          # "幽冥酒馆：虚空试炼" (data/, scripts/, src/{vscripts,panorama,shared}/, content/, game/)
```
