# Model Viewer (`addons/model_viewer`)

In-game Source 2 creature and cosmetic lane-creep model/activity inspector for Dota 2 Arcade (`addons/model_viewer` branch). Supports multi-spawn, overhead `#M_MV<id>` UID badges, and animated rig grafts for static Valve lane-creep cosmetics.

## Regenerate patched models and build

Patched `.vmdl_c` rigs under `game/models/mv_patched/` are excluded from Git tracking and regenerated directly from your installed Dota 2 `pak01_dir.vpk`:

```bash
# 1. Regenerate animated `.vmdl_c` grafts under game/models/mv_patched/
.venv/bin/python addons/model_viewer/scripts/patch_creep_models.py

# 2. (Optional, requires research/lotus-neutral/ scans) Regenerate unit KV & Panorama catalog
.venv/bin/python addons/model_viewer/scripts/gen_viewer_data.py

# 3. Compile and launch
./arcade build model_viewer
./arcade play --addon model_viewer --map model_viewer --runtime proton --renderer dx11 --no-build
```
