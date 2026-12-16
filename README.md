# dota2-arcade-linux

The toolkit and each addon use [separate Git repositories](REPOSITORIES.md). Restore the addons under `addons/` before building them.

This Linux toolkit builds and runs local Dota 2 Arcade addons and subscribed Workshop maps. Its game, **Outworld Tavern · 幽冥酒馆：虚空试炼**, is a single-player campaign. Lead one of 108 Commanders (107 hero NPCs, grouped by Dota's four primary attributes) through 34 rounds across five acts with a `4+2` skill bar (Q/W/E/D basics, R/F ultimates, fixed birth innate and two extra passive slots), 17 dedicated Act Boss pairs and non-default Dire/Radiant lane, mega, siege, Diretide, Hulk, Nemestice Event & Dark Carnival PvE base/elite creeps drawn randomly from unified tier-appropriate pools with unique abilities (plus Warlock Golem/Familiar wildcards). Draft skills, equip boss relics and decide which enemy traits to face now or leave for the boss.

[Project rules](AGENTS.md) · [Campaign guide](addons/outworld_tavern/docs/gameplay-overhaul.md) · [Data authoring](addons/outworld_tavern/docs/data-authoring.md) · [Runtime guide](addons/outworld_tavern/docs/runtime.md)

For the four-act campaign, see [Lotus Ascent](addons/lotus_ascent/README.md) and the [route comparison](addons/lotus_ascent/docs/four-routes.md). Run `./arcade build lotus_ascent --vis`, then `./arcade play --addon lotus_ascent --map lotus_caravan --launch-mode direct --runtime proton --renderer dx11 --no-build`. Standalone climbs are `lotus_ascent`, `lotus_infernal`, `lotus_astral` and `lotus_abyss`.

## Performance first

Performance is our top priority. When two designs deliver the same player experience, choose the faster one. Outworld Tavern [records invested attributes](addons/outworld_tavern/docs/static-stats.md) when the build changes so combat can reuse calculated Spell Amp and Item Potency without querying live stats four times a second.

Review every new or changed mechanic against those records. For example, a temporary Strength buff can change combat stats while leaving invested Strength unchanged. If a design risks invalidating the records, needs periodic queries or leaves that distinction unclear, [bring the trade-off to the user](AGENTS.md#performance-first) with the expected cost and a recommended alternative. Wait for their decision before implementing the affected mechanic.

## Balance changes

Put every balance choice in a local file under [data](addons/outworld_tavern/data/). This includes costs, probabilities, thresholds, effect amounts, limits and exceptions. Give each value one source, explain its units and validate it during the build. Use the generated settings or the server's quote in game logic, tooltips and previews. A designer should be able to rebalance a mechanic by editing data and rebuilding, without changing code.

The [round draft and Skill Bazaar](addons/outworld_tavern/docs/forge-and-bazaar.md#round-skill-draft) share [omg_and_bazaar.toml](addons/outworld_tavern/data/balance/omg_and_bazaar.toml). The [authoring guide](addons/outworld_tavern/docs/data-authoring.md#balancing-the-skill-draft) explains how to adjust one skill, a whole tier or a round's offers.

## Setup and build

Run commands from the repository root. The studio uses CachyOS and Hyprland. The launcher can use a system Python 3.11+ or the checkout's `.venv`. The [Python package](pyproject.toml) uses the standard library. Reading Source 2 resources also needs the system libraries `liblz4` and `libzstd`.

| Task | Requirements |
| --- | --- |
| Compile the addon | Steam with Dota 2 installed, Proton and its matching Steam Linux Runtime, Windows Workshop Tools compilers, Node.js and pnpm |
| Generate missing Commander portraits | `uv`, `source2viewer-cli`, the native SkiaSharp codec and EGL with OpenGL 3.3. The [portrait renderer](addons/outworld_tavern/docs/COMMANDER_PORTRAITS.md) declares its own Python packages. |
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

For catalog generation alone, run `.venv/bin/python addons/outworld_tavern/scripts/gen_tavern_kv.py`. This also writes the [item value index](addons/outworld_tavern/docs/item-values.md) and can render missing portraits. It does not complete the build or sync.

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

The sanctuary occupies the center. One western 7.42 terrain and the eastern Overthrow arena mount at startup. The [terrain diagram](addons/outworld_tavern/docs/ARCADE_TERRAIN.svg) and [runtime layout](addons/outworld_tavern/src/vscripts/data/battleground_layout.ts) describe the locations.

## Manual play and live testing

**No scripted tests:** Scripted/mocked offline test suites (`tests/`, Node/LuaJIT/Python mock harnesses) are strictly forbidden. Structural and data invariants are enforced by the build-time validators (`./arcade build outworld_tavern --skip-maps`), and gameplay, rendering, and runtime behavior are verified strictly through live Dota 2 testing — either by the user directly or via explicitly user-authorized live testing in-game.

These commands launch the client. Agents run them only on explicit request. Keep builds, resource compiler runs and clients sequential. Leave Dota 2 video settings untouched.

```bash
./arcade play --addon outworld_tavern --runtime proton --renderer dx11
```

The command selects the studio's DXVK baseline explicitly. Without the runtime and renderer flags, the [launcher](src/arcade_linux/local_bridge.py) uses automatic selection. Use `--runtime native` with Vulkan for native Linux. Defaults include `--mode sandbox`, `--language schinese`, `--terrain random` and LAN mode. Use `--normal` for progression with separate records and sandbox controls disabled. A named terrain such as `--terrain reef` fixes the western stage for the session.

| Control | Action |
| --- | --- |
| **技能战利品** during round rewards | Choose one of five native skills and a highlighted slot, or skip. The first card is free. A pass banks a redraw for a later round. |
| **N** or golden effigy (**锻体属性**) | Exchange Score for Forge Tokens, spend tokens, choose a stat or effect and earn Commander XP |
| **F4** | Buy equipment with gold (**金币**) |
| **换** on an eligible hero door | Preview an [edict exchange](addons/outworld_tavern/docs/encounter-modifiers.md#exchanging-an-edict) (**敌方词缀**). Win to change the boss edict and give up the displayed route bonus. |
| **开局目标** during preparation | Let the AI choose, prioritize the enemy leader or prioritize the Dire Heart |
| **F7**, the Score counter or the Tormentor shrine (**技能集市**) | Buy or replace a mutation (**技能改造**) for an equipped skill, including the fixed innate |
| **F8** | Start the selected encounter |
| **F9** or a relic pillar (**军械库**) | Manage equipped gear, stored relics, the war chest and ten sets (**配装**) that reference owned items |

Equip up to three [boss relics](addons/outworld_tavern/docs/boss-relics.md) on the left, right and rear sanctuary pillars. All three are active. Each set remembers them separately from physical gear. Inspect the next boss on the doors or in F9. The finale draws three distinct pairs you have yet to defeat.

The opening round starts with your Commander's own kit (Q/W/E basics, R ultimate and fixed birth innate, with empty D, F and two extra passive slots ready to fill). Choose one of five skills or pass. Earn the first [skill draft](addons/outworld_tavern/docs/forge-and-bazaar.md#round-skill-draft) by completing that round. On ordinary rounds, choose Forge Tokens or gold first. On milestones, settle the challenge and choose a skill before **F7** opens. The last draft follows the Sovereign fight and leads to the victory report.

For subscribed maps, `./arcade list-workshop` lists installed IDs and maps. Use `./arcade play --workshop-id ID --map NAME` with an entry from the list. The local service handles AHB/1 requests and LKV/1 storage. The bridge can forward outbound HTTP requests. `--allow-origin` restricts destinations. See the [CLI](src/arcade_linux/cli.py) and [third-party notices](src/arcade_linux/THIRD_PARTY_NOTICES.md).

## Relic appearances

Use the BR identifier shown in F9. Offline relic mode reads the installed courier catalog and changes only the [appearance assignments](addons/outworld_tavern/data/items/relic_appearances.json). It runs without a Dota session or capture file.

```bash
./arcade demo-logger -m relic --list
./arcade demo-logger -m relic --search '雪枭'
./arcade demo-logger -m relic --show BR005
./arcade demo-logger -m relic --set BR005 --courier 10164 --form ground --dry-run
./arcade demo-logger -m relic --set BR005 --courier 10164 --form ground
./arcade demo-logger -m relic --undo BR005
```

See the [appearance guide](addons/outworld_tavern/docs/data-authoring.md#replacing-a-relic-model) for fitting, variants and batch changes.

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
| Preparing the Commander | [Equipment, services and contracts](addons/outworld_tavern/docs/shop-and-challenges.md) · [Commanders and bosses](addons/outworld_tavern/docs/commanders-and-bosses.md) · [Forge and Bazaar](addons/outworld_tavern/docs/forge-and-bazaar.md) |
| Skills and encounters | [Choosing mutations](addons/outworld_tavern/docs/mutators-and-edicts.md) · [Spell rules](addons/outworld_tavern/docs/ability-mutators-and-modifiers.md) · [Encounter edicts](addons/outworld_tavern/docs/encounter-modifiers.md) |
| Equipment | [Item design](addons/outworld_tavern/docs/item-design.md) · [Potency](addons/outworld_tavern/docs/item-potency.md) · [Boss relics](addons/outworld_tavern/docs/boss-relics.md) |
| Combat stats | [Invested attributes](addons/outworld_tavern/docs/static-stats.md) · [Heroes](addons/outworld_tavern/docs/static-stats-heroes.md) · [Equipment](addons/outworld_tavern/docs/static-stats-items.md) · [Encounters](addons/outworld_tavern/docs/static-stats-encounters.md) |
| Models and cosmetics | [Wearable animation](addons/outworld_tavern/docs/WEARABLE_ANIMATIONS.md) · [Ambient effects](addons/outworld_tavern/docs/AMBIENT_COSMETICS.md) · [Spell visuals](addons/outworld_tavern/docs/ABILITY_COSMETICS.md) · [Cast effects](addons/outworld_tavern/docs/HERO_CAST_EFFECTS.md) |
| HUD and rendering | [HUD implementation](addons/outworld_tavern/docs/HUD_RENDERING.md) · [Terrain guide](addons/outworld_tavern/docs/ARCADE_TERRAIN.md) · [Commander portraits](addons/outworld_tavern/docs/COMMANDER_PORTRAITS.md) |
