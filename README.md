# dota2-arcade-linux

The toolkit and each addon use [separate Git repositories](REPOSITORIES.md). Restore the addons under `addons/` before building them.

This Linux toolkit builds and runs local Dota 2 Arcade addons and subscribed Workshop maps. It hosts the Slay-the-Spire adventure backbone [Lotus Ascent](addons/lotus_ascent/) and the trimmed modular gameplay testbed **Outworld Tavern · 幽冥酒馆：虚空试炼** ([addons/outworld_tavern/](addons/outworld_tavern/)). Outworld Tavern packages 108 Commanders (107 hero NPCs grouped by Dota's four primary attributes), a `4+2` skill bar (Q/W/E/D basics, R/F ultimates, fixed birth innate and two extra passive slots), 125 hero ability overhauls, 157 custom/classic items with Item Potency, 17 passive Boss Relics, 17 dedicated Act Boss kits/rigs, deduplicated `ED*`/`EC*` PvE creeps, 15 curated combat Edicts, Body Forge (`N`), Skill Bazaar (`F7`, 25 mutators), and smart small-grid micro AI inside a lean Prep + Single-Arena shell ready to port into Lotus Ascent.

[Project rules](AGENTS.md) · [Data authoring](addons/outworld_tavern/docs/data-authoring.md) · [Runtime guide](addons/outworld_tavern/docs/runtime.md)

For the three-act mountain climb backbone, see [Lotus Ascent](addons/lotus_ascent/README.md) and the [route comparison](addons/lotus_ascent/docs/four-routes.md). Run `./arcade build lotus_ascent --vis`, then `./arcade play --addon lotus_ascent --map lotus_caravan --launch-mode direct --runtime proton --renderer dx11 --no-build`. Standalone climbs are `lotus_ascent`, `lotus_infernal`, `lotus_astral` and `lotus_abyss`.

## Performance first

Performance is our top priority. When two designs deliver the same player experience, choose the faster one. Outworld Tavern [records invested attributes](addons/outworld_tavern/docs/static-stats.md) when the build changes so combat can reuse calculated Spell Amp and Item Potency without querying live stats four times a second.

Review every new or changed mechanic against those records. For example, a temporary Strength buff can change combat stats while leaving invested Strength unchanged. If a design risks invalidating the records, needs periodic queries or leaves that distinction unclear, [bring the trade-off to the user](AGENTS.md#performance-first) with the expected cost and a recommended alternative. Wait for their decision before implementing the affected mechanic.

## Balance changes

Put every balance choice in a local file under [data](addons/outworld_tavern/data/). This includes costs, probabilities, thresholds, effect amounts, limits, optional mechanic toggles (`[server.optionalMechanics]` in [combat_and_scaling.toml](addons/outworld_tavern/data/balance/combat_and_scaling.toml)) and exceptions. Give each value one source, explain its units and validate it during the build. Use the generated settings or the server's quote in game logic, tooltips and previews. A designer should be able to rebalance a mechanic by editing data and rebuilding, without changing code.

The [round draft and Skill Bazaar](addons/outworld_tavern/docs/forge-and-bazaar.md#round-skill-draft) share [omg_and_bazaar.toml](addons/outworld_tavern/data/balance/omg_and_bazaar.toml). The [authoring guide](addons/outworld_tavern/docs/data-authoring.md#balancing-the-skill-draft) explains how to adjust one skill, a whole tier or a round's offers.

## Setup and build

Run commands from the repository root. The studio uses CachyOS and Hyprland. The launcher can use a system Python 3.11+ or the checkout's `.venv`. The [Python package](pyproject.toml) uses the standard library. Reading Source 2 resources also needs the system libraries `liblz4` and `libzstd`.

| Task | Requirements |
| --- | --- |
| Compile the addon | Steam with Dota 2 installed, Proton and its matching Steam Linux Runtime, Windows Workshop Tools compilers, Node.js and pnpm |
| Regenerate geometry | The [terrain guide](addons/outworld_tavern/docs/ARCADE_TERRAIN.md) describes the local source archives and map layout. |

For a new development checkout, create the Python environment if needed, install the locked Node dependencies and provision the compiler tools. The tools updater can request Steam depots. Keep Steam running for the Workshop Tools DLC import.

```bash
python3 -m venv .venv
pnpm install --frozen-lockfile
./arcade tools update --if-needed
```

For routine code, data and UI changes, **compile only**.

```bash
./arcade build outworld_tavern --skip-maps
```

`pnpm run build:tavern` runs the same command. The [builder](src/arcade_linux/workshop.py) regenerates changed catalogs, compiles VScript with TypeScriptToLua (LuaJIT), bundles the five Panorama entrypoints (`hud_catalogs`, `hud_commander_select`, `hud_tavern`, `hud_omg_forge`, `tooltip_ot_title_text`) with esbuild, compiles changed Source 2 resources and syncs the addon to Dota 2. Sync uses reflinks where supported and falls back to copying. The incremental command skips the map directories. Use `./arcade build outworld_tavern` to include maps, including when setting up a playable install for the first time.

For catalog generation alone, run `.venv/bin/python addons/outworld_tavern/scripts/gen_tavern_kv.py`. It does not complete the build or sync.

Keep the TypeScript version in [package.json](package.json) pinned to the exact TypeScriptToLua peer in [pnpm-lock.yaml](pnpm-lock.yaml). The locked pair is TypeScript 6.0.2 and TypeScriptToLua 1.37.3. The [pnpm peer exceptions](pnpm-workspace.yaml) apply only to the two ModDota declaration packages. Use targeted updates that preserve the compiler match. The [workflow](AGENTS.md#1-workflow) applies to toolchain changes too.

## Map builds

After a sanctuary geometry change, regenerate the host and include maps in the build.

```bash
.venv/bin/python addons/outworld_tavern/scripts/build_dota742_maps.py --host-only &&
  ./arcade build outworld_tavern
```

For a full geometry rebuild, the scripts read local inputs under `research/unpacked/official_dota2_742_maps/` and `research/unpacked/2760533777_overthrow_3/`. Run the generators and compiler in sequence.

```bash
.venv/bin/python addons/outworld_tavern/scripts/build_dota742_maps.py &&
  .venv/bin/python addons/outworld_tavern/scripts/build_overthrow_maps.py &&
  ./arcade build outworld_tavern
```

At runtime, Outworld Tavern mounts Home Tavern Prep at `(0, 0, 128)` and the combat Arena (`ot_biome_11`) at `(+10880, 0)`. The map builders and shared DMX/stonework helpers remain on disk because `addons/lotus_ascent/` imports them at build time.

## Manual play and live testing

**No scripted tests:** Scripted/mocked offline test suites (`tests/`, Node/LuaJIT/Python mock harnesses) are strictly forbidden. Structural and data invariants are enforced by the build-time validators (`./arcade build outworld_tavern --skip-maps`), and gameplay, rendering, and runtime behavior are verified strictly through live Dota 2 testing — either by the user directly or via explicitly user-authorized live testing in-game.

These commands launch the client. Agents run them only on explicit request. Keep builds, resource compiler runs and clients sequential. Leave Dota 2 video settings untouched.

```bash
./arcade play --addon outworld_tavern --runtime proton --renderer dx11
```

The command selects the studio's DXVK baseline explicitly. Without the runtime and renderer flags, the [launcher](src/arcade_linux/local_bridge.py) uses automatic selection. Use `--runtime native` with Vulkan for native Linux.

| Control | Action |
| --- | --- |
| **#OtRoundPill** top bar (`小怪战` / `英雄战` / `首领战`) | Launch a Creep, Hero, or Act Boss arena fight from Home Tavern Prep, or toggle `自动战斗 / 手动控制` AI |
| **技能战利品** after combat victory | Choose one of five native skills and a highlighted slot, or pass to bank a redraw |
| **N** (**锻体属性**) | Exchange Score for Forge Tokens, spend tokens, choose a stat or effect and earn Commander XP |
| **F4** | Buy equipment with gold (**金币**) across 11 active physical slots (`0–8, 15, 16`) and 5 permanent Blessings |
| **F7** (**技能集市** + **首领遗物**) | Buy or replace a mutation (**技能改造**) for an equipped skill, and equip up to 3 passive [boss relics](addons/outworld_tavern/docs/boss-relics.md) |

For subscribed maps, `./arcade list-workshop` lists installed IDs and maps. Use `./arcade play --workshop-id ID --map NAME` with an entry from the list. The local service handles AHB/1 requests and LKV/1 storage. The bridge can forward outbound HTTP requests. `--allow-origin` restricts destinations. See the [CLI](src/arcade_linux/cli.py) and [third-party notices](src/arcade_linux/THIRD_PARTY_NOTICES.md).

## Hero Demo loadouts

In auto and pair modes, `demo-logger` launches Hero Demo, saves customized loadouts to JSONL and applies them to the roster after a successful exit. Both `-o` and `-m` are required. **Capture replaces the output file by default.** Choose a fresh path or use `--append`. Applying a session can change tracked unit data and caches, then runs the incremental build unless you pass `--no-build`.

```bash
./arcade demo-logger -o save_data/session.jsonl -m auto
```

- **Auto** assigns each hero's loadouts in capture order to matching `CM*` records first, then eligible `ED*` or `EC*` records. It rejects a group with more outfits than targets.
- **Pair** takes one target per row, either interactively or via `--uids`. Use a roster UID, a Commander alias such as `CMD_axe`, or `-` to skip. An explicitly assigned tank also outfits its assassin twin unless that twin has its own assignment.
- **Apply only** reads an existing session without launching the client. For a four-row file, use `./arcade demo-logger -o save_data/session.jsonl -m pair --apply-only --uids CM100 EC047 EB001 -`. An interrupted capture skips automatic application.

See [unit scale, hulls and model fitting](addons/outworld_tavern/docs/runtime.md#unit-scale-and-collision) before editing a roster row by hand.

## Reference guides

| Topic | Where to start |
| --- | --- |
| Progression and skills | [Forge and Bazaar](addons/outworld_tavern/docs/forge-and-bazaar.md) · [Spell rules and mutations](addons/outworld_tavern/docs/ability-mutators-and-modifiers.md) |
| Equipment | [Item design](addons/outworld_tavern/docs/item-design.md) · [Potency](addons/outworld_tavern/docs/item-potency.md) · [Boss relics](addons/outworld_tavern/docs/boss-relics.md) |
| Combat stats | [Invested attributes](addons/outworld_tavern/docs/static-stats.md) · [Heroes](addons/outworld_tavern/docs/static-stats-heroes.md) · [Equipment](addons/outworld_tavern/docs/static-stats-items.md) · [Temporary effects](addons/outworld_tavern/docs/temporary-effects-and-polling.md) |
| Models and cosmetics | [Wearable animation](addons/outworld_tavern/docs/WEARABLE_ANIMATIONS.md) · [Ambient effects](addons/outworld_tavern/docs/AMBIENT_COSMETICS.md) · [Spell visuals](addons/outworld_tavern/docs/ABILITY_COSMETICS.md) · [Cast effects](addons/outworld_tavern/docs/HERO_CAST_EFFECTS.md) |
| HUD and rendering | [HUD implementation](addons/outworld_tavern/docs/HUD_RENDERING.md) · [Terrain guide](addons/outworld_tavern/docs/ARCADE_TERRAIN.md) |
