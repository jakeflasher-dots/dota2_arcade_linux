# Stamina Lab · 架势演武场

## Three stages

Launch the single `stamina_lab` map and use the three tabs above the fight controls. Pan freely past any stage border during preparation or combat. Click the active tab to return the camera to the action. **Switching stages ends the current run** and opens the destination in preparation.

| Tab | How to play |
|---|---|
| [演武场 · Arena](references/live/stages/duel.jpg) | The original automatic duel. The south [bridge and garden](references/live/stages/bridge.jpg) are still accessible by camera. |
| [双城堡垒 · Fortress](references/live/stages/fortress.jpg) | Choose **进攻天辉** or **进攻夜魇**. 青锋 attacks the tower, then that side’s mechanical heart. One heart is a decoy. If you see **诱饵**, choose the other side while the clock keeps running. Destroying a barracks stops its reinforcements. Faster victories score higher. |
| [兽巢 · Lair](docs/highlands.md) | Press **开始挑战**. Survive 60 seconds on the Radiant and Dire highlands. Cross the river at the stone steps, climb the camp slopes or circle a ward cliff to escape a pack. The first death ends the challenge. |

In the fortress and lair, right-click to move or pick an enemy. In the fortress you can resume an automatic assault by clicking a side again. Both encounters use the killable **试剑** Commander. Returning to the arena restores its settings.

[Design, research and live results](docs/stages.md) · [Layout and spawns](data/stages.toml) · [Enemy stats, waves and scoring](data/encounters.toml) · [Native models](docs/fortress-models.md) · [Original paintings and prompts](references/texture-masters/stages.md)

[Previous Dota recording](references/live/pressure/duel.mp4) · [Before and after at quarter speed](references/live/pressure/steel.mp4) · [Frame gallery](references/flipbooks/index.html) · [Art notes and Source 2 Viewer findings](references/flipbooks/README.md) · [Combat rules](implementation_plan.md) · [Audio credits](references/audio/DERIVED_CREDITS.md)

Choose **开战** to watch the fighters duel automatically. **对刀** starts with killable fighters. Enable **设置 → 对战 → 无限生命** to practice indefinitely. **重开** repeats the settings and seed. **备战** returns to setup. Only **校准** lets you force an outcome or step a single attack.

## HUD and court

The camera opens on the north bell gate and returns to the fighters. Any lab button skips the move. Set `opening_pan_sec = 0` in [arena.toml](data/arena.toml) to disable it. Pan south past the court rail to see the full lantern bridge, floating lights and planted banks. The native camera keeps its normal distance. [Mountain ridges](scripts/mountains.py) close the outer views. The owner and inactive forms stay hidden below the north pond.

In **备战**, click **试走** to send both fighters around mirrored squares. Select 青锋 and right-click the ground inside the court to move the Commander alone. **开战** cancels the preview and restores the starting positions.

Dota draws both fighters’ HP and Stamina with [native style 3](docs/native-overhead-bars.md). The tower frame gives each bar 80 layout units. Change `health_bar_style` in [combat.toml](data/combat.toml) to select a different preset or use `-1` for automatic selection on the next build. The [display modifier](src/vscripts/modifiers/stamina_display.ts) reports Stamina and its current capacity. The barrier disappears when empty and returns at refill. There are no tracking panels or extra polling.

On Guard Break, the [split shield](references/texture-masters/broken_guard.png) snaps apart and rocks back while a glint travels down the fracture. The game repeats this 16-frame motion every 0.8 seconds and removes it immediately at refill, death or reset. Open **设置** for exact figures, chance percentages and statuses. The detailed panels also appear during preparation and after the fight. The number beside 破防 is the total duration committed at the break.

The lower HUD belongs to Dota. Select a fighter to inspect their portrait, HP, status effects and four passive descriptions. The first two explain defense. The other two describe spell damage and control. The fighters still have zero base mana and no equipment inventory. All attacks remain automatic outside held Calibration.

Open **设置** to change the selected fighter's parameters, choose a preset or view the report. **仅限备战** marks setup controls. In **校准**, a one-shot result takes priority over a locked Guard. After **恢复自动交锋**, use **重开** to return to single steps.

The [wet crane court](references/texture-masters/court_rain_wide.png) sits between the north [bell pavilion](scripts/belfry.py), the [covered galleries](scripts/galleries.py) and a [south bridge](scripts/approach.py) over a reflecting pond. The bridge and galleries are scenery outside the movement boundary. Pan west to see the cascade. The [art notes](references/texture-masters/README.md#temple-and-reflecting-pond) include the textures, source measurements, prompts, effect limits and a manual camera check. The older live clips show the previous HUD and arena.

## Reading an exchange

| Result | What happens |
|---|---|
| 格挡 · Guard | The defender takes 45% of the swing and gains Momentum. The attacker loses up to 2.5% of current bar capacity. |
| 完美弹反 · Perfect Deflect | Negates the swing. The attacker loses up to 12% of current bar capacity and 80% of both attack and movement speed for 1.25 seconds before status resistance. Further deflects refresh the slow. |
| 对刀 · Clash | Compare each Guard or Perfect Deflect with the immediately preceding defense. If opposite fighters defended within 0.30 seconds, count a Clash and request a crossed reflection and metallic tick. Each attack resolves independently. |
| 破防 · Guard break | The fighter's status resistance at break shortens the base 4.5 seconds to 3.69 seconds at three Momentum stacks. Until the bar refills, the fighter cannot defend, recover Stamina or gain shields and takes 25% more damage from attacks and spells. |
| 架势 · Stamina | The bars hold 100%, 75%, 50%, then 25% of the starting capacity. Every subsequent bar stays at 25% until the duel resets. For 3,800 starting points, the limit stays at 950. |

For example, A deflects at 0.00 s, B guards at 0.14 s and A deflects at 0.24 s. All three defenses resolve. The lab records two Clashes. Only the latest defense is needed to check the next one. No deflection creates a new attack.

[Per-unit attributes](src/vscripts/core/defense_attributes.ts) store the two defense chances. The defender makes one draw on eligible ordinary attack records. The former third chance was merged into Perfect Deflect so the overall defense probability stays the same. All return hits and tracking projectiles have been removed. Spells and on-hit supplements use their own damage packets. Only dedicated calibration controls can apply a stun. No defense hotkeys or periodic stat scans are used.

## Effects

**回势** starts with a shrinking countdown and the [TI10 Mekansm ring](references/live/recovery/rally-open.jpg). Silence dims the countdown and removes the bright ring. The [Fall 2022 Mekansm burst](references/live/recovery/rally-restored.jpg) appears only when the fighter regains Stamina, including a [partial recovery](references/live/recovery/rally-partial.jpg). A stun or Guard Break cancels the effect. Reduced effects keeps the original light cues. These cosmetics never heal HP.

Guard shows a warm moving scrape with a fan of sparks. Its 64 pictures run for 1.088 s. Sword Clash shows two crossing reflections that separate and leave cooling filings. Its 128 pictures run for 1.024 s. In a fast exchange the lab counts every match and spaces the larger crossed reflections at least 0.16 s apart.

Perfect Deflect and the break slash each use 128 pictures over 1.152 s. The delayed break slash finishes within 1.197 s. A separate 128-picture sheet shows uneven spurts on slowed or exposed fighters, even while stationary. All blood effects are cosmetic.

## Presets

| Preset | What to watch |
|---|---|
| 试剑 | Automatic melee duel, both units have Stamina. |
| 演示 | Only the opponent has Stamina. The Commander can still defend. |
| 全程 | Zero procs. Watch the shrinking bar reach its minimum and refill again. |
| 对刀 | Opening preset. Watch the crossed reflections when the fighters defend in quick succession. |
| 极速 | High-speed ranged attacks. Change either form to melee in setup. |
| 校准 | Single attack, forced results, interruption, shield, damage and break probes. |

[Combat values](data/combat.toml), [presets](data/presets.toml), [effect budgets](data/presentation.toml) and the [arena](data/arena.toml) are editable locally.

## Live observations before the HUD and court update

- The last recorded [round](references/live/pressure/duel.txt) counted 32 Clashes, 29 crossed flashes and 29 sound cues. No unknown damage sources, lab script errors or missing lab assets appeared. Dota still logged 33 startup panel layout warnings. The two silent recordings use only the Dota window. The [comparison](references/live/pressure/steel.mp4) pairs separate runs of the same seed. Individual attack timings vary slightly.
- [Calibration](references/live/pressure/calibration.txt) gave [4.50 s with no Momentum](references/live/pressure/base.png) and [3.69 s with three stacks](references/live/pressure/resisted.png). The bar refilled at the first deadline and 0.010 s after the second. Normal combat also showed 4.23 s and 3.96 s at one and two stacks.

### Earlier revisions

- The [fourth](references/live/dual/fourth.png) and [fifth](references/live/dual/fifth.png) refills both showed 950/950. A grant during exposure was rejected. A 100-point spell during exposure removed 125 HP. These capacity captures predate the final effects.
- In Calibration, the [native engine readings](references/live/dual/speeds.txt) showed 5.5 seconds between attacks at a requested speed of 100 and 0.5 seconds at 1,100. With a 1.10-second base attack time these are effective speeds of 20 and [220](references/live/dual/slow-speed.png). Movement fell from 320 to 64. The original speed returned on expiry.
- The [64-frame rounds](references/live/dual/round64.txt) reached a kill after four or five enemy breaks. The lab reported zero unknown sources. The [older close-up](references/live/dual/detail.mp4) replays the opening and first break at quarter speed.
- The [36-frame revision](references/live/dual/round36.txt) reached a kill on the fifth break with 27 clashes and zero unknown damage sources. Dota rendered the original impact sheets on Proton DX11. Older images in references/live document earlier iterations.

## Build and history

The lab is separate from Tavern and Lotus. The build uses `rsvg-convert` from `librsvg` to rasterize the broken shield. Compare with `8962f20` for the last version with custom bars. The initial prototype was untracked. The local branch `stamina-lab/automatic` starts with an in-progress checkpoint at `d843014`. Commit `96a31c8` removed the timing controls, `78139ac` fixed resets and pacing, and `f9aae9d` introduced the first nine-image sequences. The two-outcome combat revision and 36-frame artwork are in `282da5e`. Compare with `3fdc20e` for the previous 64-frame edition.

```sh
git -C addons/stamina_lab diff f9aae9d..stamina-lab/automatic
./arcade build stamina_lab --vis
./arcade play --addon stamina_lab --map stamina_lab --launch-mode direct --runtime proton --renderer dx11 --no-build
```

Run from the Linux toolkit root. Map generation reads the [editable Tavern biome 9 crop](docs/highlands.md) at build time. Once the map is built, use `./arcade build stamina_lab --skip-maps` after code, HUD or sound changes. Close Dota before compiling.
