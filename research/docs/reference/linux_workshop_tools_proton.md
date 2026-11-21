# Linux (CachyOS / Arch + Hyprland) Workshop Tools & Asset Tooling Notes

*Synthesized 2026-11-21 from `research/repos/dota2-tools-linux/README.md`, ValveResourceFormat, ValvePak/vpk, DepotDownloader, and web search results.*

## The core problem

- **Dota 2 runs natively on Linux.** The `game/bin/linuxsteamrt64/` client can load and play compiled custom games through `dota_launch_custom_game`.
- **The Workshop Tools are Windows-only.** Hammer, the Asset Browser, the Material/Particle/Model editors, `resourcecompiler.exe`, and `-tools` mode live in `game/bin/win64` (depots 373302/373303 for Windows binaries and shaders, plus 381450 for the Workshop Tools DLC). They need Proton or Wine.

## Options

| Option | How | Pros | Cons |
|---|---|---|---|
| A. Force Proton for the whole app | Steam → Dota 2 → Properties → Compatibility → Proton Experimental; enable the Workshop Tools DLC; "Launch Dota 2 - Tools" | Simple and official | Downloads the full Windows game (~76 GB); you lose the native client; Vulkan/DXVK viewport flicker in Hammer is common (workaround: `PROTON_USE_WINED3D=1 %COMMAND%`) |
| B. **dota2-tools-linux** (leamare), cloned at `research/repos/dota2-tools-linux` | DepotDownloader fetches **only** the Windows depots (~2 GB) at the manifests of your native build. Shared content is symlinked from the native install (≥1 MB symlinked, smaller files copied). `game/dota_addons` and `content/dota_addons` are shared, so both clients see the same addons. Runs inside Steam Linux Runtime + Proton Experimental in a dedicated prefix. | Keeps the native client; small download; CLI and Qt GUI; VConsole terminal client; old-build manager; map renderer | Needs the Steam account (or a `download_depot` console command) for the DLC depots; Proton 11.0/9.0 reported broken for the prefix, so use Proton Experimental |
| C. Headless/CLI only | Run `resourcecompiler.exe` through Wine/Proton for content compiles; author KV/Lua/TS/Panorama in a Linux editor; test in the native client | No GUI; scriptable from CI | Can't edit maps (Hammer); needs a Windows-binary tree anyway |

`dota2-tools` CLI (from its README):

```
dota2-tools status | update [--if-needed] | link | add-to-steam
dota2-tools launch [--addon NAME] [--map MAP] [--cfg] [--vconsole-terminal] [-- game arguments]
dota2-tools new-addon FOLDER [--title NAME] [--map MAP] [--from ADDON]
dota2-tools proton [list | use NAME | install [NAME|APPID] | install-ge [TAG] | remove NAME | runtime]
dota2-tools vconsole [--port 29000] [--terminal]
```

Arch dependencies: `python pyside6 python-pillow python-numpy python-opencv`, plus `source2viewer-cli` (AUR), `gamescope xdotool libnotify`.

## Native Linux asset tooling (no Proton)

| Tool | Repo (cloned) | Use |
|---|---|---|
| Source 2 Viewer / `source2viewer-cli` (ValveResourceFormat, .NET) | `repos/ValveResourceFormat` | Browse and extract VPKs, decompile `_c` resources (vmdl_c, vtex_c, vpcf_c, vmap_c, panorama vjs_c/vxml_c/vcss_c), render maps. Native on Linux. |
| ValvePak (.NET) | `repos/ValvePak` | Read **and write** VPK v1/v2 |
| ValveKeyValue (.NET) | `repos/ValveKeyValue` | KV1 text/binary and KV3 parsing |
| `vpk` (Python) | `repos/vpk` | Read/write VPKs from Python (`pip install vpk`) |
| aghs_launcher `vpk.py` | `repos/aghs_launcher/vpk.py` | Minimal stdlib VPK reader/builder |
| DepotDownloader (.NET, GPL-2) | `repos/DepotDownloader` | Fetch specific Steam depots/manifests |
| ValvePython/steam | `repos/steam` | Python Steam client/WebAPI library (`steam.client.cdn` can enumerate depots) |
| TypeScriptToLua | `repos/TypeScriptToLua` | TS → Lua 5.1 transpiler (runs on Node, cross-platform) |

## Hyprland-specific notes

- Proton tool windows (Hammer, Asset Browser) are separate X11/XWayland windows. You will probably want window rules, e.g. `windowrulev2 = float, class:^(steam_app_570)$` or `tile`, plus `immediate` for the game.
- `gamescope` (already a dota2-tools-linux dependency) can wrap the game for headless/nested rendering.
- VConsole2 (Windows GUI) can be replaced by `dota2-tools vconsole --terminal`, a TCP client on port 29000.
