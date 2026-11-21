# Local Research Archive (`research/`)

This directory contains all cloned open-source repositories, technical guides, Source 2 references, arXiv papers, and system-specific audit reports gathered for running & creating custom Dota 2 Arcade maps on **CachyOS Linux + Hyprland** (100% localhost).

## 1. Deep-Dive Engineering Reports (`research/reports/`)

| Report | Focus |
|---|---|
| [01_ecosystem_and_literature_survey.md](reports/01_ecosystem_and_literature_survey.md) | Inventory of 21 cloned modding/Source 2 repositories, 60+ ModDota & Source2Wiki docs, 6 arXiv papers, Source 2 `content/` vs `game/` pipeline, and zero-server "everything-unlocked" custom game architecture. |
| [02_localhost_arcade_and_bridge_analysis.md](reports/02_localhost_arcade_and_bridge_analysis.md) | Line-by-line analysis of Valve's `CreateHTTPRequestScriptVM` & `GetDedicatedServerKey*` restrictions, `aghs_launcher` AHB/1 protocol, inspection of installed Workshop VPKs (`2483181385` *Aghanim's Labyrinth III* vs `2748923393` *DOTA OMG 4+2*), 4 KiB-aligned Btrfs `FICLONERANGE` zero-copy VPK patching, and the `LKV/1` localhost persistence protocol. |
| [03_cachyos_hyprland_workshop_tools_audit.md](reports/03_cachyos_hyprland_workshop_tools_audit.md) | Hardware/OS audit of `leamare/dota2-tools-linux` against CachyOS (`7.3.5-1-cachyos`), Btrfs `/@home`, Hyprland `v0.57.2` (`scale: 1.6`, `xwayland.force_zero_scaling = true`), hybrid AMD Radeon 610M + NVIDIA RTX 5060 Laptop GPU, and Proton 11 (`SteamLinuxRuntime_4` vs `SteamLinuxRuntime_sniper`) container matching. |
| [04_codex_gpt62_architecture_and_vmap_review.md](reports/04_codex_gpt62_architecture_and_vmap_review.md) | Independent `codex exec` (`gpt-6.2-astra:xhigh`) binary & process audit of `hammer.dll` / `resourcecompiler.exe` Fast Compile switches (`-world -entities -phys -gridnav`, omitting `-vis`), plus full repository security/correctness hardening review. |

## 2. Subdirectories

- **`repos/`** — 21 shallow-cloned reference repositories:
  - **Linux Workshop Tools & Localhost Launchers**: `dota2-tools-linux`, `aghs_launcher`, `DepotDownloader`
  - **Custom Game Starters & Frameworks**: `TypeScriptAddonTemplate`, `barebones`, `barebones-darkonius`, `dota-2-lua-abilities`, `SpellLibrary`, `Dota2_Workshop_MCP`
  - **Dota 2 API & Engine Data**: `dota-data`, `API`, `TypeScriptDeclarations`, `TypeScriptToLua`, `GameTracking-Dota2` (sparse example addons & Source 2 command dumps)
  - **Documentation & Source 2 Asset Tools**: `moddota.github.io`, `Source2Wiki`, `ValveResourceFormat`, `vpk`, `ValvePak`, `ValveKeyValue`, `steam`
- **`docs/`** — 60+ offline Markdown guides organized under `reference/`, `moddota/`, `source2wiki/`, `community_patterns/`, and `valve_example_addons/`.
- **`papers/`** — Metadata (`metadata.json`, `README.md`) and downloaded arXiv preprints (OpenAI Five `1912.06680` & `1912.06721`, Dota 2 Bot Competition localhost mod `2103.02943`, UGC & Game Editors Survey `2412.13743`, Game Modding Empirical Study `2103.07528`, Sequential Item Recommendation `2201.08724`).
