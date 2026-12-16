# dota2-arcade-linux

Linux toolkit, launcher, build pipeline, shared Source 2 mapgen library, and Hero Demo / Courier `skinchanger` for developing and running local Dota 2 Arcade addons and subscribed Workshop maps on Linux (Proton DX11/DXVK or native Vulkan).

## Repository and branch organization

This project is managed on a **single GitHub remote** (`origin`) with independent orphan branches (see [REPOSITORIES.md](REPOSITORIES.md) and [AGENTS.md](AGENTS.md)):

- **`main`** contains **only** the Linux Arcade launcher/toolkit (`src/arcade_linux/`, including `skinchanger` and shared `mapgen/` build helpers, `arcade`, Python/Node toolchain config, and shared docs).
- **`addons/<name>`** is an independent, **source-only orphan branch** whose root maps directly to `addons/<name>/`. Each addon tracks only the source code and authored data inside its folder — never compiled VPKs, generated Lua/JS/KV/VXML outputs, or raw reference captures.

| Branch | Mount path | Role | Docs |
| --- | --- | --- | --- |
| `main` | `.` (repo root) | Linux Arcade launcher, Workshop Tools bridge, incremental builder, `mapgen` libs & `skinchanger` | [REPOSITORIES.md](REPOSITORIES.md) · [AGENTS.md](AGENTS.md) |
| `addons/lotus_ascent` | `addons/lotus_ascent/` | Four-act Slay-the-Spire Dota adventure campaign (**Lotus Ascent**) | [README](addons/lotus_ascent/README.md) |
| `addons/stamina_lab` | `addons/stamina_lab/` | Three-stage combat & encounter prototype (**Arena / Twin-Heart Fortress / Lair**) | [README](addons/stamina_lab/README.md) |
| `addons/model_viewer` | `addons/model_viewer/` | In-game Source 2 creature & cosmetic model/activity viewer | [README](addons/model_viewer/README.md) |
| `addons/outworld_tavern` | `addons/outworld_tavern/` | Modular Prep + Single-Arena gameplay testbed (**Outworld Tavern · 幽冥酒馆：虚空试炼**) | [README](addons/outworld_tavern/README.md) · [AGENTS.md](addons/outworld_tavern/AGENTS.md) |

Addon-specific gameplay design, data authoring, and rules live inside each `addons/<name>` branch (`README.md`, `AGENTS.md`, `docs/`), keeping `main` focused on the shared Linux toolkit and `skinchanger`.

## Performance first

Performance is our top priority across the launcher and every addon. When two designs deliver the same player experience, choose the faster, event-driven one and avoid periodic live stat/entity polling. When an addon maintains invested-attribute ledgers or combat snapshots (such as Outworld Tavern's [static stats](addons/outworld_tavern/docs/static-stats.md)), review every mechanic against those records and [bring trade-offs to the user](AGENTS.md#performance-first) before implementing polling or conflicting paths.

## Balance changes

Put every gameplay balance choice in local data files under the relevant addon's `data/` directory (costs, probabilities, thresholds, effect amounts, limits, optional mechanic toggles, and exceptions). Give each value one source, document its units, and validate it during the build so designers can rebalance by editing data and rebuilding without changing code.

## Setup and build

Run commands from the repository root. The studio baseline is CachyOS and Hyprland. The launcher uses system Python 3.11+ or the checkout's `.venv`, with the [Python package](pyproject.toml) relying strictly on the standard library (`liblz4` and `libzstd` system libraries are required for Source 2 resource reading).

| Task | Requirements |
| --- | --- |
| Clone launcher + mount addons | Git 2.48+ (for relative worktrees), see [REPOSITORIES.md](REPOSITORIES.md) |
| Compile an addon | Steam with Dota 2 installed, Proton and its matching Steam Linux Runtime, Windows Workshop Tools compilers, Node.js and pnpm |
| Regenerate map geometry | Local unpacked map sources under untracked `research/unpacked/` (see each addon's terrain guide) |

### 1. Clone `main` and mount addons on demand

```bash
git clone --single-branch -b main https://github.com/jakeflasher-dots/dota2_arcade_linux.git dota2-arcade-linux
cd dota2-arcade-linux
git config worktree.useRelativePaths true

# Mount any addon branch into addons/<name>/ as a linked git worktree:
git remote set-branches --add origin addons/lotus_ascent
git fetch origin addons/lotus_ascent
git worktree add --track -b addons/lotus_ascent addons/lotus_ascent origin/addons/lotus_ascent
```

### 2. Provision the local toolchain

```bash
python3 -m venv .venv
pnpm install --frozen-lockfile
./arcade tools update --if-needed
```

Keep Steam running for Workshop Tools DLC import when provisioning compilers for the first time.

### 3. Build an addon

For routine code, data, and UI changes, **compile only** (skips map compilation):

```bash
./arcade build <addon_name> --skip-maps
# Examples:
./arcade build lotus_ascent --skip-maps
./arcade build stamina_lab --skip-maps
./arcade build outworld_tavern --skip-maps
./arcade build model_viewer --skip-maps
```

Use `./arcade build <addon_name>` (without `--skip-maps`) whenever map geometry changes or when setting up a playable install for the first time. The [builder](src/arcade_linux/workshop.py) runs addon codegen, compiles VScript with TypeScriptToLua (LuaJIT), bundles Panorama TypeScript with esbuild, compiles changed Source 2 resources via `resourcecompiler.exe`, and syncs the addon into Dota 2 using Btrfs reflinks where supported (falling back to copying).

Keep the TypeScript version in [package.json](package.json) pinned to the exact TypeScriptToLua peer in [pnpm-lock.yaml](pnpm-lock.yaml): **TypeScript 6.0.2** and **TypeScriptToLua 1.37.3**. The [pnpm peer exceptions](pnpm-workspace.yaml) apply only to the two ModDota declaration packages. The [workflow](AGENTS.md#1-workflow) applies to toolchain changes too.

## Map builds

Shared DMX/VMAP, terrain inlay, texture, and HUD typography builders live in `src/arcade_linux/mapgen/` on `main`. Include maps in `./arcade build <addon_name>` whenever map builders or terrain geometry change:

- **Lotus Ascent:** `./arcade build lotus_ascent --vis`, then `./arcade play --addon lotus_ascent --map lotus_caravan --launch-mode direct --runtime proton --renderer dx11 --no-build`. Standalone climbs are `lotus_ascent`, `lotus_infernal`, `lotus_astral`, and `lotus_abyss`.
- **Stamina Lab:** `./arcade build stamina_lab`, then `./arcade play --addon stamina_lab --map stamina_lab --runtime proton --renderer dx11 --no-build`. (Full rebuild of Stage 3 Lair highlands reads generated `ot_biome_9.vmap` / `biome_9` blends from `addons/outworld_tavern/content/`.)
- **Outworld Tavern:** After sanctuary geometry changes, run `.venv/bin/python addons/outworld_tavern/scripts/build_dota742_maps.py --host-only && ./arcade build outworld_tavern`. For a full geometry rebuild from `research/unpacked/official_dota2_742_maps/` and `research/unpacked/2760533777_overthrow_3/`, run `build_dota742_maps.py`, `build_overthrow_maps.py`, and `./arcade build outworld_tavern` in sequence.
- **Model Viewer:** Run `.venv/bin/python addons/model_viewer/scripts/patch_creep_models.py` once to generate `game/models/mv_patched/*.vmdl_c` from `pak01_dir.vpk`, then `./arcade build model_viewer`.

## Manual play and live testing

**No scripted tests:** Scripted/mocked offline test suites (`tests/`, Node/LuaJIT/Python mock harnesses) are strictly forbidden. Structural and data invariants are enforced by the build-time validators (`./arcade build <addon> --skip-maps`), and gameplay, rendering, and runtime behavior are verified strictly through live Dota 2 testing — either by the user directly or via explicitly user-authorized live testing in-game.

These commands launch the client. Agents run them only on explicit request. Keep builds, resource compiler runs, and clients sequential. Leave Dota 2 video settings untouched.

```bash
# Play a local addon (explicit Proton DX11/DXVK baseline; use --runtime native for Linux Vulkan):
./arcade play --addon <addon_name> --runtime proton --renderer dx11

# List and play subscribed Steam Workshop maps through the local AHB/1 + LKV/1 bridge:
./arcade list-workshop
./arcade play --workshop-id <ID> --map <NAME>
```

Without `--runtime` and `--renderer`, the [launcher](src/arcade_linux/local_bridge.py) uses automatic selection. The local bridge handles AHB/1 requests and LKV/1 storage (`--allow-origin` restricts outbound HTTP forwarding). See the [CLI](src/arcade_linux/cli.py) and [third-party notices](src/arcade_linux/THIRD_PARTY_NOTICES.md).

## Skinchanger (`./arcade skinchanger`)

In `auto` and `pair` modes, `skinchanger` launches Dota 2 Hero Demo (or Demo Courier with `--addon lotus_ascent -m courier`), saves customized loadouts to JSONL, and applies them to the selected addon's roster after a clean exit. Both `-o` and `-m` are required for `auto`/`pair`. **Capture replaces the output file by default** — choose a fresh path outside `addons/` (such as `save_data/session.jsonl`) or pass `--append`. Applying a session runs the incremental build unless `--no-build` is set.

```bash
./arcade skinchanger -o save_data/session.jsonl -m auto
./arcade skinchanger --addon lotus_ascent -m courier
./arcade skinchanger -o save_data/session.jsonl -m pair --apply-only --uids CM100 EB001 -
./arcade skinchanger -m relic --help
```

- **Auto** assigns captured hero loadouts in capture order to matching roster targets and rejects groups with more outfits than targets.
- **Pair** maps one target UID per row interactively or via `--uids` (`-` skips a row).
- **Apply only** replays an existing session file without launching Dota 2. An interrupted capture skips automatic application.

## Reference guides (mounted addons)

| Addon | Where to start |
| --- | --- |
| **Toolkit & branches** | [Branch & worktree guide](REPOSITORIES.md) · [Project rules](AGENTS.md) · [CLI](src/arcade_linux/cli.py) |
| **Lotus Ascent** | [README](addons/lotus_ascent/README.md) · [Four routes](addons/lotus_ascent/docs/four-routes.md) · [Encounters](addons/lotus_ascent/docs/encounters.md) · [Courier plan](addons/lotus_ascent/docs/courier-plan.md) |
| **Stamina Lab** | [README](addons/stamina_lab/README.md) · [Stages & layout](addons/stamina_lab/docs/stages.md) · [Fortress models](addons/stamina_lab/docs/fortress-models.md) |
| **Model Viewer** | [README](addons/model_viewer/README.md) |
| **Outworld Tavern** | [README](addons/outworld_tavern/README.md) · [AGENTS.md](addons/outworld_tavern/AGENTS.md) · [Data authoring](addons/outworld_tavern/docs/data-authoring.md) · [Runtime](addons/outworld_tavern/docs/runtime.md) |
