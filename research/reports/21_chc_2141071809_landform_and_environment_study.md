# Deep Engineering & Landform Study: *CUSTOM HERO CLASH* (Workshop `2141071809`)

- **Workshop ID**: `2141071809` (*CUSTOM HERO CLASH* / *乱战先锋*)
- **Archive Source**: `/home/jakeshea/.local/share/Steam/steamapps/workshop/content/570/2141071809/2141071809.vpk` (`521.22 MiB`, `7,168` VPK entries, published `2026-10-07`)
- **Unpacked Lookup Cache**: [`research/unpacked/2141071809_custom_hero_clash/`](../unpacked/2141071809_custom_hero_clash/) (`34 MB` lean cache, `14` decoded nested map VPKs)
- **Reproducible Unpacker**: [`research/scripts/unpack_2141071809_custom_hero_clash.py`](../scripts/unpack_2141071809_custom_hero_clash.py) (`2.69s`, `0` errors)
- **Companion QoL & UI Report**: [Report `22` — CHC `2141071809` QoL & UI Study](22_chc_2141071809_qol_and_ui_study.md)
- **Target Integration Files (`outworld_tavern`)**:
  - [`addons/outworld_tavern/scripts/landform_erosion.py`](../../addons/outworld_tavern/scripts/landform_erosion.py)
  - [`addons/outworld_tavern/scripts/ecotone_kits.py`](../../addons/outworld_tavern/scripts/ecotone_kits.py)
  - [`addons/outworld_tavern/scripts/gen_outworld_vmap.py`](../../addons/outworld_tavern/scripts/gen_outworld_vmap.py)

---

## 1. Executive Summary & 14-Map Binary Inventory

*CUSTOM HERO CLASH* (`2141071809`) is one of the highest-polish arena/brawler custom games on the Dota 2 Workshop. Binary inspection of all **14 nested map VPKs** (`.vwrld_c`, `.vwnod_c`, `.vents_c`, `.vhcg_c`, `.gnv`, and `.vgrass_c`) coupled with a CRC-verified cross-check against vanilla `game/dota/pak01_dir.vpk` yields three headline findings for `outworld_tavern`:

1. **`98.7%` Pure Vanilla `pak01_dir.vpk` Asset Reuse (`782 / 792` Map Assets)**: Out of `792` unique `.vmdl`, `.vmat`, and `.vpcf` paths referenced across all 14 compiled maps, **`782` (`98.7%`) exist directly inside vanilla `pak01_dir.vpk`** with **zero workshop model/material overrides** (`9` custom portal/healing `.vpcf`s + `1` typo string `"L3maps/journey_assets/cards/card_grass_journey_001.vmat"` in `duos.vgrass`). Every cliff, retaining wall, boulder, bridge, waterfall, tree, 3D grass tuft, flower card, and wildlife creature in CHC is **100% ready to use in `outworld_tavern` today with zero custom asset bloat**.
2. **Flat Zero-Basin Combat Pads Framed by Crisp `128u`-Stepped Multi-Tier Massifs**: CHC never allows smooth erosion slopes or bowl curvature onto combat floors (`<= 0.0–4.0u` internal floor relief, **zero interior trees/rocks**), and never smooths non-walkable mountains into gentle mounds. Instead, `64–256u` outside the walkable edge, `.vhcg` jumps in crisp **`128u` Hammer tile-grid terraces** (`Z = 128 -> 256 -> 320 -> 384u` in `ffa`/`duos`; **5 stacked tiers `Z = 0 -> 384 -> 512 -> 640 -> 768 -> 896 -> 1024u`** in `enfos`), clad in stacked TI10 `400u` cliffs, Journey `128/256/384u` walls, tilted Dawnbreaker mossy boulders, and **`prop_dynamic_client_fadeout`** (`1,106` instances in `enfos`!) so towering southern/rim architecture fades smoothly instead of occluding heroes.
3. **High-Dynamic-Range Sun + Sky Fill + Passing Cloud Gobo Formula (`light_scale = 5.0` / `ambient_scale = 1.75` / `tonemap = 0.25..4.0`)**: Every CHC map uses pure Dota 2 lighting (`0` CS2/Alyx `CLightComponent` entities) driven by **`light_scale_day = 5.0`** (`color = [194, 181, 181]`), **`ambient_scale_day = 1.75`** (`ambient_color = [84, 142, 254]`), lifted luminous shadows (`shadow_scale_day = 0.60`, `[184, 212, 248]`), steep `66°` sun pitch, drifting cloud shadows (`effects/light_clouds_00`, `cloudscale = 6500`), and `env_tonemap_controller` (`0.25..4.0`) — explaining why CHC's flat stone floors and foliage canopies pop with dramatic sunlit contrast where our current `light_scale = 1.32` / omitted cloud gobo looks flatter.

### 1.1 Complete 14-Map Binary Taxonomy (`decoded/maps/`)

| # | Nested Map VPK | Size | Role / Mode | GridNav Cells (`64u`) & Span | Walkable (`0x01`) | Cliff Massif (`0x14`) | `.vhcg` Height Range (`Z`) | Entities / `ent_dota_tree` / `ambient_creatures` | `.vwnod` Scene / Prop Aggregates / `.vgrass` |
| :-: | :--- | ---: | :--- | :--- | ---: | ---: | :--- | :--- | :--- |
| 1 | `maps/ffa.vpk` | `22.67 MB` | `DefaultMap` (10P Solo: 10 Biomes + Hub + `center_pvp`) | `357×259` (`22,848×16,576u`) | `7.73%` (`7,146`) | `88.81%` (`82,037`) | `-1,664 .. +2,112u` (arenas `128u`, plateau `320u`) | `1,064` ents / `500` trees / `74` creatures | `793` scene / `3,758` agg / `77 KB` (`24` mats) |
| 2 | `maps/demo.vpk` | `22.67 MB` | 2P Sandbox Twin of `ffa` | `357×259` (`22,848×16,576u`) | `7.73%` (`7,146`) | `88.81%` (`82,037`) | `-1,664 .. +2,112u` (identical to `ffa`) | `1,064` ents / `500` trees / `74` creatures | `793` scene / `3,758` agg / `77 KB` (`24` mats) |
| 3 | `maps/duos.vpk` | `15.25 MB` | 12P (`6×2` Duos: 6 Arenas + Moated `center_pvp` + Hub) | `335×358` (`21,440×22,912u`) | `5.84%` (`7,006`) | `91.40%` (`109,611`) | `-3,234 .. +392u` (arenas `128–160u`, rims `256–384u`) | `550` ents / `251` trees / `46` creatures | `4,153` scene (`3,647` 3D grass!) / `3,239` agg / `54 KB` |
| 4 | `maps/demo_duos.vpk` | `15.16 MB` | 4P Sandbox Twin of `duos` | `335×358` (`21,440×22,912u`) | `5.84%` (`7,006`) | `91.40%` (`109,611`) | `-3,234 .. +392u` (identical to `duos`) | `548` ents / `251` trees / `46` creatures | `4,153` scene / `3,239` agg / `54 KB` (`7` mats) |
| 5 | `maps/enfos.vpk` | `17.33 MB` | **Flagship 5-Tier Mountain Map** (2-Lane Defense + 2 Colosseums) | `336×256` (`21,504×16,384u`) | `26.24%` (`22,575`) | `36.28%` (`31,208`) | **`0 .. +1,024u`** (`0/384/512/640/768/896/1024u`) | **`3,479` ents** / **`1,726` trees** / **`184` creatures** / **`1,106` fadeout** | `690` scene / **`7,372` agg** / **`2.28 MB`** (`7` mats) |
| 6 | `maps/6v6.vpk` | `10.90 MB` | 12P (`6v6` Summer Lane/Colosseum) | `496×416` (`31,744×26,624u`) | `54.22%` (`111,880`) | `41.58%` (`85,794`) | `-1,216 .. +256u` (`97.3%` flat `<=4u`!) | `624` ents / `454` trees / `21` creatures | `1,303` scene (`853` 3D grass!) / `664` agg / `0` `.vgrass` |
| 7 | `maps/squads.vpk` | `10.87 MB` | 4-Team Squads (4 Jungle/Journey Arenas + Central PvP) | `320×192` (`20,480×12,288u`) | `19.37%` (`11,899`) | `41.15%` (`25,280`) | `-256 .. +128u` (`-256/-128/0/+128u` terraces) | `1,158` ents / `474` trees / `70` creatures / `142` fadeout | `573` scene / `2,624` agg / `829 KB` (`23` mats) |
| 8 | `maps/prefabs/duos_arena_radiant.vpk` | `1.07 MB` | Canonical Single-Arena Prefab | `40×32` (`2,560×2,048u`) | `76.88%` (`984`) | `18.12%` (`232`) | `0 .. +264u` (`0` moat, `16–128u` floor, `256u` rim) | `62` ents / `33` trees / `2` creatures | `102` scene / `0` agg / `63 KB` (`4` mats) |
| 9–14 | `collection/spin_glow`, `duel_win`, `end_game_test`, `test_scene`, `ui/event_golden_glow`, `wizard_mana_buff` | `8.5–10.9 KB` | Panorama `DOTAScenePanel` 3D UI Backdrops | None (`0` terrain) | — | — | Camera + Particle rigs only | `4–31` ents (`point_camera` + `info_particle_system`) | `0` meshes |

---

## 2. Landform & Multi-Tier Mountain Anatomy

### 2.1 How CHC Pairs Flat Zero-Basin Combat Pads with Dramatic Stacked Highlands

Across all playable CHC maps (`ffa`, `duos`, `enfos`, `6v6`, `squads`, and `prefabs/duos_arena_radiant`), radial `.vhcg` heightfield profiling around every `info_target` arena center (`center_1..10`, `center_pvp`, `center_base`) reveals a **strict two-regime elevation contract**:

```mermaid
flowchart LR
    subgraph Floor["Regime 1: Flat Combat / Plaza Floor (0..768u)"]
        F1["Canonical Floor Z (e.g. Z = 128u or 512u)"]
        F2["Internal Sub-Cell Relief: 0.0u .. 4.0u (Zero Bowl/Basin)"]
        F3["0 Trees, 0 Boulders, 0 Blocking Pillars Inside Pad"]
    end
    subgraph Rim["Regime 2: Crisp 128u-Stepped Highland Rim (768..2300u)"]
        R1["Step 1 (+128u / +192u): Retaining Wall / TI10 Cliff + Rim Shrubs"]
        R2["Step 2 (+256u / +384u): Stacked TI10 Cliff + Tilted Mossy Boulders + Woodland Canopy"]
        R3["Step 3 (+512u+): Karst Pinnacles (1.5-2.5x) + Waterfall Chasm + Client-Fadeout Columns"]
    end
    Floor -->|"Sharp GridNav 0x01 -> 0x14 Step"| Rim
```

1. **Zero-Basin Flat Combat Pads (`rel_med = 0.0u .. 4.0u`)**:
   - In `duos.vpk` (`center_1`, `center_2`, `center_3`, `center_base`), the `r <= 512u` combat floor has **median internal sub-cell relief `0.0u .. 0.4u`** locked at `Z = 128.0u` (`144.0u` raised ring).
   - In `squads.vpk` (`center_3`), the combat floor is locked at `Z = -128.0u` with **`rel_med = 0.4u`**.
   - In `6v6.vpk`, **`97.31%` of all walkable cells have `<= 4.0u` internal relief** (`p50 = 0.0u`, `p90 = 0.0u`).
   - In `prefabs/duos_arena_radiant.vpk`, the entire inner arena floor sits at `Z = 16.0u` (`rel_med = 0.4u`), ringed by a shallow `Z = 0.0u` lotus/fish water moat (`-16u` drop — crisp wet shoreline without sunken pit walls!) before stepping sharply up to `Z = 128u` and `Z = 256u` Journey walls.
2. **Crisp `128u` Tile-Grid Mountain Steps Outside Walkable Bounds (`_dotatilegrid_stepheight = 128`)**:
   - Inspecting `worldspawn` in `enfos.vpk`, `squads.vpk`, and `duos_arena_radiant.vpk` confirms CHC builds terrain on Valve's **`128u` vertical tile grid** (`_dotatilegrid_stepheight = "128"`, `_dotatilegrid_heightshift = "128"` or `"256"`).
   - In **`ffa.vpk`**, all 10 PVE arenas sit at **`Z = 128.0u`** and step **immediately `+192u` (`Z = 128 -> 320u`)** at `r = 768..896u` into a massive, continuous highland plateau (`88.81%` of the map is `0x14` cliff massif at `Z = 320..448u`, crowned by a `Z = 2,048..2,112u` summit zone and incised by `-122u .. -756u` waterfall chasms!).
   - In **`enfos.vpk`** (the richest multi-tier mountain composition in the archive), CHC stacks **five distinct terrace shelves** across `1,024u` of vertical relief:
     - **Tier 0 (`Z = 0u`)**: Abyssal chasm & lower water plane (`water_ti10_000.vmat`).
     - **Tier 1 (`Z = 384u`, `426` cells)**: Sunken river & waterfall plunge gorge (`river_rocks001..003`, `water_edges_00..03b`).
     - **Tier 2 (`Z = 512u`, `729` cells)**: Primary lane & lower combat arena floor.
     - **Tier 3 (`Z = 640u`, `1,200` cells)**: Mid-elevation colosseum & objective bastion terrace (`+128u` above lane floor, connected via `stairs_jrny_radiant_*` & `ramp_stairs_str_256_ti10`).
     - **Tier 4 (`Z = 768u`, `1,035` cells) & Tier 5 (`Z = 896..1,024u`, `537` cells)**: Upper mountain rim, portal sanctums (`portal_in_1/2` at `Z = 1,024u`), and dense `1,726`-tree woodland crown!
     - Across `.vhcg` cliff boundaries (`+128u` outside walkable cells), `enfos` exhibits **`720` crisp `±128u` steps, `567` `±256u` double-tier drops, and `144` `+384u` triple-tier cliff walls**.

### 2.2 CHC's Central Duel Colosseums (`center_pvp`) — Blueprint for Our `(0, 0)` Grand Central Arena

Every multi-team CHC map anchors its world composition around a monumental **Central PvP Duel Colosseum (`center_pvp`)** that anticipates our new `outworld_tavern` requirement for a **Grand Central Arena (`中心大型神庙/竞技场广场`) at `(0, 0)`**:

- **`duos.vpk` Central Moated Colosseum (`center_pvp` at `0, +788, Z = 128u`)**:
  - A flat central combat disk (`Z = 64..128u`) encircled by an annular **`Z = 0u` water moat** (`r = 640..1,152u`) spanned by对称 stone/plank causeways (`mod_radiant_ti10_edge_000.vmat` `208`×, `tile_stone_000_75.vmat`, `am_debut_wooden_plank_floor` `128`×), framed on the outer `r = 1,280..2,000u` ring by **`Z = 224 -> 384u` stacked highlands**, `ramp_statue_ti10.vmdl` (`fade_out_mode = 1`), `colosseum_column000.vmdl` (`fade_out_mode = 1`), `temple_statue001.vmdl` at `Z = 392u`, warm crimson/amber `env_deferred_light` (`radius = 800, intensity = 8.0, [255, 90, 68]`), and localized `ent_dota_lightinfo` (`inner_radius = 2000, outer_radius = 2200`).
- **`ffa.vpk` Colosseum (`center_pvp` at `3072, -5888, Z = 16..105u`) & `enfos.vpk` Twin Colosseums**:
  - Flat stone-paved plazas inlaid with centered conformal floor medallions (`maps/ti10_assets/overlays/aegis_ti10_radiant_01.vmat`, `aegis_ti10_dire_01.vmat`, `materials/overlays/aegis/ti01.vmat`, `maps/journey_assets/overlays/journey_motif001.vmat`, `maps/reef_assets/materials/overlays/reef_motif_radiant_01.vmat`), bordered by `path_border_tint_000.vmat` + `fracture_ti10_002.vmat` stone seams, with `column_ti10_01.vmdl` colonnades set on the `Z + 192..304u` perimeter terrace using `prop_dynamic_client_fadeout`.

### 2.3 Root-Cause Diagnosis: Why `landform_erosion.py` V8 Softens Mountains vs CHC (and How to Get Both Zero Occlusion + Multi-Tier Drama)

In [`landform_erosion.py`](../../addons/outworld_tavern/scripts/landform_erosion.py) (`compute_continuous_terrain_envelope`), our V8 single-shell design enforces a **global Lipschitz slope limit `MAX_CONTINUOUS_SLOPE = 0.515` (`<= 27°`) everywhere** and suppresses 3D modular cliff walls inside inter-lane massifs to prevent tall cliff props from poking into the `60°` Dota camera. While that successfully eliminated camera occlusion, a `27°` smooth slope across a `700u`-half-width inter-lane massif can only rise softly like a grassy dune rather than reading as crisp Dota 2 highground!

CHC solves **both** problems simultaneously via three rules we can adopt directly:
1. **Terrace-Quantized Inter-Lane Massifs (`128u` Steps Outside `d_road > 280u`)**: Keep `d_road <= 220u` `100%` flat (`Z = 0u`, zero basin) and `220u < d_road <= 280u` smoothly graded (`0 -> +16u` verge), then step non-walkable inter-lane massifs (`d_road > 280u`) into **2 crisp flat-topped terraces (`Tier 1 = +128u`, `Tier 2 = +256u`; outer backdrop `Tier 3 = +384u`)** with steeper `64–96u` riser bands (`slope ~ 1.3–2.0`) clad in flush cliff/wall kits!
2. **Crown-Flush / Low-Coping Cliff Seating (`maxZ_world <= terrace_Z + 8.6u`)**: In CHC, `cliff_straight_ti10_01.vmdl` (`size_z = 400u`, `minZ = 0, maxZ = 400`) is seated `400u` below the upper terrace (`origin.z = terrace_Z - 400`, e.g. `Z = 512` for a `Z = 912` rim or `Z = -128` for a `Z = 272` rim), and `wall_jrny_radiant_128_str_1.vmdl` (`maxZ = +136.6u`) sits on the lower floor (`origin.z = floor_Z`) so its carved stone coping rises **only `+8.6u` above the `+128u` upper terrace** — zero upward wall spike above the terrain silhouette!
3. **`prop_dynamic_client_fadeout` for Rim Columns, Statues, Ivy & Overhangs**: Every tall rim silhouette near walkable lanes (`column_ti10_01.vmdl` `436`×, `ramp_statue_ti10.vmdl` `44`×, `ivy_ti10_01..04.vmdl` `428`×, `desert_thorns01.vmdl` `198`× in `enfos`; `142`× in `squads`) uses **`prop_dynamic_client_fadeout`** (`fade_out_mode = "1"`, `fade_radius = 0.5..0.6`, `fade_radius_end = 0.0..0.2`, `fade_time = 0.5`). It costs **`0` server edicts** and automatically alpha-fades whenever the player's hero or cursor enters the occlusion cone!

---

## 3. Modular Cliff, Wall, Boulder, Stair, Bridge & Waterfall Kitbashing (`pak01_dir.vpk` Ground Truth)

All bounding boxes below were extracted directly from `game/dota/pak01_dir.vpk` `.vmdl_c` `MDAT` (`m_vMinBounds` / `m_vMaxBounds`).

### 3.1 Stacked Cliff, Retaining Wall & Mossy Boulder Kit Table

| Category | Exact `pak01_dir.vpk` `.vmdl` Path | `MDAT` `minBounds` (`x, y, z`) | `MDAT` `maxBounds` (`x, y, z`) | Size (`W × D × H`) | CHC Count & Placement / Scale / Tilt Rule |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TI10 Cliff (Full)** | `maps/ti10_assets/cliffs/cliff_straight_ti10_01.vmdl` | `[-128.0, -60.0, 0.0]` | `[128.0, 64.0, 400.0]` | `256 × 124 × 400u` | `1,250` (`enfos`), `212` (`squads`). `scale=1.0`, `tilt=0°`, `origin.z = Z_top - 400` (`+0u` flush crown!). |
| **TI10 Cliff (Half)** | `maps/ti10_assets/cliffs/cliff_straight_half_ti10_01.vmdl` | `[-64.0, -60.0, 0.0]` | `[64.0, 64.0, 400.0]` | `128 × 124 × 400u` | Tight curve chord filler (`128u` span), `scale=1.0`, `origin.z = Z_top - 400`. |
| **TI10 Cliff (90° Ext/Int)** | `maps/ti10_assets/cliffs/cliff_ext_ti10_01.vmdl`<br>`maps/ti10_assets/cliffs/cliff_int_ti10_01.vmdl` | `[-128.0, -60.0, 0.0]`<br>`[-320.0, -128.0, 0.0]` | `[60.0, 128.0, 400.0]`<br>`[-128.0, 64.0, 400.0]` | `188 × 188 × 400u`<br>`192 × 192 × 400u` | Convex/concave terrace corners (`enfos`, `squads`). Note `cliff_int` X-pivot offset `[-320..-128]`. |
| **TI10 Cliff Buttress** | `maps/ti10_assets/cliffs/cliff_buttress_ti10_01.vmdl` | `[-27.6, -88.0, 0.0]` | `[27.6, 71.6, 404.0]` | `55 × 160 × 404u` | Placed every `256–512u` at seam joints between straight cliff modules to hide modular repetition! |
| **Journey `128u` Wall** | `maps/journey_assets/props/walls_128/wall_jrny_radiant_128_str_1.vmdl`<br>`.../wall_jrny_radiant_128_str_4.vmdl` | `[-128.3, -36.3, -128.0]`<br>`[-32.8, -36.3, -128.0]` | `[128.2, 34.4, 136.6]`<br>`[43.3, 34.4, 136.6]` | `256.5 × 71 × 264.6u`<br>`76.1 × 71 × 264.6u` | `798` (`enfos`), `374` (`squads`). Seat at `origin.z = Z_lower`: bottom sinks `-128u`, coping tops at `+136.6u` (`+8.6u` lip over `+128u` terrace!). |
| **Journey `128u` Railing** | `maps/journey_assets/props/walls_128/railing_jrny_radiant_128_str_1.vmdl`<br>`.../railing_jrny_radiant_128_post_1.vmdl` | `[-128.0, -12.0, 7.2]`<br>`[-20.8, -21.0, 8.3]` | `[128.0, 12.0, 110.3]`<br>`[19.2, 19.0, 157.6]` | `256 × 24 × 103u`<br>`40 × 40 × 149u` | Seated on upper terrace (`Z_upper`), hosts `lantern_jrny_radiant_1` & `journey_monkey` wildlife! |
| **Journey `256u` Wall + Pagoda Roof** | `maps/journey_assets/props/walls_256/wall_jrny_radiant_256_str_1.vmdl`<br>`.../railing_jrny_radiant_256_str_1.vmdl`<br>`.../roof_jrny_radiant_256_str_1.vmdl` | `[-128.1, -4.1, -129.5]`<br>`[-128.0, -17.2, -49.0]`<br>`[-128.0, -74.8, 233.5]` | `[128.3, 68.0, 336.7]`<br>`[128.0, -6.0, 39.2]`<br>`[128.1, 4.0, 310.5]` | `256 × 72 × 466u`<br>`256 × 11 × 88u`<br>`256 × 79 × 77u` | `911` (`enfos`), `262` (`squads`). Adds overhanging Chinese timber-tile eaves (`roof_jrny_radiant_256_*`) along `256u` highwalls! |
| **Journey `384u` Tall Wall** | `maps/journey_assets/props/walls_384/wall_jrny_radiant_384_str_1.vmdl` (`_2`) | `[-128.1, -48.0, -128.0]` | `[128.2, 68.0, 464.7]` | `256 × 116 × 593u` | `28` (`enfos`), `2` (`squads`) for deep gorge/moat retaining walls. |
| **Jungle Temple Wall & Corner** | `maps/jungle_assets/temple/temple_str_01.vmdl`<br>`maps/jungle_assets/temple/temple_corner_ext_01.vmdl`<br>`maps/jungle_assets/temple/temple_bricks_top_01.vmdl` | `[-128.0, -146.9, 0.8]`<br>`[-210.3, -208.7, 0.8]`<br>`[-62.0, -11.3, -18.5]` | `[128.0, -4.9, 275.6]`<br>`[0.7, 1.2, 283.0]`<br>`[127.5, 10.6, 19.1]` | `256 × 142 × 275u`<br>`211 × 210 × 282u`<br>`190 × 22 × 38u` | `155` instances in `squads` (`Z = -128..+8u`), crowned by `temple_bricks_top_01..03` & coiled `jungle_snake` wildlife! |
| **Dawnbreaker Mossy Cliff Boulders** *(NEW for `outworld_tavern`!)* | `models/heroes/dawnbreaker/debut/models/rocks/rock_forest/rocks_forest_01.vmdl`<br>`.../rocks_forest_04.vmdl`<br>`.../rocks_forest_05.vmdl` | `[-115.4, -183.1, -98.9]`<br>`[-157.5, -164.3, -121.9]`<br>`[-236.4, -268.3, -149.9]` | `[119.3, 146.9, 120.7]`<br>`[250.7, 151.2, 112.2]`<br>`[166.2, 280.6, 110.4]` | `235 × 330 × 220u`<br>`408 × 316 × 234u`<br>`403 × 549 × 260u` | `134` in `duos`, `18` in `6v6`. **Key CHC trick**: `47%–90%` tilted `>2°` (`pitch/roll ±8..25°`), `rocks_forest_01` scaled `1.64..2.49×`, `rocks_forest_05` `0.30..1.96×`, embedded half-deep into cliff risers for lush mossy rock faces! |
| **Journey Karst Spires** *(NEW for `outworld_tavern`!)* | `maps/journey_assets/props/rocks/journey_stoneforest01.vmdl`<br>`.../journey_stoneforest02.vmdl`<br>`.../journey_stoneforest03.vmdl`<br>`.../journey_stoneforest04.vmdl` | `[-39.1, -36.5, -98.6]`<br>`[-27.0, -23.5, -86.9]`<br>`[-22.5, -22.4, -62.5]`<br>`[-19.5, -18.5, -55.9]` | `[39.1, 36.5, 242.3]`<br>`[27.0, 23.5, 164.1]`<br>`[22.5, 22.4, 141.8]`<br>`[19.5, 18.5, 94.2]` | `78 × 73 × 341u`<br>`54 × 47 × 251u`<br>`45 × 45 × 204u`<br>`39 × 37 × 150u` | Scaled **`1.50..2.50×`** (`375..850u` tall narrow spires!) on upper mountain crowns (`Z = 256..320u` in `ffa`, `squads`) — slender `78u` footprint never blocks sightlines like fat domes! |
| **Cliff-Toe Scree & Sunk Ground Domes** | `models/props_nature/campfire_rocks001..003.vmdl`<br>`models/props_nature/river_rocks001..003.vmdl`<br>`models/props_nature/rock_ground002.vmdl`<br>`models/props_mines/mines_rocks_nsew_02a..c.vmdl` | `rock_ground002`: `[-141.7, -146.3, 0.0]`<br>`mines_rocks_02a`: `[-166.4, -80.8, -0.1]` | `[141.7, 154.3, 43.4]`<br>`[18.1, 168.3, 15.5]` | `283 × 301 × 43.4u`<br>`185 × 249 × 15.6u` | `campfire_rocks` (`618` `enfos`, `357` `squads`, `296` `ffa`, `256` `duos`) at `scale 0.26..1.30`, **sunk `-5 .. -16u` below floor Z** along cliff toes & riverbanks! |

### 3.2 Stairs, Ramps, Crisp Bridges, Water Edges & Multi-Layer Waterfalls

| Feature | Exact `pak01_dir.vpk` Assets (`.vmdl` / `.vmat`) | `MDAT` Size / Key Specs | CHC Assembly Pattern |
| :--- | :--- | :--- | :--- |
| **TI10 Sanctum Stairs (`128u` Rise)** | `maps/ti10_assets/ramps/ramp_stairs_str_128_ti10.vmdl` (`128×256×136u`)<br>`maps/ti10_assets/ramps/ramp_stairs_str_192_ti10.vmdl` (`192×256×136u`)<br>`maps/ti10_assets/ramps/ramp_stairs_str_256_ti10.vmdl` (`256×256×136u`)<br>`maps/ti10_assets/ramps/ramp_wall_ti10.vmdl` (`64×256×216u`, `minZ=-48`)<br>`maps/ti10_assets/ramps/ramp_statue_ti10.vmdl` (`152×152×325u`) | `minZ = 0.0, maxZ = 136.0` (`+8u` top nosing) | Pair `ramp_stairs_str_256_ti10` side-by-side (`512u` wide grand stair mouth!), flanked by `ramp_wall_ti10` cheek walls and `ramp_statue_ti10` (`prop_dynamic_client_fadeout`) at the top landing. |
| **Journey Radiant Stairs (`128u` Rise)** | `maps/journey_assets/props/ramps/stairs_jrny_radiant_straight_1.vmdl` (`259×260×140.7u`)<br>`.../stairs_jrny_radiant_straight_2.vmdl` (`196×260×140.7u`)<br>`.../endcap_jrny_radiant_straight_1.vmdl` (`63×255×173.8u`)<br>`.../endcap_jrny_radiant_lamp_1.vmdl` (`72×72×362.5u`, `minZ=-255.3`) | `minZ = 0.0, maxZ = 140.7` | Canonical stair in `duos_arena_radiant`, `enfos` (`798`×), and `squads` (`374`×). Flank with `endcap_jrny_radiant_lamp_1` + `maps/journey_assets/particles/lamp_journey_tintable.vpcf`. |
| **Organic Stone-Step Scatter** | `models/props_structures/stair_step001..008.vmdl` (`77×66×33u` to `135×66×33u`, `minZ=-16.5, maxZ=+16.4`)<br>`models/props_structures/ramp_wall_lft_001a.vmdl` / `ramp_wall_cntr_001a.vmdl` | `stair_step001`: `76.8×66×32.9u` | **`778` instances in `enfos`, `245` in `duos`, `225` in `ffa`** (`scale 0.47..1.99`)! Scattered across ramp mouths and stone plaza thresholds to break straight mesh edges. |
| **Crisp Timber & Trimmed Stone Bridges** | **Deck Meshes**: `models/heroes/antimage_female/debut/materials/am_debut_wooden_plank_floor/am_debut_wooden_plank_floor_paint_wear_interior_sides.vmat` (`512`× `ffa`, `128`× `duos`), `materials/models/props_structures/wood_007.vmat`, `maps/ti10_assets/blends/mod_radiant_ti10_edge_000.vmat` (`208`× `duos`), `materials/Tiles/tile_stone_000_75.vmat`<br>**3D Chasm Spans**: `models/props_cave/mine_bridge.vmdl` (`695×355×420u`, `minZ=-144`) + `mine_bridge_middle.vmdl` (`512×352×139u`, `minZ=-41`) | Zero broken/rubble bridge models! | CHC **never** uses broken bridge debris on playable crossings: bridges are crisp `am_debut_wooden_plank_floor` timber decks or `mod_radiant_ti10_edge_000` stone causeways over water/chasms, with `mine_bridge` spanning deep `-336u` ravines! |
| **Water Planes & Animated Shore Foam** | `maps/ti10_assets/water/water_ti10_000.vmat` (`246`× `enfos`, `213`× `squads`), `materials/water/water_generic_000.vmat`, `materials/water/water_journey_000.vmat`<br>**Shore Foam Meshes**: `models/effects/water_edges_00.vmdl`, `00b`, `01`, `01b`, `02`, `02b`, `03b` (`65`× `enfos`, `46`× `squads`)<br>**Floating Lilypads**: `maps/journey_assets/props/foliage/lily_pads_journey_001.vmdl` (`prop_dynamic_clientside`, `defaultanim = "float1"`) + `maps/ti10_assets/lilypads/lilyflowers_ti10_02.vmdl` | `0` particle cost animated UV shoreline! | Static `.vwnod` `water_edges_00..03b.vmdl` meshes trace river/moat banks at `water_Z + 0.5u`, paired with `float1` clientside lilypads and `lotus_flower_journey_001/002.vmdl`. |
| **Multi-Piece Static Shader Waterfalls** | `models/effects/waterfall_02.vmdl` (`832×559×1112u`, `minZ=-40, maxZ=+1072`)<br>`models/effects/waterfall_pour_edge_00.vmdl` (`64×71×68u`, lip crest)<br>`models/effects/waterfall_pour_smooth_ext_01.vmdl` (`109×79×138u`) & `int_01` (`111×172×135u`)<br>`models/effects/waterfall_pour_splash_00.vmdl` (`48×121×133u`, toe foam)<br>`models/effects/waterfall_mist_01.vmdl` (`190×133×406u`) & `mist_02`<br>`maps/ti10_assets/model_fx/vapor_ti10_01.vmdl` (`289×351×136u`, `16`× `enfos`)<br>`models/effects/radiant_lightrays.vmdl` (`125×639×202u`, `8`× `ffa`) | **100% static scrolling-UV `.vmdl` meshes (`0` `.vpcf` cost!)** | CHC stacks **4 modular shader meshes per waterfall** (`pour_edge_00` at cliff lip + `pour_smooth_ext/int_01` or `waterfall_02` sheet + `pour_splash_00` at water contact + `waterfall_mist_01` / `vapor_ti10_01` drifting mist + `radiant_lightrays` sunbeams)! |

---

## 4. Highland Woodland, 3D Grass Carpets, Flower/Bush Borders & Conformal Decals

### 4.1 100% Rim-Seated Multi-Story Woodland (`ent_dota_tree` + Static Rim Aggregates)

Extracting `ent_dota_tree` Z-quantiles proves CHC's #1 sightline rule: **combat pads contain `0` trees; `90%–100%` of trees sit on elevated `Z + 128 .. +384u` terraces**:
- **`enfos.vpk` (`1,726` `ent_dota_tree`)**: `z_min = 512, p25 = 768, median = 896, p95 = 896` (`scale = 0.65 .. 1.63`, `median = 1.00`) — **dense forest crowns the `Z = 768..896u` mountain rims** while lanes and colosseums below stay `100%` unobstructed!
- **`duos.vpk` (`251` `ent_dota_tree` + `1,535` static pine aggregates)**: `p25 = 256, median = 384, p95 = 384` (`scale = 0.75 .. 1.57`, `median = 1.11`).
- **Top `pak01_dir.vpk` Scenic Tree Species & Exact `MDAT` Heights**:
  1. `maps/ti10_assets/trees/ti10_goldenbirch001.vmdl` (`001..005`) — **`180 × 206 × 230u` (`maxZ = +230.3u`)**: Golden-canopy sanctum birch (`503`× in `enfos`, `49`× in `ffa`). Because its crown tops out at **`230u`** (vs `595u` for tall pines), it **never pokes into the isometric camera** even right beside walkable lanes!
  2. `maps/jungle_assets/trees/kapok/export/kapok_001.vmdl` (`001..004`) — **`208 × 222 × 299u` (`maxZ = +296.6u`)**: Broad tropical buttress-root canopy (`180`× in `squads`) — compact `297u` crown height ideal for inner jungle rims!
  3. `maps/journey_assets/props/trees/journey_maple/journey_maple02.vmdl` (`01..03`) — **`306 × 353 × 583u`**: Vivid crimson-gold Chinese maple (`145`× `enfos`, `53`× `squads`, `22`× `duos_arena_radiant`) for mid/back mountain tiers.
  4. `maps/journey_assets/props/trees/journey_armandpine/journey_armandpine_01.vmdl` (`596u`) & `journey_armandpine_03.vmdl` (`383u`) — Lush painterly mountain pines (`947`× `enfos`, `85`× `squads`).
  5. `models/props_tree/tree_cypress008..010.vmdl` & `models/props_tree/tree_oldolive2.vmdl` (`89`× `enfos`) — Classical Mediterranean cypress spires + gnarled olive trees framing stone colosseums.
  6. `maps/jungle_assets/props/mushroom/wild_mushroom_00..02.vmdl` (`43`× `squads`) — Giant bioluminescent canopy mushrooms mixed into fungal/cavern woods.

### 4.2 Debut 3D Grass Mesh Carpets (`.vwnod_c` Batched) + `.vgrass` Wildflower Palettes

A major discovery in `duos.vpk` and `6v6.vpk` is that CHC does **not** rely solely on `.vgrass` cards (which flatten under steep top-down camera angles): it batches **thousands of lightweight hero-debut 3D grass meshes** directly into `.vwnod_c` static scene objects!

| Layer | Exact `pak01_dir.vpk` Path | `MDAT` Size (`W × D × H`) | CHC Count & Placement Rule |
| :--- | :--- | :--- | :--- |
| **Snapfire Debut 3D Grass Carpet** *(NEW!)* | `models/heroes/snapfire/debut/assets/foliage/grass_3d_0.vmdl`<br>`models/heroes/snapfire/debut/assets/foliage/grass_3d_1.vmdl` | `43.8 × 41.8 × 38.8u` (`minZ=-3.3`)<br>`42.9 × 38.3 × 21.9u` (`minZ=-4.1`) | **`3,647` instances in `duos.vpk`** (`1,905` + `1,742`)! Clustered along arena rims, cliff ledges, and stone curb toes (`scale 0.8..1.3`, random yaw) for rich 3D parallax blades! |
| **Dawnbreaker Debut Flat Grass Planes** *(NEW!)* | `models/heroes/dawnbreaker/debut/models/foliage/grass/grass_plane_flat_2.vmdl` (`_3`, `_4`, `_6`) | `44.5 × 81.4 × 52.3u` (`minZ=-1.9, maxZ=+50.4`) | **`853` instances in `6v6.vpk`** (`365` `_4`, `244` `_2`, `122` `_3`, `122` `_6`) — painterly soft-lit meadow tufts! |
| **Cliff-Lip Hanging Ivy & Thorns** | `maps/journey_assets/props/foliage/journey_ivy005.vmdl`<br>`maps/ti10_assets/bushes/ivy_ti10_01..05.vmdl`<br>`models/props_nature/desert/desert_thorns01..02.vmdl` | Draped `-7 .. -16u` below terrace Z | **`394` `journey_ivy005` + `428` `ivy_ti10_01..04` + `665` `desert_thorns01..02` in `enfos`**! Softens `90°` stone wall/cliff lips into overgrown ancient ruins. |
| **Rim Shrubs & Wildflower Clusters** | `maps/ti10_assets/bushes/bush_ti10_001..006.vmdl` (`853`× `enfos`)<br>`maps/journey_assets/props/foliage/bush_journey_00..01.vmdl` (`358`× `enfos`)<br>`models/props_nature/flowers001.vmdl` (`skins 0/1/2`, `122`× `ffa`)<br>`maps/jungle_assets/bushes/flower_jungle_01..04.vmdl` (`62`× `squads`)<br>`models/props_nature/fern001..003.vmdl` (`679`× `ffa`) | `scale 0.53..1.0`, `15%` tilted `3..8°` | Continuous knee-high collar (`d_road = 230..310u`) bridging manicured lane/arena stone into vertical cliff toes. |
| **`.vgrass` Wildflower Card Palettes** | `maps/ti10_assets/cards/card_flowers_ti10_001..003.vmat`<br>`maps/journey_assets/cards/card_flowers_journey_001.vmat`<br>`materials/nature/card_flowers_spring_001..008.vmat`<br>`maps/summer_assets/cards/card_flowers_summer_001..010.vmat` | `2.28 MB` in `enfos`, `829 KB` in `squads` | Painted on grass blend channels outside combat pads. |
| **Conformal Road Borders & Plaza Medallions** | `materials/overlays/path_border_tint_000.vmat` (`41`× `enfos`, `36`× `squads`)<br>`maps/journey_assets/overlays/dust_steps_journey_01.vmat` (`62`× `enfos`)<br>`maps/ti10_assets/overlays/fracture_ti10_002.vmat` (`29`× `enfos`)<br>`maps/ti10_assets/overlays/aegis_ti10_radiant_01.vmat`, `maps/journey_assets/overlays/journey_motif001.vmat`, `materials/overlays/petals_plumblossom_00.vmat` | `env_projectedtexture` / conformal `.vmesh` | Frames stone lane edges (`path_border_tint_000`), stair landings (`dust_steps_journey_01`), and central arena floors (`aegis_ti10_radiant_01`, `journey_motif001`). |

---

## 5. Prop-Coupled Living Ambient Wildlife (`ambient_creatures` — `0` Server Edicts)

CHC places **`184` `ambient_creatures` in `enfos`, `74` in `ffa`, `70` in `squads`, and `46` in `duos`**. Its signature technique — inherited from Valve's Journey & TI9 Jungle terrains — is **prop-coupled architectural wildlife**: spawning `ambient_creatures` at the **exact `origin` and `angles` of a structural wall/railing/roof/rock prop** using animations authored specifically to climb, perch, or coil around that exact mesh!

| Creature `.vmdl` (`pak01` Verified) | `MDAT` Size (`W×D×H`) | Exact `defaultanim` Sequences Used in CHC | Co-Located Host Prop / Biome Zone | Day / Night |
| :--- | :--- | :--- | :--- | :---: |
| `maps/journey_assets/characters/journey_monkey/journey_monkey.vmdl` | `161 × 52 × 86u` | `jm_railing_jrny_radiant_256_str_1_grp_a_1` / `_2` (`92`× `enfos`)<br>`jm_railing_128_idle_test_long` (`22`×)<br>`jm_railing_jrny_radiant_128_post_1_grp_a_1` / `_3` (`14`×)<br>`jm_roof_jrny_radiant_256_ext_1_grp_a_1..3` / `grp_b_1..2` (`24`×)<br>`jm_journey_stoneforest01_grp_a_1..4` (`4`×)<br>`jm_generic_ground_eating_1_offset` | Co-located at `(x, y, z, yaw)` of `railing_jrny_radiant_256_str_1`, `railing_jrny_radiant_128_post_1`, `roof_jrny_radiant_256_ext_1`, or `journey_stoneforest01`! (`WOODLAND_SHRINE` / `SANCTUM_DIVINE`) | `1 / 0` |
| `maps/jungle_assets/wildlife/snake/jungle_snake.vmdl` | `257 × 18 × 13u` | `treeroots_idle_01`, `treeroots_idle_03`, `tmpl_col02_idle_01`, `tmpl_col02_idle_03`, `crnr_ext_01_idle`, `crnr_ext_03_idle` | Co-located on kapok tree roots, `temple_column_02.vmdl`, and `temple_corner_ext_01.vmdl` (`8`× `squads`). | `1 / 1` |
| `maps/journey_assets/characters/journey_crane/crane.vmdl` | `pak01` verified | `Crane_fishing`, `crane_preening`, `crane_idle_01`, `crane_idle_02` | Shallow riverbanks, `Z = 0` lotus moats, and waterfall plunge pools (`9`× `squads`, `5`× `enfos`). | `1 / 0` |
| `maps/reef_assets/characters/eel/darkreef_morayeel.vmdl` | `pak01` verified | `eel_ambient_mast_02` (`prop_dynamic_client_fadeout`) | Co-located at exact origin of `darkreef_mast001.vmdl` (`duos` reef arena)! (`DEEPSEA_REEF`) | `1 / 1` |
| `maps/reef_assets/characters/darkreef_ambient_dire/darkreef_jelly_large.vmdl`<br>`maps/reef_assets/characters/reef_fish/reef_seahorse.vmdl` | `pak01` verified | `jelly_float_ambient_01`, `jelly_small_idle_01` / `_02`<br>`seahorse_idle_stationary` | Floating in abyssal/reef trenches outside rim cliffs (`10`× `ffa`) (`DEEPSEA_REEF` / `OUTWORLD_ABYSS`). | `1 / 1` |
| `models/props_wildlife/crow001.vmdl`<br>`models/props_wildlife/mesh/vulture001.vmdl`<br>`models/props_wildlife/snow_owl001.vmdl`<br>`models/props_wildlife/eagle.vmdl` | `25×44×29u`<br>`49×91×89u`<br>`pak01` verified | `crow001_takeoff`<br>`vulture001_idle`<br>`snow_owl_idle`<br>`eagle_idle` / `ACT_DOTA_IDLE` | Perched atop cliff buttresses, dead pines, and bastion statues (`FROSTSPIRE_GLACIER` / `RISTUL_COLOSSEUM`). | Day & Night |
| `models/props_wildlife/wildlife_ladybug001.vmdl`<br>`models/props_wildlife/wildlife_varmint003.vmdl`<br>`models/props_wildlife/wildlife_fish005.vmdl` | `13×17×7.5u`<br>`97×21×26u`<br>`pak01` verified | `wildlife_ladybug001_path001`<br>`wildlife_varmint001_path001`<br>`wildlife_fish005_idle` | Flower borders (`ladybug`), sunny stone steps (`varmint`), and shallow moats (`fish005`). | `1 / 0` |

---

## 6. Cinematic Lighting, Cloud Gobo Shadows, Fog & Tonemap Anatomy

### 6.1 Side-by-Side Comparison: CHC `env_global_light` + `ent_dota_lightinfo` vs `gen_outworld_vmap.py`

CHC achieves crisp, vibrant material separation across **100% native Dota 2 lighting entities** (`0` CS2/Alyx `light_omni2` / `light_environment` / `env_combined_light_probe_volume`). Comparing CHC's binary KV3 values against [`gen_outworld_vmap.py`](../../addons/outworld_tavern/scripts/gen_outworld_vmap.py) pinpoints **five high-impact lighting upgrades**:

| Parameter | CHC Ground Truth (`ffa`, `duos`, `enfos`, `6v6`, `squads`) | Current `gen_outworld_vmap.py` | Visual Impact & Why CHC Wins |
| :--- | :--- | :--- | :--- |
| **Directional Sun Intensity (`lightscale` / `light_scale_day`)** | **`5.0`** (`color_day = [194, 181, 181]`, neutral-warm ivory) | `1.32` (biome RGB `232..255`) | **`3.8×` stronger HDR directional key light** carves crisp normal-map relief on stone tiles, cliff facets, and hero armor! |
| **Sky Hemisphere Fill (`ambientscale1` / `ambient_scale_day`)** | **`1.75`** (`ambient_color_day = [84, 142, 254]` sky-blue or `[248, 216, 120]` warm gold) | `1.08` | Strong cool-vs-warm color temperature contrast between sunlit tops (`[194,181,181] × 5.0`) and sky-lit shadow faces (`[84,142,254] × 1.75`)! |
| **Shadow Floor Lift (`shadow_scale_day` / `shadow_color_day`)** | **`0.60`** (`shadow_ground_scale_day = 0.60`, `shadow_color_day = [184, 212, 248]`) | `0.85` (darker shadow multiplier) | Prevents `light_scale = 5.0` from crushing shadows into black pits — cliff crevices stay luminous, readable sky-tinted blue (`[184,212,248]`)! |
| **Auto-Exposure (`env_tonemap_controller`)** | **`minexposure = 0.25, maxexposure = 4.0, rate = 2.0`** | *Omitted* | Essential partner to `light_scale = 5.0`: keeps highlights silky without blowing out white marble/snow while adapting smoothly across dark/bright biomes. |
| **Drifting Cloud Gobo (`texturename` on `env_global_light` & `env_fog_controller`)** | **`materials/effects/light_clouds_00.vtex`** (`cloudscale = 6500`, `cloud1speed = 120`, `cloud1direction = "0 165 0"`, `cloud2speed = 80`, `cloud2direction = "0 145 0"`) | *Omitted* | Casts slow, organic dappled cloud shadows drifting across flat zero-basin arena floors so flat ground **never** looks static or plasticky! |
| **Sun Pitch & Azimuth (`angles` / `light_direction_day`)** | **`66°` pitch** (`angles = "66 330 0"` or `"66 240 0"`, `specularangles = "64 283 0"`, `specularpower = 14`) | `52°` pitch (`"52 315 0"`) | Steeper `66°` sun keeps multi-tier `256–384u` rim mountains from throwing map-wide dark shadows across adjacent combat floors! |
| **Color Warp & FoW Tint** | `color_warp_blend_to_full = 1.0` (no custom `.vtex` LUT required), `fow_darkness = 2.7`, `fow_color_r/g/b = 0 / 3 / 4`, `height_fog_exclusion_height_bias = 128.0` | `fow_darkness = 1.75..2.3` | Rich deep-teal unexplored/highground FoW (`[0, 3, 4]` at `2.7`) frames bright sunlit arenas like a theater stage! |
| **Client-Only Accent Lights (`env_deferred_light_client_only`)** | `radius = 128..384, intensity = 3.0..12.0`, warm torch `[181, 84, 0]` / ember `[244, 36, 0]` / rune cyan `[146, 212, 255]` (`68` in `enfos`, `135` in `squads`) | Not yet emitted at braziers/portals | **`0` server edicts**, GPU tile-culled offscreen, adds warm pools of firelight around temple braziers, lanterns, and grand arena pillars! |

### 6.2 CHC's 6 Localized `ent_dota_lightinfo` Biome Presets (`ffa.vpk` & `duos.vpk`)

In `ffa.vpk` and `duos.vpk`, CHC places localized `ent_dota_lightinfo` volumes (`inner_radius = 1500..2000`, `outer_radius = 2000..2200`) directly over individual arenas so each biome gets bespoke atmospheric grading **and** camera-local weather (`weather_effect`, zero off-screen cost!):

1. **Sanctum / Harvest Day (`enfos`, `ffa` NE)**: `preview_day_or_night = 0`, `color_day = [194,181,181]`, `ambient_color_day = [84,142,254]`, `shadow_color_day = [184,212,248]`, `fog_color_day = [164,239,255]`, `fog_start/end = 1250 / 4500`, `weather_effect = particles/rain_fx/econ_weather_harvest.vpcf`.
2. **Moonlight Default (`ffa` Hub, `duos` Hub)**: Same crisp day/sky curve + `weather_effect = particles/rain_fx/econ_moonlight.vpcf` (`fog_start/end = 3000 / 6000`).
3. **Frostivus Glacier Night (`ffa` `(7424,-1024)`, `duos` `(5376,-1024)`)**: `preview_day_or_night = 1`, `color_night = [132,115,188]`, `ambient_color_night = [125,69,205]`, `shadow_color_night = [143,125,176]`, `fog_color_night = [130,103,170]`, `weather_effect = particles/winter_fx/weather_frostivus_snow.vpcf`.
4. **Sirocco Golden Desert (`ffa` `(-2560,-1024)`, `duos` `(-5376,-1024)`)**: `color_day = [194,188,181]`, `ambient_color_day = [248,216,120]`, `shadow_color_day = [214,206,175]`, `fog_color_day = [255,212,163]`, `weather_effect = particles/rain_fx/econ_weather_sirocco.vpcf`.
5. **Volcanic Ash Colosseum (`duos` `center_pvp` `(0, 908)`)**: `color_day = [190,160,160]`, `ambient_color_day = [254,142,82]`, `shadow_color_day = [248,183,183]`, `fog_color_day = [255,177,163]`, `weather_effect = particles/rain_fx/econ_weather_ash.vpcf`.
6. **Darkreef Abyss (`ffa` `(-7936,-5888)` & `(7424,3840)`, `duos` `(5376,3840)`)**: Crisp cyan fog `[164,239,255]` + `weather_effect = maps/reef_assets/particles/reef_terrain.vpcf` (floating underwater plankton/caustics!).

> [!IMPORTANT]
> **Native Linux `120+ FPS` Guardrail on Particles**: While CHC bakes `173–251` always-active `dota_world_particle_system` entities (`dragonflies_group.vpcf`, `fireflies.vpcf`, `lamp_flame.vpcf`) into `enfos`/`squads`, our `8`-sector `outworld_tavern` world spans `8×` the area. Keep **100% of waterfall/foam/vapor/godray visuals on static scrolling-UV `.vmdl` meshes** (`waterfall_02`, `water_edges_00..03b`, `vapor_ti10_01`, `radiant_lightrays`), use `ent_dota_lightinfo` `weather_effect` (which Dota 2 only simulates inside the active camera frustum!), and use `env_deferred_light_client_only` for brazier/lantern glow rather than off-screen always-on world `.vpcf` emitters!

---

## 7. Concrete Integration Blueprint for `outworld_tavern`

### 7.1 `addons/outworld_tavern/scripts/landform_erosion.py`
1. **Flat Zero-Basin Combat Floor + Grand Central Arena Pad `(0, 0)` + Stepped `128u` Inter-Lane Terraces (`compute_continuous_terrain_envelope`)**:
   - Lock `d_road <= 220u` and the new central `(0, 0)` Grand Central Arena plaza (`r <= R_central_plaza`) to **`Z = floor_z` (`0.0u` internal relief, zero bowl/basin curvature)**.
   - Outside `d_road > 280u` (non-walkable inter-lane massifs and outer sector rim), replace the single smooth `0.515` ramp with **quantized `128u` terrace shelves** (`Tier 1 = +128u`, `Tier 2 = +256u`, outer backdrop `Tier 3 = +384u`) separated by crisp `64–96u` cliff risers so inter-lane mountains regain unmistakable Dota 2 multi-tier highground silhouettes!
2. **Re-Enable Crown-Flush Cliff & Retaining Wall Tracing (`BIOME_MODULAR_KITS` + `trace_contour_loops`)**:
   - Along `Tier 1 (+128u)` and `Tier 2 (+256u)` riser contours, place `cliff_straight_ti10_01.vmdl` / `cliff_straight_half_ti10_01.vmdl` / `cliff_buttress_ti10_01.vmdl` (`origin.z = Z_upper - 400.0`, `+0u` crown protrusion) or `wall_jrny_radiant_128_str_1.vmdl` (`origin.z = Z_lower`, `+8.6u` stone coping lip) and `wall_jrny_radiant_256_str_1.vmdl` + `roof_jrny_radiant_256_str_1.vmdl`.
   - Embed tilted Dawnbreaker mossy cliff boulders (`rocks_forest_01/04/05.vmdl`, `pitch/roll ±8..20°`, `scale 0.6..2.2×`) every `220–320u` along natural cliff risers to break modular tile seams, and crown `Tier 2/3` summits with `journey_stoneforest01..04.vmdl` (`scale 1.5..2.4×`).
3. **Crisp Plank/Stone Bridges & Moat/Waterfall Channels**:
   - Grade shallow `-16u .. -32u` water moats/streams (`water_ti10_000.vmat` / `water_journey_000.vmat`) bordered by `water_edges_00..03b.vmdl` (`+0.5u`), spanned by crisp `am_debut_wooden_plank_floor_paint_wear_interior_sides.vmat` or `mod_radiant_ti10_edge_000.vmat` causeways, and dress outer chasm drops with CHC's 4-piece static waterfall stack (`waterfall_pour_edge_00` + `waterfall_02`/`waterfall_pour_smooth_ext_01` + `waterfall_pour_splash_00` + `waterfall_mist_01`/`vapor_ti10_01`).

### 7.2 `addons/outworld_tavern/scripts/ecotone_kits.py`
1. **Add Hero-Debut 3D Grass Carpet Strata (`BIOME_FLORA_STRATA`)**:
   - Add Snapfire 3D grass tufts (`models/heroes/snapfire/debut/assets/foliage/grass_3d_0.vmdl`, `grass_3d_1.vmdl`) and Dawnbreaker 3D meadow planes (`models/heroes/dawnbreaker/debut/models/foliage/grass/grass_plane_flat_2/3/4/6.vmdl`) to `groundcover_tufts` for `WOODLAND_SHRINE`, `SANCTUM_DIVINE`, `RISTUL_COLOSSEUM`, and `CRYSTAL_CAVERN` along `d_road = 225..340u` and cliff ledges.
2. **Add Compact Rim Trees & Cliff-Lip Drapes**:
   - Promote `maps/ti10_assets/trees/ti10_goldenbirch001.vmdl` (`230u` tall) and `maps/jungle_assets/trees/kapok/export/kapok_001.vmdl` (`299u` tall) as inner-rim (`Tier 1`, `Z = +128u`) canopy species (zero camera intrusion!), reserving `580–596u` `journey_armandpine_01` & `journey_maple02` for `Tier 2/3` (`Z >= +256u`).
   - Add cliff-lip drape pass (`journey_ivy005.vmdl`, `ivy_ti10_01..04.vmdl`, `desert_thorns01..02.vmdl` at `Z_upper - 8u`) + cliff-toe scree (`campfire_rocks001..003.vmdl` sunk `-8..-14u` + `stair_step001..004.vmdl` at stair mouths).
3. **Add Prop-Coupled `BIOME_WILDLIFE_AND_AMBIENT` Rules**:
   - Co-locate `journey_monkey.vmdl` (`jm_railing_jrny_radiant_256_str_1_grp_a_1/2`, `jm_journey_stoneforest01_grp_a_1`) directly on Journey railings/roofs/stoneforest spires; `jungle_snake.vmdl` (`tmpl_col02_idle_01`, `treeroots_idle_01`) on temple columns & kapok roots; `crane.vmdl` (`Crane_fishing`, `crane_preening`) in shallow water moats; and `lily_pads_journey_001.vmdl` (`prop_dynamic_clientside`, `float1`) on water surfaces.

### 7.3 `addons/outworld_tavern/scripts/gen_outworld_vmap.py`
1. **Adopt CHC's `5.0 / 1.75 / 0.60` HDR Lighting + Cloud Gobo + Tonemap Stack (`build_global_group` & `BIOMES`)**:
   - Upgrade `env_global_light` to `angles = "66 330 0"`, `lightscale = 5.0`, `color = "194 181 181 255"`, `ambientscale1 = 1.75`, `ambientcolor1 = "84 142 254 255"`, `groundscale = 0.6`, `fow_darkness = 2.7`, and bind `texturename = "materials/effects/light_clouds_00.vtex"` (`cloudscale = 6500`, `cloud1speed = 120`, `cloud2speed = 80`).
   - Add a global `env_tonemap_controller` (`minexposure = 0.25`, `maxexposure = 4.0`, `rate = 2.0`).
   - Upgrade per-sector `ent_dota_lightinfo` volumes to CHC's `light_scale_day = 5.0`, `ambient_scale_day = 1.75`, `shadow_scale_day = 0.60`, `color_warp_blend_to_full = 1.0`, `fow_color_r/g/b = 0/3/4`, plus camera-local `weather_effect` (`econ_weather_harvest.vpcf`, `econ_moonlight.vpcf`, `weather_frostivus_snow.vpcf`, `econ_weather_sirocco.vpcf`, `econ_weather_ash.vpcf`, `reef_terrain.vpcf`).
2. **Emit `prop_dynamic_client_fadeout` & `env_deferred_light_client_only` for Tall Rim & Central Arena Landmarks**:
   - Emit tall southern/lane-adjacent columns (`column_ti10_01.vmdl`), statues (`ramp_statue_ti10.vmdl`), arches, and overhang ivy as `prop_dynamic_client_fadeout` (`fade_out_mode = "1"`, `fade_radius = 0.6`, `fade_radius_end = 0.2`, `fade_time = 0.5`), and pair grand arena braziers/lanterns with `env_deferred_light_client_only` (`radius = 256, intensity = 5.0..10.0`).
