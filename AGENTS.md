# Working on dota2-arcade-linux

This repository manages the Linux Arcade toolkit, `skinchanger`, shared Source 2 `mapgen` libraries, and all Dota 2 custom addons on a **single GitHub remote** (`origin`) using independent orphan branches. Use this file for shared project rules, [README.md](README.md) for setup and commands, and [REPOSITORIES.md](REPOSITORIES.md) for branch/worktree commands. Addon-specific gameplay rules live in each addon's own `README.md` / `AGENTS.md` on its `addons/<name>` branch (for example, [Outworld Tavern AGENTS.md](addons/outworld_tavern/AGENTS.md)).

## 0. Repository, branch, and source-only governance

- **Single remote, orphan addon branches:**
  - `main` tracks **only** the Linux Arcade launcher/toolkit (`src/arcade_linux/`, including `skinchanger` and `mapgen/`, `arcade`, workspace toolchain manifests, and shared docs). Root `.gitignore` ignores `/addons/` so `main` commits never record addon files or submodule pointers.
  - Each addon lives on an independent orphan branch named **`addons/<name>`** (e.g., `addons/lotus_ascent`, `addons/stamina_lab`, `addons/model_viewer`, `addons/outworld_tavern`) whose **branch root maps directly to `addons/<name>/`** (no nested `addons/<name>/` wrapper directory inside the branch).
  - Mount addons locally inside `addons/<name>/` using linked **`git worktree`** checkouts (with `git config worktree.useRelativePaths true`) or `--single-branch` clones.
- **Branch naming (avoid ref-path collisions):**
  - Keep `addons/<name>` as the canonical integration branch for that addon (protected on GitHub against deletion and force-push).
  - Name feature/experiment branches **`wip/<name>/<topic>`** or **`feat/<name>/<topic>`**. **Never** create `addons/<name>/<topic>` — Git's `files` ref backend rejects sub-paths beneath an existing ref file `refs/heads/addons/<name>`.
- **Strict source-only tracking on every `addons/<name>` branch:**
  - Because all branches share one GitHub object store, **never commit** compiled Source 2 outputs (`.vpk`, `.vmdl_c`, `.vtex_c`, `.vmat_c`, `.vpcf_c`, `.vxml_c`, `.vcss_c`, `.vjs_c`, `.vsnd_c`), script-generated `.vmap`/`.dmx`/TS/Lua/KV/CSS/localization artifacts, build caches, or heavy raw recordings/reference dumps (`references/`, `.mp4`, raw screenshots/archives).
  - Keep every tracked file well below GitHub's 100 MiB hard limit. Maintain per-addon `.gitignore` rules before staging new generated paths.
- **Git worktree safety:**
  - Scope every Git command explicitly: run `git ...` at the root for `main`, and `git -C addons/<name> ...` for an addon branch.
  - **Never use `git stash` across worktrees** (`refs/stash` is shared repo-wide across `main` and all mounted addons); use WIP commits on `wip/<name>/<topic>` instead.
  - **Never run `git clean -ffdx` at the repository root** — it deletes mounted `addons/*` worktrees.
- **Documentation ownership:** Keep root `README.md` and `AGENTS.md` on `main` focused on the launcher, `skinchanger`, shared `mapgen` libraries, branch governance, and universal Source 2 / toolchain invariants. Put addon-specific gameplay mechanics and design locks inside each addon's own `README.md` / `AGENTS.md` on `addons/<name>`.

## Performance first

**Performance is the highest engineering priority.** Consider alternative designs as well as implementation details. When options deliver equivalent gameplay and results, choose the one with the lowest runtime cost.

Prefer event-driven logic over periodic polling (avoid 4 Hz or fixed-interval live stat/entity scans). In addons that maintain invested-attribute ledgers and combat snapshots (such as Outworld Tavern's [attribute ledger](addons/outworld_tavern/src/vscripts/core/attribute_bonus_ledger.ts) and [static stats](addons/outworld_tavern/docs/static-stats.md)), trace how every new or changed mechanic starts, changes, and expires; keep temporary effects out of invested attributes and reuse stored Spell Amp / Item Potency snapshots.

If a mechanic could conflict with those records, needs periodic live queries, or has unclear performance interactions, **ask the user to decide before implementing that part**. Explain the gameplay impact and expected runtime cost, recommend the fastest viable alternative, and wait for their choice.

## Balance belongs in local data

Make every gameplay tuning value editable under the target addon's `data/` directory. Keep prices, weights, limits, thresholds, reward amounts, wave/stage parameters, and per-skill exceptions in local catalogs or TOML files. Document units, ranges, and how to disable an option. Reject invalid combinations in the build generator with an explicit error (`ValueError`, never `assert`). Read generated catalogs or server quotes everywhere a value affects play or appears in the HUD. Keep tunable defaults out of runtime code, UI text, and generator fallbacks.

## 1. Workflow

- Use the session's default model and tools unless the user specifies otherwise. When delegation is available and useful, split independent work into clear scopes. Coordinate edits and give one agent responsibility for the build. Work in the current session when delegation is unavailable.
- The studio baseline is CachyOS with Hyprland and Windows Dota 2 under Proton DX11/DXVK. Native Linux with Vulkan is the fallback. The launcher defaults to Sandbox and Simplified Chinese. Never change the user's Dota 2 video settings.
- **Compile only.** After code or data changes in an addon, run `./arcade build <addon_name> --skip-maps` from the repository root (`pnpm run build:tavern` is equivalent for `outworld_tavern`). After changes affecting `src/arcade_linux/` (including `mapgen/` or `skinchanger`), verify each affected mounted addon (`lotus_ascent`, `stamina_lab`, `outworld_tavern`, `model_viewer`). For map builder changes, regenerate the affected maps and use the [map build commands](README.md#map-builds). Documentation-only edits need no build.
- **No scripted or offline tests (STRICT).** Never create, keep, or run scripted/mocked offline test suites (`tests/`, Node `.cjs` harnesses, LuaJIT mock scripts, `pytest`/`unittest`, or simulated engine/Panorama doubles). Verify logic directly from code, enforce structural invariants in the real build-time generators, and leave runtime/rendering/gameplay verification strictly to the user's live-game testing or explicitly user-authorized live testing in Dota 2.
- Unless the user explicitly requests them, skip post-build checks, asset or bytecode inspections, Dota 2 launches, screenshots, and stress benchmarks. Serialize builds, `resourcecompiler.exe` runs, and Dota clients. A clean compile establishes build success only.
- **Always use `source2viewer-cli` for Source 2 assets and VPKs (STRICT).** Whenever inspecting, listing, extracting, or decompiling Valve VPKs (`pak01_dir.vpk`, Workshop VPKs) or compiled Source 2 resources (`.vmdl_c`, `.vpcf_c`, `.vmat_c`, `.vtex_c`, `.vwrld_c`, `.vsndevts_c`, native KV/localization), **always use `/usr/bin/source2viewer-cli`** (or the `research/scripts/s2v` wrapper). Never hand-roll ad-hoc Python binary parsers, guess VPK paths/structures, or rely on unverified assumptions when `source2viewer-cli` can inspect or decompile the exact installed asset directly.
- Pin `typescript` to the exact peer required by `typescript-to-lua` in [pnpm-lock.yaml](pnpm-lock.yaml) (`typescript 6.0.2` + `typescript-to-lua 1.37.3`). Do not use `pnpm up -L`, `pnpm update --latest`, or TypeScript 7.
- Edit authored data and generators, never generated outputs. Shared Source 2 map/HUD Python libraries live in `src/arcade_linux/mapgen/` on `main` (`dmx_v9_codec`, `home_sanctuary_vmap`, `terrain_inlay`, `map_helpers`, `hud_typography`); keep addons free of Python imports across sibling `addons/*` directories. Local `research/`, `save_data/`, and `assets_in_use/` remain untracked and provide context only.

## 2. World and combat

- Mount submaps with `DOTA_SpawnMapAtPosition`. **Never call `UnloadSpawnGroupByHandle`** — it can deadlock the Linux client while rebuilding the entity manifest. Use static or client trees with `ent_fow_blocker_node`, no baked `ent_dota_tree`, and Dota lights without `CLightComponent`.
- Keep LuaJIT functions below 95 locals and 45 upvalues. Preserve `@reloadable`, cycle-free registries, narrow runtime host boundaries, and deterministic random streams. Use explicit errors in Python build scripts instead of `assert`.
- Call namespace exports directly. TSTL can compile `Ns.fn?.(...)` on `import * as Ns` to a nil function. Preserve the server and client modifier contract in `src/vscripts/addon_game_mode_client.ts` (including client registration of modifiers affecting targeting/denying/HUD state). Guard server APIs with `IsServer()`.
- Keep entity state in server-side `UnitStateSoA` and visibility in `nodraw_lease.ts` where used. Never monkey-patch `CDOTA_BaseNPC`. Never call raw `UTIL_Remove` on items or casters with live modifier references.
- Keep Panorama layered from static DOM and state through predicates to feature panels and entrypoints. Use preallocated XML pools, no root XML ID, no runtime `$.CreatePanel` churn, no `blur()` or `clip-path`. Keep active HUD JavaScript under 1.5 MB and **interactive controls** at `y < 756`.
- For addon-specific combat, roster, progression, and HUD locks, follow that addon's own `AGENTS.md` / `README.md` (e.g., [Outworld Tavern AGENTS.md](addons/outworld_tavern/AGENTS.md), [Lotus Ascent README](addons/lotus_ascent/README.md), [Stamina Lab README](addons/stamina_lab/README.md)).
