"""Stock Dota props for the two plateau crops of Outworld Tavern biome 9."""

# Matched each editable biome_9 DMX draw to the installed pak01_dir.vpk using
# Source 2 Viewer CLI (2026-12-16). MDAT bounds, index count and material agree.
# Preserve the placement's tint, angles and three scale components. In particular,
# both ward cliffs use cliff_wall001 at (1, .566, 1) below the flat ward markers.
AGG_MODELS: dict[str, str] = {
    "n0_lr0_agg_prop_bones_tintable_002_0_draw0.vmdl": "models/props_bones/bones001_set_tintable.vmdl",
    "n0_lr0_agg_prop_bones_tintable_002_0_draw2.vmdl": "models/props_bones/bones002_set_tintable.vmdl",
    "n0_lr0_agg_prop_bones_tintable_002_0_draw3.vmdl": "models/props_bones/bones004_set_tintable.vmdl",
    "n0_lr0_agg_prop_campfire_rocks001_0_draw1.vmdl": "models/props_nature/cropcircle_rocks002.vmdl",
    "n0_lr0_agg_prop_campfire_rocks001_0_draw3.vmdl": "models/props_nature/campfire_rocks002.vmdl",
    "n0_lr0_agg_prop_campfire_rocks001_0_draw4.vmdl": "models/props_nature/campfire_rocks001.vmdl",
    "n0_lr0_agg_prop_campfire_rocks001_0_draw5.vmdl": "models/props_nature/campfire_rocks003.vmdl",
    "n0_lr0_agg_prop_candles001_0_draw0.vmdl": "models/props_debris/candles001.vmdl",
    "n0_lr0_agg_prop_candles001_0_draw1.vmdl": "models/props_debris/candles004.vmdl",
    "n0_lr0_agg_prop_candles001_0_draw2.vmdl": "models/props_debris/candles002.vmdl",
    "n0_lr0_agg_prop_candles001_0_draw3.vmdl": "models/props_debris/candles003.vmdl",
    "n0_lr0_agg_prop_cliff_wall001_0_draw1.vmdl": "models/props_nature/cliff_wall001.vmdl",
    "n0_lr0_agg_prop_cliff_wall002_0_draw0.vmdl": "models/props_nature/cliff_wall003.vmdl",
    "n0_lr0_agg_prop_cliff_wall002_0_draw2.vmdl": "models/props_nature/cliff_wall004.vmdl",
    "n0_lr0_agg_prop_cliff_wall003_0_draw0.vmdl": "models/props_nature/cliff_wall006.vmdl",
    "n0_lr0_agg_prop_cliff_wall003_0_draw1.vmdl": "models/props_nature/cliff_wall007.vmdl",
    "n0_lr0_agg_prop_cliff_wall003_0_draw2.vmdl": "models/props_nature/cliff_wall008.vmdl",
    "n0_lr0_agg_prop_flowers_00_0_draw0.vmdl": "models/props_nature/flowers001.vmdl",
    "n0_lr0_agg_prop_flowers_02_0_draw0.vmdl": "models/props_nature/flowers001.vmdl",
    "n0_lr0_agg_prop_log002_0_draw0.vmdl": "models/props_nature/log002.vmdl",
    "n0_lr0_agg_prop_mushrooms_wild_00_0_draw0.vmdl": "models/props_nature/mushroom_wild_00.vmdl",
    "n0_lr0_agg_prop_neutral_creep_camp001_0_draw1.vmdl": "models/props_debris/neutral_creep_camp003a.vmdl",
    "n0_lr0_agg_prop_neutral_creep_camp001_0_draw2.vmdl": "models/props_debris/neutral_creep_camp001i.vmdl",
    "n0_lr0_agg_prop_neutral_creep_camp001_0_draw3.vmdl": "models/props_debris/neutral_creep_camp001j.vmdl",
    "n0_lr0_agg_prop_neutral_creep_camp001_0_draw5.vmdl": "models/props_debris/neutral_creep_camp001o.vmdl",
    "n0_lr0_agg_prop_neutral_creep_camp001_0_draw6.vmdl": "models/props_debris/neutral_creep_camp001c.vmdl",
    "n0_lr0_agg_prop_neutral_creep_camp001_0_draw8.vmdl": "models/props_debris/neutral_creep_camp001l.vmdl",
    "n0_lr0_agg_prop_neutral_creep_camp001_0_draw9.vmdl": "models/props_debris/neutral_creep_camp002b.vmdl",
    "n0_lr0_agg_prop_neutral_creep_camp001_0_draw11.vmdl": "models/props_debris/neutral_creep_camp001m.vmdl",
    "n0_lr0_agg_prop_plants001_0_draw3.vmdl": "models/props_nature/fern003.vmdl",
    "n0_lr0_agg_prop_plants001_0_draw4.vmdl": "models/props_nature/fern002.vmdl",
    "n0_lr0_agg_prop_river_rocks001_0_draw1.vmdl": "models/props_nature/river_rocks003.vmdl",
    "n0_lr0_agg_prop_statue001_0_draw0.vmdl": "models/props_structures/statue001.vmdl",
    "n0_lr0_agg_prop_temple_stairs001_0_draw9.vmdl": "models/props_structures/stair_step005.vmdl",
    "n0_lr0_agg_prop_temple_stairs001_0_draw10.vmdl": "models/props_structures/stair_step004.vmdl",
    "n0_lr0_agg_prop_temple_stairs001_0_draw11.vmdl": "models/props_structures/stair_step002.vmdl",
    "n0_lr0_agg_prop_temple_stairs001_0_draw12.vmdl": "models/props_structures/stair_step003.vmdl",
    "n0_lr0_agg_prop_temple_stairs001_0_draw13.vmdl": "models/props_structures/stair_step001.vmdl",
    "n0_lr0_agg_prop_torch001_0_draw0.vmdl": "models/props_structures/torch001.vmdl",
    "n0_lr0_agg_prop_tree_oak_leaves_05_0_draw2.vmdl": "models/props_nature/bush_01.vmdl",
    "n0_lr0_agg_prop_tree_oak_leaves_05_0_draw3.vmdl": "models/props_nature/bush_00.vmdl",
    "n0_lr0_agg_prop_tree_oak_leaves_08_0_draw0.vmdl": "models/props_nature/bush_01.vmdl",
    "n0_lr0_agg_prop_tree_oak_leaves_08_0_draw1.vmdl": "models/props_nature/bush_00.vmdl",
    "n0_lr0_agg_prop_urn001_0_draw0.vmdl": "models/props_structures/urn001.vmdl",
    "n0_lr0_agg_prop_urn002_0_draw0.vmdl": "models/props_structures/urn002.vmdl",
    "n0_lr0_agg_prop_waterfall_bridge_statue002_tintable_0_draw0.vmdl":
        "models/props_structures/waterfall_bridge_statue002_tintable.vmdl",
    "n0_lr0_agg_prop_wood_fence001_tintable_0_draw1.vmdl": "models/props_debris/wood_fence001b_tintable.vmdl",
}

# The map aggregates split the same mesh by material. Use the stock VMDL's
# DATA material group for these three variants and skin "0" for all others.
AGG_SKINS: dict[str, str] = {
    "n0_lr0_agg_prop_flowers_02_0_draw0.vmdl": "2",
    "n0_lr0_agg_prop_tree_oak_leaves_05_0_draw2.vmdl": "1",
    "n0_lr0_agg_prop_tree_oak_leaves_05_0_draw3.vmdl": "1",
}
