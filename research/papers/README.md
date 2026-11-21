# Papers: Dota 2 / MOBA / UGC Literature

Harvested 2026-11-21 from arXiv. Full machine-readable metadata (title, authors, abstract, categories, date) is in [metadata.json](metadata.json). PDFs are named `arXiv-<id>.pdf`.

| # | arXiv ID | Title | Year | Why it matters for this project |
|---|---|---|---|---|
| 1 | [1912.06680](https://arxiv.org/abs/1912.06680) | **Dota 2 with Large Scale Deep Reinforcement Learning** (OpenAI Five) | 2019 | The canonical Dota 2 AI paper. Appendix K ("Data flow between the training environment and Dota 2") describes using Valve's **Lua bot scripting API** to query visible state and submit actions. Fog of war is enforced by the API. Useful if the arcade maps need scripted AI or an RL harness. |
| 2 | [1912.06721](https://arxiv.org/abs/1912.06721) | Long-Term Planning and Situational Awareness in OpenAI Five | 2019 | Companion paper: probing OpenAI Five's hidden states for plans and subgoals. Background for AI opponents. |
| 3 | [2103.02943](https://arxiv.org/abs/2103.02943) | **The Dota 2 Bot Competition** (Font & Mahlmann, IEEE ToG) | 2021 | **Most directly relevant.** Its *Dota 2 AI Framework* is a Workshop Tools **custom game mod**: a copy of the base game mode plus a Lua proxy that POSTs JSON game state to a **local web service (`http://localhost:8080/Dota2AIService/`)** and receives actions back. It is a reference architecture for localhost-only external control, and evidence that local HTTP from tools mode worked in ~2018 builds. |
| 4 | [2412.13743](https://arxiv.org/abs/2412.13743) | User-Generated Content and Editors in Games: A Comprehensive Survey | 2024 | Taxonomy of UGC and UGC editors (DotA as the archetypal mod-turned-genre; Dota 2 Workshop/Arcade as an integrated editor ecosystem). Context for the "custom Arcade maps" design. |
| 5 | [2103.07528](https://arxiv.org/abs/2103.07528) | Building the perfect game: an empirical study of game modifications | 2021 | Empirical study of 9,521 Nexus Mods mods. Official modding tools correlate with higher perceived mod quality. Motivates good tooling (templates, launchers). |
| 6 | [2201.08724](https://arxiv.org/abs/2201.08724) | Sequential Item Recommendation in the MOBA Game Dota 2 (Dota-350k dataset) | 2022 | Telemetry/data paper. Item-purchase sequences could seed shop or recommendation logic in custom maps. |

## Other candidate papers found (not downloaded)

- 2011.12692: Towards Playing Full MOBA Games with Deep RL (Honor of Kings)
- 1906.03939: Time to Die: Death Prediction in Dota 2 using Deep Learning
- 2106.01782: Machine learning models for DOTA 2 outcomes prediction (uses Game State Integration, a local HTTP push from the client)
- 2305.18477: Beyond the Meta: Patch-Agnostic Esport Analytics
- 2008.12401: Automatic Player Identification in Dota 2
- 2606.26970: Computer Vision for MOBA Analytics: Visibility Analysis in Dota 2

Note: earlier web-search summaries attributed "2201.07135" to the SIR paper. That ID is a different paper. The correct ID is **2201.08724** (verified through the arXiv API).
