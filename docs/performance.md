# Four Peaks in Dota 2

[Route comparison](four-routes.md) · [Terrain study](terrain-study.md) · [In-game gallery](../../../.cache/lotus_ascent/mountains/photos.html) · [Session records](../../../.cache/lotus_ascent/profiles/) · [Transfer windows](../../../.cache/lotus_ascent/profiles/transitions.jsonl)

## Production recommendation

**Keep the four distinct landscapes resident, share one cast, and activate only the current act's scenery.** Use preplaced inactive particle groups with native start and immediate destruction. Create wildlife, animated decorations and local lamps on entry, then remove them on departure. Retain all four landscapes because a run requires every one. The single-terrain reference has the lowest memory footprint, but it does not support four distinct routes on their own terrain.

On this machine the final campaign at the Natural ferry took **11.59 ms of process CPU work per present**. Three fully live landscapes took 13.64 and four took 15.01. The difference from four active scenes was 3.42 ms, about 23%. At the end of the run the corresponding gap was 2.49 ms. The two shared-cast variants were close. The final implementation used 0.35 ms less at the start and 0.20 ms more on return than leaving all ambience running. That difference is too small and inconsistent to claim an independent speedup from stopping ambience. The reason to prefer act ownership is the bounded number of living objects as art is added. Reusing the cast is the largest demonstrated CPU saving.

The resident campaign still used about 527 MiB more RSS and 256 MiB more VRAM at launch than the single-strip reference. The difference in median RSS on return was 416 MiB. Plan for a measured 5,586 MiB process high-water mark on this test machine and allow headroom for actual gameplay, other GPUs and longer runs. No fights or platform-independent memory limits were measured.

## Final live run · voyager

[Gallery](../../../.cache/lotus_ascent/mountains/photos.html) · [First window](../../../.cache/lotus_ascent/profiles/voyager-idle.json) · [Raw intervals](../../../.cache/lotus_ascent/profiles/voyager.csv)

Launched through `--launch-mode direct` with no map or language argument. The CLI selected `lotus_caravan`, the English HUD and Proton DX11. The log reached traveler assignment in about **15.4 seconds**. The first act's 16 local lamps, second act's 26, third act's 4 and fourth act's 24 all produced valid entity handles. The corresponding active emitter groups resolved 123, 27, 7 and 22 members. New run returned to 33 animated decorations and creatures, 16 lamps and 123 emitters. No missing displays or script errors appeared. The Dota console also printed stock resource warnings, including `blueglow1`, `particle_ring_blurry_generic_projected` and `miniboss_damage_reflect_explosion`. They already appeared in independent single-map launches.

| View | FPS | RSS / VRAM MiB | CPU / main ms | GR Active | GPU busy ms | P95 / P99 ms | Max ms |
| --- | ---: | --- | --- | ---: | ---: | --- | ---: |
| Lotus Ferry | 59.8 | 5280 / 2133 | 11.59 / 3.10 | 28.41% | 4.75 | 19.55 / 20.17 | 22.50 |
| Ashen Graveyard | 60.0 | 5160 / 2133 | 9.68 / 3.10 | 21.71% | 3.62 | 19.10 / 19.76 | 20.80 |
| Stargazer’s Terrace | 59.9 | 5122 / 2133 | 10.57 / 3.10 | 19.91% | 3.32 | 19.75 / 20.36 | 21.33 |
| Wreck Bay | 59.9 | 5120 / 2149 | 10.75 / 3.11 | 20.49% | 3.42 | 19.59 / 20.21 | 20.91 |
| Tide Temple | 60.0 | 5107 / 2149 | 9.92 / 3.10 | 19.31% | 3.22 | 19.10 / 19.97 | 20.76 |
| New run at Lotus Ferry | 59.9 | 5108 / 2149 | 11.99 / 3.09 | 28.79% | 4.81 | 19.41 / 20.25 | 21.15 |

The same session traversed 104 edges. Each summit logged 25 clears. Left and right clicks on world figures, the choice buttons, scouting and the return to the hero were exercised. Earlier pins displayed the stone effigy at 01B, the open chest at 02B and the grounded courier at 03C while the hero remained at 04B. The Twin Moon route crossed from 11B through 12C to 13C. The last temple showed the victory prompt and New run reset the first chart.

| Action | P95 ms | Longest ms | Over 25 ms | Over 33.3 ms |
| --- | ---: | ---: | ---: | ---: |
| Natural → Cineris | 19.36 | 26.40 | 1 | 0 |
| Cineris → Twin Moon | 19.93 | 27.55 | 1 | 0 |
| Twin Moon → Drowned Stair | 19.84 | 27.39 | 2 | 0 |
| Scout the Tide Temple from the ferry | 19.14 | 20.34 | 0 | 0 |
| Refocus on Wreck Bay | 19.12 | 19.80 | 0 | 0 |
| New run → Lotus Ferry | 19.73 | 28.54 | 2 | 0 |

These are single-run transition windows in the final build. Even the best case exceeded a 16.7 ms frame budget during a crossing. There is no evidence for a completely hitch-free transition. Earlier trials below include the worst cases.

## Campaign architecture

The [campaign survey](../data/residency.toml) requires four different mountain names. Their order determines play. The slot of a landscape stays fixed so the river and the chart use the same positions if the order changes. The west-to-east centre lines are Mount Cineris at −11,904, Lotus Ascent at −3,968, Twin Moon at +3,968 and Drowned Stair at +11,904. Only the distant skirts contract beyond 3,160 units from a centre line. The four strips share one VMAP, one set of world boundaries and one flow map. The start entity follows the first ferry. The Natural river flow texture is painted at its translated position. No stage is removed from the world.

- **Resident**. Ground, collision, camera support, navigation, static rock, vegetation, surface shaders, palaces, roads, platforms and regional sunlight volumes stay compiled. Bodygroup-selected trees with no idle clip stay client scenery. The client can still draw the landscape from the free camera. Panning away does not start another act.
- **Act-owned**. [The builder](../scripts/landscape.py) places dormant, non-aggregating native particle systems in four named groups with `start_active=0`. It emits a server-only catalogue for wildlife, animated decorations and local lights. The [environment controller](../src/vscripts/environment.ts) precaches each unique model once. The transfer first moves the cast. At 60 ms it sends `DestroyImmediately` to the previous group, removes all old props and lamps and clears its references. At 140 ms it sends `Start` to the new group and instantiates the next decorations and lamps. Both callbacks run once during the same camera cut. Scrolling texture shaders stay part of the rendered surfaces.
- **Encounter figures**. [The server](../src/vscripts/addon_game_mode.ts) reuses the 106 baked display entities of the largest cast. One additional non-solid Mirror follows the active throne. It resets positions, models, facing and idles on transfer. Unneeded slots switch to the blank model and stop displaying until reassigned. Ordinary movement touches the two involved figures and the small set of possible destination lights. Clearing happens only on departure. A transfer requires the final landing and all 25 clears. There is one traveler. The prototype has no combat AI or combat timers.
- **HUD**. The four layouts derive from the same route data. They are allocated at HUD load. Only one participates in layout and interaction. The chart responds to journey updates and the camera to an explicit action or initial assignment. There is no recurring scan for player location, camera distance or nearby entities.

## Measurement method

These are real foreground sessions on the same CachyOS / Hyprland workstation, Ryzen 9 9955HX and GeForce RTX 5060 Laptop GPU, 8,151 MiB, driver 620.85.02. Windows Dota 2 runs under Proton CachyOS, Steam Runtime 4, DX11 and DXVK. The game window captures are 2,560 × 1,440. Video settings were left alone. All builds and client sessions were serialized. Disk and shader caches were retained. No offline simulation contributed to the figures.

The [probe](../tools/live_cost.py) samples a stationary view for ten seconds, about 599 presents, excluding input and screenshot capture. Mesa overlay writes per-present intervals with its display off. The first interval crosses the window boundary and is excluded from percentile calculations. P95 and P99 use nearest rank. At the observed 60 FPS ceiling these timings are better evidence of pacing than the average FPS.

- CPU work per present is total process user and kernel time from Linux process statistics divided by presents. Main is the foreground PID's main-thread scheduled CPU time from schedstat per present. Threads can overlap. Neither value can be added to GPU time to obtain frame latency.
- Memory values in MiB are median process RSS and median per-process graphics VRAM from NVIDIA. HWM is the process high-water mark to date. Allocation granularity, file cache and residency decisions can mask differences.
- Nsight Systems samples device 0 at 2,000 Hz with two seconds of padding on each side. [NVIDIA's GR Active counter](https://docs.nvidia.com/nsight-systems/UserGuide/index.html) covers graphics and compute. **GPU busy ms is an estimate** from device activity × elapsed time / presents, including other applications and the compositor. It cannot isolate Dota command times, individual particles or a GPU critical path. The DXVK overlay's GPU time field read zero on this path and was discarded.
- Start measures wall time from the direct CLI invocation to the first traveler-ready log marker. It includes sync, Proton, loading and hero assignment. The marker has one-second resolution. Each transition window begins at the input, includes the camera interpolation and runs about 1.8 s. The longest present interval in the window measures a hitch. It does not measure total transition duration.

## Matched views in the four-act build

The [comparison generator](../tools/residency.py) compiles extra real levels for the live client. The first three mountains, active lighting and starting view are shared. Visibility was compiled with `-vis`. In the counts below, figures are visible encounter pool slots and animated decoration counts exclude bodygroup-only trees. Emitters count authored systems, excluding any children and the identical choice and blink cues.

| Build at the first ferry | Terrain strips | Figures | Live animals + animated decor | Local lamps | Emitters |
| --- | ---: | ---: | ---: | ---: | ---: |
| `lotus_ascent` | 1 | 106 | 11 + 22 | 16 | 123 |
| `lotus_resident` | 3 | 288 | 19 + 23 | 46 | 157 |
| `lotus_all` | 4 | 385 | 56 + 23 | 69 | 178 |
| `lotus_pool` | 4 | 106 | 56 + 23 | 69 | 178 |
| `lotus_caravan` | 4 | 106 | 11 + 22 | 16 | 123 |

Use the last three rows to distinguish additional actors from an additional landscape. Pool uses the same cast as Caravan and keeps all four environments active. The shared cast sits on Natural for the first act. Counts here describe the comparison build. The last temple pass added one lamp and one glow in Drowned Stair for 24 and 22 respectively. At Infernal, Astral and Underwater arrival it uses 78, 104 and 97 slots respectively. The other slots are parked. Primary lights and gameplay-independent world surfaces remain baked. Only the profiling maps permit a shortcut from a ferry.

For the low-cost reuse reference, reset the standalone Natural mountain from the throne to the very same ferry. This measures a genuine fresh traversal of one world. It is an optimistic lower bound for reuse. It omits reskinning, rebuilding navigation, swapping landmarks and changing graph geometry. The four approved maps cannot all occupy that one ground mesh while retaining their silhouettes and routes.

### What changed at the ferry

All of these stationary windows remained at 59.8–59.9 FPS. There were zero presents over 25 ms in each ten-second sample. Each start and return pair uses the same process. The return happens after a traversal or a tour through every ferry, giving the terrain and resource cache a chance to change residency.

| Scene / tag | RSS / HWM / VRAM | CPU / main | GR Active | GPU busy | P95 / P99 | Max | Start s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Natural · spring1 | 4753 / 5017 / 1877 | 11.49 / 3.07 | 28.95% | 4.84 | 19.49 / 20.10 | 20.63 | 17.3 |
| Natural, return | 4692 / 5017 / 1909 | 11.92 / 3.08 | 29.86% | 4.98 | 19.61 / 20.06 | 21.69 | same |
| Three active · trio1 | 5613 / 5624 / 2195 | 13.64 / 3.36 | 28.65% | 4.78 | 20.05 / 20.51 | 21.79 | 13.9 |
| Three active, return | 5115 / 5624 / 2195 | 13.71 / 3.25 | 28.92% | 4.84 | 20.03 / 20.70 | 21.20 | same |
| Four active · atlas4 | 5314 / 5514 / 2133 | 15.01 / 3.69 | 30.80% | 5.14 | 20.63 / 21.54 | 22.46 | 15.3 |
| Four active, return | 5094 / 5514 / 2133 | 14.48 / 3.48 | 29.72% | 4.97 | 20.24 / 21.11 | 24.60 | same |
| Shared cast · shared4 | 5273 / 5473 / 2133 | 11.94 / 3.10 | 29.49% | 4.93 | 19.59 / 20.06 | 20.87 | 14.1 |
| Shared cast, return | 5082 / 5473 / 2133 | 11.79 / 3.10 | 29.88% | 4.99 | 19.61 / 20.46 | 21.28 | same |
| Per-act ParticleManager · summit4 | 5355 / 5447 / 2133 | 12.97 / 3.14 | 29.42% | 4.91 | 19.69 / 20.13 | 21.14 | 14.8 |
| ParticleManager, return | 5046 / 5447 / 2165 | 13.21 / 3.13 | 31.78% | 5.31 | 19.57 / 20.11 | 20.59 | same |
| Recreate native emitters · nativefx | 5507 / 5698 / 2195 | 12.12 / 3.13 | 28.39% | 4.74 | 19.75 / 20.27 | 20.68 | 13.5 |
| Recreate native emitters, return | 5041 / 5698 / 2227 | 12.64 / 3.15 | 28.75% | 4.81 | 19.74 / 20.33 | 21.08 | same |

The strongest controlled change was sharing the cast. With four environments running, removing 279 extra displays saved 3.07 ms of process work and 0.59 ms on the main thread at the ferry. The second sample still differed by 2.69 and 0.38 ms. Switching ambient effects through ParticleManager cost about 1 ms more than leaving the engine's static emitter placements active. Recreating native particle entities on demand reduced that difference, but caused a long frame on New run.

The three-mountain launch temporarily occupied more RSS than four, then fell by almost 500 MiB without changing its landscape count. The first launch was also the slowest despite using just one strip. These observations prevent a precise per-mountain memory or startup estimate. Shared asset paths, driver caching, frame capping and other machine activity all affect these samples.

### Longest frame during each transfer

| Session and action | To Cineris | To Twin Moon | To Drowned Stair | Return to Natural |
| --- | ---: | ---: | ---: | ---: |
| Single terrain, reset · spring1 | — | — | — | 24.22 |
| Three active, ferry shortcut · trio1 | 23.75 | 23.79 | — | 23.11 |
| Four active, ferry shortcut · atlas4 | 23.36 | 23.34 | 24.06 | 24.30 |
| Shared cast, ferry shortcut · shared4 | 26.86 | 27.43 | 27.38 | 25.72 |
| Per-act ParticleManager, full climb · summit4 | 29.06 | 27.08 | 28.59 | 29.97 |
| Recreate native emitters, full climb · nativefx | 34.64 | 28.27 | 29.47 | 42.80 |

The profiling shortcuts measure crossing at low altitude. Full climbs include the descent from the previous peak and the end-of-act HUD. Each of the latter sessions reached all four terminals and started a new run. The two types of cut are useful comparisons with different camera moves.

In the same `summit4` process the other three starting windows had CPU / main times of 10.28 / 3.11, 10.67 / 3.11 and 10.88 / 3.15 ms. Device busy estimates were 3.55, 3.34 and 3.42 ms. The top-level emitter count falls from 123 on Natural to 27 on Cineris, seven on Twin Moon and 21 on Drowned Stair. Architecture timings alone cannot tell how much of this difference is due to the actual sky, water and materials rendered at each viewpoint.

## First four-act pass

The fast-compile session `dawn1` reached all four terminals in sequence with 25 clears each, crossed at 12C and started a fresh run. The old chart loaded from a separate file during each transfer. Scenery retirement and creation ran in one event. The longest frame in the three transfer windows measured 38.76, 35.13 and 38.45 ms, with 38.67 ms on New run. One frame in each exceeded 33.3 ms. This prompted the chart allocation and activation changes above. This early pass also identified a heading collision in English, cliff breakthrough at the temple and dark rose-coloured banks around the underwater ruins.

### Native emitter groups

The `lanterns` run kept all 178 native emitters in the map and used explicit group start and destruction. The client took 11.57 ms of process work and 3.12 ms of main-thread time on its initial Natural view. The four longest transition frames were 26.51, 27.51, 27.58 and 27.34 ms. All expected emitter handles resolved. The same setup resolved **zero** named lamp handles on every act, so this sample cannot establish visual parity. Lamps returned to act-owned entities. The final architecture retains the named emitter groups.

## Earlier controlled measurements

These separate sessions predate the final art, language, road geometry and second display. Each row is an independent launch at the same Natural ferry unless otherwise noted. They provide evidence about individual offscreen costs. Use the current comparisons for a decision on the campaign. All tables use ms per present and MiB.

| Scene | Figures / emitters / wildlife | RSS / VRAM | CPU / main | GR Active | GPU busy | P95 / P99 | Start s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Natural · natural2 | 106 / 123 / 11 | 4955 / 1877 | 11.30 / 3.11 | 28.44% | 4.75 | 19.57 / 20.13 | 14.7 |
| No distant figures · noactors2 | 17 / 123 / 11 | 5017 / 1877 | 9.95 / 2.83 | 27.81% | 4.64 | 18.69 / 19.33 | 14.2 |
| No distant emitters · nopa2 | 106 / 23 / 11 | 4900 / 1877 | 10.72 / 3.07 | 28.08% | 4.70 | 19.11 / 19.64 | 13.9 |
| No distant wildlife · nowild2 | 106 / 123 / 6 | 4966 / 1877 | 10.75 / 3.09 | 28.15% | 4.70 | 19.29 / 20.11 | 14.7 |
| All three cuts · local2 | 17 / 23 / 6 | 4942 / 1885 | 9.70 / 2.82 | 27.83% | 4.65 | 18.79 / 19.67 | 14.1 |
| Cineris · fire3 | 78 / 31 / 5 | 4947 / 1877 | 8.08 / 2.88 | 19.12% | 3.19 | 18.67 / 19.09 | 14.5 |
| Twin Moon · star3 | 104 / 5 / 5 | 4670 / 1881 | 8.71 / 3.08 | 13.67% | 2.29 | 19.42 / 20.22 | 14.3 |
| Drowned Stair · reef6 | 97 / 21 / 37 | 5315 / 1873 | 9.08 / 3.13 | 18.42% | 3.08 | 19.01 / 19.62 | 13.5 |

The first five scenes retain the same first four tiers. The comparison scenes omit different classes north of them at compile time. Figures are animated props, emitters are top-level systems and wildlife counts native creature entities. Removing 89 distant figures coincided with 0.28 ms less main-thread time. The 100-emitter and five-creature cuts separately differed by 0.04 and 0.02 ms. The combined difference was 0.29 ms. Session changes are not additive or reliable per-object prices.

| Original three-act experiment | Figures | RSS / HWM / VRAM | CPU / main | GPU busy | P95 / P99 | Start s |
| --- | --- | --- | --- | --- | --- | --- |
| All active · three2 | 288 | 5246 / 5384 / 1885 | 13.14 / 3.28 | 4.69 | 20.00 / 20.75 | 14.6 |
| All active, return | 288 | 5128 / 5384 / 1885 | 13.27 / 3.23 | 4.88 | 19.85 / 20.64 | same session |
| Distant ambience and cast omitted · quiet2 | 106 | 5237 / 5357 / 1877 | 11.37 / 3.07 | 4.73 | 19.16 / 19.54 | 14.8 |
| Three environments, one cast · pool3 | 106 | 5278 / 5420 / 1877 | 11.34 / 3.08 | 4.69 | 19.58 / 20.74 | 14.6 |
| Shared cast, return | 106 | 5144 / 5420 / 1877 | 11.82 / 3.10 | 4.91 | 19.71 / 20.26 | same session |

The earlier comparison used Natural, Cineris and Twin Moon. Quiet2 never activated the missing elements. Pool3 moved the actual figures and left effects and wildlife running. One complete 78-blink run, `climb5`, measured 27.60 and 29.86 ms at the two summit crossings. A first return from a distant scout in the earlier standalone underwater session `reef6` had a **123.54 ms** interval at CSV row 1591. Four repeats peaked at 19.47, 19.66, 19.76 and 19.35 ms. The log did not explain the outlier. It is included here because a worst case can be missed by a ten-second median.

## Reproduction

Run the following sequentially from the repository root. Additional maps generated by the first command are optional profiling scenes and increase compile time. Rebuild them after changing terrain. The three offscreen category switches are `noactors`, `noparticles` and `nowildlife`, with `local` for all three. The single-mountain omission scenes are intended for performance sampling at the start only.

```bash
.venv/bin/python addons/lotus_ascent/tools/residency.py resident all pool
./arcade build lotus_ascent --vis
```

With the local Mesa Vulkan layer manifest under `profiles/mesa-layer`, launch one map. Use a fresh tag for each process.

```bash
p="$PWD/.cache/lotus_ascent/profiles"
tag=example
date +%s.%N > "$p/$tag.start"
VK_ADD_LAYER_PATH="$p/mesa-layer" VK_INSTANCE_LAYERS=VK_LAYER_MESA_overlay \
VK_LAYER_MESA_OVERLAY_CONFIG="no_display=1,frame_timing=1,submit=1,fps_sampling_period=1,output_file=$p/$tag.csv" \
./arcade play --addon lotus_ascent --map lotus_caravan --launch-mode direct --runtime proton --renderer dx11 --no-build
```

From another terminal while the game stays in the foreground, run `.venv/bin/python addons/lotus_ascent/tools/live_cost.py --tag example --seconds 10`. The probe accepts an alternative Nsight Systems CLI via `--nsys`. This workstation used release 2026.6.1. The probe checks counter labels, timestamps, coverage and PID identity and writes its data under the local profile directory. Do not compare start times at subsecond precision.
