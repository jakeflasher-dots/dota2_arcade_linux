# Branch and worktree layout

This project uses a **single GitHub remote** (`origin`) with independent orphan branches:

- **`main`** tracks only the Linux Arcade launcher/toolkit (`src/arcade_linux/`, including `skinchanger` and shared `mapgen/` helpers, `arcade`, workspace toolchain manifests, and shared docs). Root [`.gitignore`](.gitignore) ignores `/addons/`.
- **`addons/<name>`** (for example, `addons/lotus_ascent`, `addons/model_viewer`, `addons/stamina_lab`, `addons/outworld_tavern`) is an independent **orphan branch** whose **branch root maps directly to `addons/<name>/`** (no nested `addons/<name>/` path prefix inside the branch). Each addon branch tracks **only the source code and authored data** inside that folder.

Mount addon branches locally inside `addons/` as linked **`git worktree`** checkouts (sharing one `.git` object store) or as independent `--single-branch` clones. A `main` commit records no addon commit pointers.

## Branch naming and GitHub rules

| Branch pattern | Role | Notes |
| --- | --- | --- |
| `main` | Linux Arcade launcher, `skinchanger`, shared `mapgen` libs & workspace docs | Default branch on GitHub |
| `addons/<name>` | Canonical source-only branch for `addons/<name>/` | Independent orphan history; protect from deletion & force-push |
| `wip/<name>/<topic>` or `feat/<name>/<topic>` | Feature/experiment branch off `addons/<name>` | **Never** use `addons/<name>/<topic>` — Git's `files` ref backend rejects sub-paths under an existing ref file `refs/heads/addons/<name>` |

Open addon pull requests targeting `base: addons/<name>` ← `compare: wip/<name>/<topic>` (GitHub cannot open PRs between unrelated orphan branches and `main`). Protect `main` and `addons/*` with a GitHub Repository Ruleset blocking branch deletion and force-pushes.

## Cloning and mounting addons

### 1. Lightweight launcher clone (`main` only)

Clone only `main` so you do not fetch every addon's history upfront:

```bash
git clone --single-branch -b main https://github.com/jakeflasher-dots/dota2_arcade_linux.git dota2-arcade-linux
cd dota2-arcade-linux
git config worktree.useRelativePaths true
```

### 2. Mount an existing addon branch on demand

Fetch only the addon branch you need and attach it at `addons/<name>/` as a linked worktree:

```bash
git remote set-branches --add origin addons/lotus_ascent
git fetch origin addons/lotus_ascent
git worktree add --track -b addons/lotus_ascent addons/lotus_ascent origin/addons/lotus_ascent
```

Repeat for any other addon (`addons/stamina_lab`, `addons/model_viewer`, `addons/outworld_tavern`). Using `worktree.useRelativePaths = true` writes relative links (`gitdir: ../../.git/worktrees/<name>`) so moving the workspace folder never breaks mounted addons.

If you prefer completely isolated `.git` state per addon (separate stash and GC, at the cost of no cross-addon object deduplication), you can instead run:

```bash
git clone --single-branch -b addons/model_viewer https://github.com/jakeflasher-dots/dota2_arcade_linux.git addons/model_viewer
```

### 3. Start a new addon branch

Create a new orphan worktree directly under `addons/` and add its source-only `.gitignore` before staging files:

```bash
git worktree add --orphan -b addons/your_addon addons/your_addon
# Create addons/your_addon/.gitignore, README.md, and source files, then:
git -C addons/your_addon add .gitignore README.md
git -C addons/your_addon commit -m "Initial your_addon source"
git -C addons/your_addon push -u origin addons/your_addon
```

## Day-to-day inspection and worktree hygiene

Run commands from the toolkit root with `-C` for each addon worktree:

```bash
git worktree list
git status --short --branch
git -C addons/lotus_ascent status --short --branch
git -C addons/stamina_lab status --short --branch
git -C addons/model_viewer status --short --branch
git -C addons/outworld_tavern status --short --branch
```

Paths after `-C addons/<name>` are relative to that addon's root (for example, `git -C addons/lotus_ascent log --follow -- src/vscripts/commander.ts`).

Keep these worktree safety rules in mind:

- **Do not use `git stash` across worktrees.** `refs/stash` is shared repository-wide across `main` and all mounted `addons/*` worktrees; commit WIP changes on a `wip/<name>/<topic>` branch instead.
- **Never run `git clean -ffdx` at the repository root.** Plain `git clean -fdx` skips nested repositories/worktrees, whereas `-ffdx` deletes `addons/`!
- **Mounted branches are checkout-locked at root.** Running `git checkout addons/<name>` at the repository root fails safely when that branch is mounted in `addons/<name>/`, protecting `main` from accidental clobbering.
- **Shared visibility.** All branches on one GitHub repository share the same Public/Private visibility. If an addon ever needs separate visibility, push its root-aligned orphan branch directly to a separate remote (`git push other-remote addons/<name>:main`) with zero history rewrite.

## Source-only tracking policy

Because every branch shares one GitHub repository and object store, **every `addons/<name>` branch must track source code and authored data only**:

- **Track:** hand-authored TypeScript/Lua/Python/Panorama XML/CSS/KV/TOML/JSON/JSONL/Markdown source files, hand-authored `.vpcf`/`.vmat`/`.vsndevts`, compact authored media required by the build, and the addon's `.gitignore`, `README.md`, and `AGENTS.md`.
- **Never track:** compiled Source 2 outputs (`.vpk`, `.vmdl_c`, `.vtex_c`, `.vmat_c`, `.vpcf_c`, `.vxml_c`, `.vcss_c`, `.vjs_c`, `.vsnd_c`), script-generated `.vmap`/`.dmx`/TS/Lua/KV/CSS/localization artifacts, build stamps/caches, or raw capture/reference dumps (`references/`, `.mp4`, raw screenshots/archives).
- **Stay well below GitHub's 100 MiB per-file hard limit.** Externalize large optional art or reference packs (e.g., via GitHub Releases tarballs) rather than committing them into Git history.

## Standalone addon builds

Shared Source 2 DMX/VMAP, terrain inlay, texture, and HUD typography helpers live in `src/arcade_linux/mapgen/` on `main`, so addons do not import Python modules across sibling `addons/*` directories. Note that regenerating `stamina_lab`'s Stage 3 Lair highland mesh from scratch (`scripts/lair_highlands.py`) still reads generated `ot_biome_9.vmap` and `biome_9/terrain_blend_q*.dmx` from `addons/outworld_tavern/content/`; incremental `--skip-maps` builds need no sibling addon.
