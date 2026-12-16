# Native HP and Stamina bars

Stamina Lab uses **style 3**, Dota’s standard tower frame, for HP and Stamina on both fighters. Each bar spans 80 layout units. The ordinary HP rectangle is 12 units tall. For comparison, `a56393f` used style 4 and `305fcd3` used style 5.

## Change the layout

Edit `health_bar_style` under `[units]` in [combat.toml](../data/combat.toml). The [generator](../scripts/build_lab.py) applies one integer to the melee and ranged forms of both fighters. With `3` it writes `"CustomHealthbarStyle" "3"` to each unit. With **`-1`** it omits the key so Dota selects the layout automatically. An explicit `0` selects a draw group, so the generator rejects it along with other unmeasured IDs.

This setting leaves `npc_dota_creature`, `ConsideredHero`, model scale and bar height above the ground unchanged. Dota positions and draws both bars. The [display modifier](../src/vscripts/modifiers/stamina_display.ts) reports current Stamina and capacity to the client while guarding or recovering. It reports zero during exposure. The style adds no polling, tracking panels, particles, timers or messages.

## What the client draws

These dimensions come from the 16 December 2026 read-only study of the Windows client, [build 7035, source revision 11345861](https://github.com/SteamTracking/GameTracking-Dota2/blob/397eee03046d14317770b141a0281f5f0800d9a1/game/dota/steam.inf#L1-L8), with Stamina Lab at `edbed7e`. The [client schema](https://github.com/SteamTracking/GameTracking-Dota2/blob/397eee03046d14317770b141a0281f5f0800d9a1/DumpSource2/schemas/client/C_DOTA_BaseNPC.h#L23-L38) confirms the integer field. The study traced the selector and draw routines to map IDs to dimensions. Valve may change that mapping.

| ID | Frame | HP width | Barrier width | Tradeoff |
|---|---|---:|---:|---|
| 6, 7, 9, 10 | Hero variants | 75 | 75 | Labels and decorations vary. |
| **3** | **Tower** | **80** | **80** | Small increase over hero width. |
| 4 | Wide tower | 130 | 130 | About 1.73× hero width. |
| 5 | Large unit | 160 | 160 | About 2.13×. Both sides may look hostile. |
| 2 | Fort | 320 | 320 | About 4.27×. Likely to overlap in melee. |

These are nominal rectangles at positive HP with a visible barrier. Display scaling, texture padding and rounding affect the pixels on screen. The HP rectangle is 12 units tall for styles 3 and 4, and 16 for style 2. Those styles derive barrier thickness from one quarter of a separately scaled 13-unit metric. Style 5's continuous fill uses an 8-unit HP height and a separately scaled 3-unit barrier. Wider bars therefore need not have thicker shields.

An override selects one of 16 draw groups before normal unit classification. Both the default and Simplified Chinese health sheets include the corresponding frame families. The study found no per-unit multiplier to enlarge the entire hero layout uniformly. It did not measure live screen dimensions or GPU cost.

### Independent references

- Valve's [bot-challenge Ancients](https://github.com/SteamTracking/GameTracking-Dota2/blob/397eee03046d14317770b141a0281f5f0800d9a1/game/dota/pak01_dir/scripts/npc/npc_units.txt#L24090-L24188) set style 2 independently of model scale.
- The Dota 1x6 mirror uses [style 5 on a creature](https://github.com/dorlity/dota1x6-free/blob/68d3afb38d0a81eeb04f56b0a62e9123024e5ebf/game/scripts/npc/npc_units_custom.txt#L9178-L9215) with [native barrier reporting](https://github.com/dorlity/dota1x6-free/blob/68d3afb38d0a81eeb04f56b0a62e9123024e5ebf/game/scripts/vscripts/modifiers/creeps/modifier_tormentor_custom.lua#L333-L341). Its [style 6 Wisp](https://github.com/dorlity/dota1x6-free/blob/68d3afb38d0a81eeb04f56b0a62e9123024e5ebf/game/scripts/npc/npc_units_custom.txt#L7704-L7712) shares the lab's base class and hero classification. These examples establish usage only.
- [HealthBarOffset](https://moddota.com/units/unit-keyvalues#bounds) controls vertical placement. The [development-only boss-creep variables](https://github.com/SteamTracking/GameTracking-Dota2/blob/397eee03046d14317770b141a0281f5f0800d9a1/DumpSource2/convars.txt#L7660-L7667) position and size a boss icon in the inspected path.

## Manual comparison

1. Compare `3`, `4` and `5` in separate builds. With Dota closed and the court already built, run `./arcade build stamina_lab --skip-maps` from the toolkit root after each change. Keep the camera, game settings and duel seed the same.
2. Select **试剑** and press **试走** in preparation. Watch the bars follow turns. Start with **开战** and watch the closest exchanges. Check team colours, labels, frame overlap and whether the barrier stays legible as it drains.
3. Return to **备战**, select **校准** and start the duel. Use **设置 → 诊断 → 强制破防**. Check that the selected fighter keeps an HP bar, loses the barrier throughout exposure and regains it at the new capacity on refill.
4. Choose **重开** to check the reset. Return to **备战** and select **极速** to check both ranged forms. Record any lost decorations or obscured hits alongside the style ID and client build.
