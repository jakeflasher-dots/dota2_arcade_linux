"""Shared pure-stdlib Source 2 BinaryKV3 / `.vmdl_c` inspector, VPK cache resolver, rig helpers & loadout validator.

Single canonical implementation shared by `skinchanger.py`, `gen_unit_roster.py`, and `patch_unit_hitboxes.py`:
- Pure-stdlib `ctypes` (`liblz4` / `libzstd`) decompression + Source 2 resource container & BinaryKV3 (v1..v5) codec
- `Source2ModelInspector` (`DATA`, `RERL`, `MDAT` meshgroup, material-group, bbox, hitbox & attachment reader)
- `NON_WEARABLE_PATH_SUBSTRINGS`, wearable slot deduplication, and Tiny / Night Stalker / TA / Io / Troll rig helpers
- `data/units/_vpk_cache/*.jsonl` path resolver (with fallback to `data/units/*.jsonl`)
- `validate_unit_loadout` & `extract_unit_loadout` for the unified `loadout` `.jsonl` schema
"""
from __future__ import annotations

import copy
import ctypes
import ctypes.util
from dataclasses import dataclass, field
import io
import json
import math
from pathlib import Path
import re
import struct
from typing import Any

from .vpk_reader import VpkArchive

REPO_ROOT = Path(__file__).resolve().parents[2]
VPK_CACHE_SUBDIR = "_vpk_cache"

ZERO_HITBOX_UNIT_MODELS: tuple[str, ...] = (
    "models/events/crownfall/shmup_shooting/the_plague_burner_mount_shmup.vmdl",
    "models/heroes/mars/mars_soldier.vmdl",
    "models/heroes/techies/fx_techies_remote_cart.vmdl",
    "models/heroes/techies/fx_techies_remote_cart_elephant.vmdl",
    "models/items/techies/farming_techies_cart/farming_techies_cart.vmdl",
)
PATCHED_MODEL_REMAP: dict[str, str] = {
    mdl: f"models/ot_hitbox_units/{re.sub(r'[^a-zA-Z0-9_]', '_', Path(mdl).stem.lower())}.vmdl"
    for mdl in ZERO_HITBOX_UNIT_MODELS
}

DEFAULT_TINY_TREE_MODEL = "models/heroes/tiny/tiny_tree/tiny_tree.vmdl"
TINY_BASE_ANIM_MODEL = "models/heroes/tiny/tiny_04/tiny_04.vmdl"
NS_DAY_MODEL = "models/heroes/nightstalker/nightstalker.vmdl"
NS_NIGHT_MODEL = "models/heroes/nightstalker/nightstalker_night.vmdl"
NS_DEFAULT_DAY_WEARABLES: tuple[str, ...] = (
    "models/heroes/nightstalker/nightstalker_wings.vmdl",
    "models/heroes/nightstalker/nightstalker_tail.vmdl",
    "models/heroes/nightstalker/nightstalker_legarmor.vmdl",
)
NS_DEFAULT_NIGHT_WEARABLES: tuple[str, ...] = (
    "models/heroes/nightstalker/nightstalker_wings_night.vmdl",
    "models/heroes/nightstalker/nightstalker_tail_night.vmdl",
    "models/heroes/nightstalker/nightstalker_legarmor_night.vmdl",
)
NS_EXTRA_PRECACHE_PARTICLES: tuple[str, ...] = (
    "particles/units/heroes/hero_night_stalker/nightstalker_change.vpcf",
    "particles/units/heroes/hero_night_stalker/nightstalker_ulti.vpcf",
    "particles/units/heroes/hero_night_stalker/nightstalker_night_buff.vpcf",
    "particles/units/heroes/hero_night_stalker/nightstalker_crippling_fear_aura.vpcf",
    "particles/units/heroes/hero_night_stalker/nightstalker_shard_hunter.vpcf",
)

FLAG_TINY_RIG = 1
FLAG_TINY_DEFAULT_TREE = 2
FLAG_TINY_PRESTIGE = 4
FLAG_TINY_PALM = 8
FLAG_TA_PSI_BLADES = 16
FLAG_NS_NIGHT_SWAP = 32
FLAG_WISP_ZERO_MESH = 64
FLAG_IO_TI7_IDLE_SEQ = 128
FLAG_TROLL_MELEE = 256

ARCANA_RIG_LEVEL: dict[str, int] = {
    "models/items/vengefulspirit/imperia/imperia.vmdl": 3,
    "models/items/vengefulspirit/vengeful_spirit_arcana/vengeful_spirit_arcana.vmdl": 1,
    "models/items/skywrath_mage/skywrath_arcana/skywrath_arcana.vmdl": 1,
    "models/items/wraith_king/arcana/wraith_king_arcana.vmdl": 1,
    "models/items/pudge/arcana/pudge_arcana_base.vmdl": 1,
    "models/items/queenofpain/queenofpain_arcana/queenofpain_arcana.vmdl": 1,
    "models/items/ogre_magi/ogre_arcana/ogre_magi_arcana.vmdl": 1,
    "models/items/drow/drow_arcana/drow_arcana.vmdl": 1,
    "models/items/windrunner/windrunner_arcana/wr_arcana_base.vmdl": 1,
    "models/items/windrunner/windrunner_arcana/wr_arcana_zinogre_mail.vmdl": 1,
    "models/items/windrunner/wr_arcana_zinogre_mail/wr_arcana_zinogre_mail.vmdl": 1,
    "models/items/earthshaker/earthshaker_arcana/earthshaker_arcana.vmdl": 1,
    "models/items/razor/razor_arcana/razor_arcana.vmdl": 1,
    "models/items/spectre/spectre_arcana/spectre_arcana_base.vmdl": 1,
    "models/items/faceless_void/faceless_void_arcana/faceless_void_arcana_base.vmdl": 1,
    "models/items/tidehunter/tidehunter_arcana/tidehunter_arcana.vmdl": 1,
    "models/items/tidehunter/tidehunter_arcana/tidehunter_arcana_style1.vmdl": 2,
    "models/heroes/phantom_assassin/pa_arcana.vmdl": 1,
    "models/heroes/juggernaut/juggernaut_arcana.vmdl": 1,
    "models/heroes/lina/lina_arcana.vmdl": 1,
    "models/heroes/terrorblade/terrorblade_arcana.vmdl": 1,
    "models/heroes/shadow_fiend/shadow_fiend_arcana.vmdl": 1,
    "models/heroes/zeus/zeus_arcana.vmdl": 1,
    "models/heroes/crystal_maiden/crystal_maiden_arcana.vmdl": 1,
    "models/items/rubick/rubick_arcana/rubick_arcana_base.vmdl": 1,
}

DEFAULT_RIG_MATERIAL_GROUPS: dict[str, str] = {
    "models/items/pudge/arcana/pudge_arcana_base.vmdl": "1",
    "models/items/earthshaker/earthshaker_arcana/earthshaker_arcana.vmdl": "01",
    "models/items/ogre_magi/ogre_arcana/ogre_magi_arcana.vmdl": "0",
}
DEFAULT_RIG_BODYGROUPS: dict[str, dict[str, int]] = {
    "models/items/spectre/spectre_arcana/spectre_arcana_base.vmdl": {
        "blade_01": 1, "blade_02": 1, "blade_03": 1, "blade_04": 1, "blade_05": 1,
    },
}

ARCANA_RIG_ACT_MODIFIERS: dict[str, tuple[str, ...]] = {
    "models/heroes/phantom_assassin/pa_arcana.vmdl": ("arcana",),
    "models/heroes/terrorblade/terrorblade_arcana.vmdl": ("abysm",),
    "models/heroes/juggernaut/juggernaut_arcana.vmdl": ("arcana", "arcana_style"),
    "models/items/pudge/arcana/pudge_arcana_base.vmdl": ("arcana",),
    "models/items/earthshaker/earthshaker_arcana/earthshaker_arcana.vmdl": ("arcana",),
    "models/items/ogre_magi/ogre_arcana/ogre_magi_arcana.vmdl": ("arcana",),
    "models/items/windrunner/windrunner_arcana/wr_arcana_base.vmdl": ("arcana",),
    "models/items/windrunner/windrunner_arcana/wr_arcana_zinogre_mail.vmdl": ("arcana",),
    "models/items/windrunner/wr_arcana_zinogre_mail/wr_arcana_zinogre_mail.vmdl": ("arcana",),
    "models/heroes/shadow_fiend/shadow_fiend_arcana.vmdl": ("arcana",),
    "models/heroes/zeus/zeus_arcana.vmdl": ("arcana",),
    "models/heroes/crystal_maiden/crystal_maiden_arcana.vmdl": ("arcana",),
    "models/items/wraith_king/arcana/wraith_king_arcana.vmdl": ("arcana",),
    "models/items/queenofpain/queenofpain_arcana/queenofpain_arcana.vmdl": ("arcana",),
    "models/items/rubick/rubick_arcana/rubick_arcana_base.vmdl": ("arcana",),
    "models/items/drow/drow_arcana/drow_arcana.vmdl": ("arcana",),
    "models/items/spectre/spectre_arcana/spectre_arcana_base.vmdl": ("arcana",),
    "models/items/faceless_void/faceless_void_arcana/faceless_void_arcana_base.vmdl": ("arcana",),
    "models/items/razor/razor_arcana/razor_arcana.vmdl": ("arcana",),
    "models/items/vengefulspirit/vengeful_spirit_arcana/vengeful_spirit_arcana.vmdl": ("arcana",),
    "models/items/vengefulspirit/imperia/imperia.vmdl": ("arcana",),
    "models/items/skywrath_mage/skywrath_arcana/skywrath_arcana.vmdl": ("arcana",),
    "models/items/tidehunter/tidehunter_arcana/tidehunter_arcana.vmdl": ("arcana",),
    "models/items/tidehunter/tidehunter_arcana/tidehunter_arcana_style1.vmdl": ("arcana",),
    "models/items/antimage_female/mh_antimage_kirin/antimage_female_kirin.vmdl": ("mh_antimage",),
    "models/creeps/roshan_halloween/roshan_halloween.vmdl": ("sugarrush",),
}

_LC_DUALWIELD_WEAPON_SUBSTRS: tuple[str, ...] = (
    "voth_domosh_sword", "dragons_soul_arcana_weapon", "legion_commander_sword_weapon",
)

NON_WEARABLE_PATH_SUBSTRINGS: tuple[str, ...] = (
    "invisiblebox.vmdl", "error.vmdl", "prop_null.vmdl", "/pedestal/",
    "/bear/", "spirit_bear", "viciouskrait_panda", "true_form",
    "/boar/", "beast_boar", "warhound", "fotw_wolf",
    "/hawk/", "fotw_eagle", "_raven.vmdl", "_owl.vmdl", "telepathy_hawk",
    "/spiderling/", "_spiderling", "/furion/treant/", "_treant.vmdl", "shroomthing", "lakad_coconut",
    "/wolves/", "_wolves_", "_summons.vmdl", "lycan_wolf.vmdl",
    "/forge_spirit/", "forge_spirit", "forged_spirit",
    "/eidolon/", "eidelon.vmdl", "_eidolon", "cosmic_probe", "severed_shades",
    "/familiar", "_familiar", "vulture_wraith",
    "/golem/", "archivist_golem", "warlock_demon", "doom_of_ithogoaki",
    "pitlord_ultimate", "burning_army", "immortal_army", "_summon.vmdl",
    "exorcism", "_spirit_alt.vmdl", "peacock_priest_spirit", "mermaids_queen_spirit",
    "dp_tomb_queen_ability", "scalefiends_hatred_familiars", "carrion_bloom_ghosts", "darkwood_eulogy_spirit",
    "supernova", "/phoenix/ultimate/", "_egg.vmdl", "dark_owl_owlet", "sun_pyramid",
    "_cog.vmdl", "_cogs.vmdl", "power_cog", "sun_idol", "star_cogs",
    "farm_mechanic_ability", "experiment_subject_no08", "furnators_furnace",
    "remote_cart", "proximity_mine", "prox_mine", "remote_mine", "fx_bigshot_mine", "pirate_of_treasures_mines",
    "immortal_sign", "_sign.vmdl", "_sign/", "_bomb.vmdl", "remotebomb", "palico_bomb", "sapper_squad_bomb",
    "trap_invis", "psionic_trap", "homing_missile", "/sigil/", "_sigil.vmdl",
    "tombstone", "direstones_corruption_minion", "idol_tower", "flesh_golem",
    "healing_ward", "jugg_healing_ward", "/ward/", "/wards/",
    "wd_ward", "mechamancer_ward", "deathbringer_ward", "serpent_ward", "plague_ward", "nether_ward",
    "rubick_arcana_base", "rubick_arcana_cube", "rubick_dark_willow", "_rubick.vmdl",
    "spirit_bear_rubick", "rattletrap_cog_rubick", "rubick_arcana_phoenix_egg",
    "rubick_visage_familiar", "fx_techies_remote_cart_rubick",
    "dragon_knight_dragon.vmdl", "rathalos_capcom.vmdl", "_shapeshift_form.vmdl",
    "dreadhunt_demon.vmdl", "heroes/terrorblade/demon.vmdl", "heroes/muerta/muerta_ult.vmdl",
)

SUMMON_KIND_SUBSTRINGS: dict[str, tuple[str, ...]] = {
    "spirit_bear": ("/bear/", "spirit_bear", "viciouskrait_panda"),
    "treant": ("/furion/treant/", "_treant.vmdl", "treant/", "shroomthing", "lakad_coconut"),
    "spiderling": ("/spiderling/", "_spiderling"),
    "familiar": ("/familiar", "_familiar", "vulture_wraith", "scalefiends_hatred_familiars"),
    "golem": ("/golem/", "archivist_golem", "warlock_demon", "doom_of_ithogoaki"),
    "forge_spirit": ("/forge_spirit/", "forge_spirit", "forged_spirit"),
    "boar": ("/boar/", "beast_boar", "beast_deming"),
    "hawk": ("/hawk/", "fotw_eagle", "_raven.vmdl", "_owl.vmdl", "telepathy_hawk", "beastmaster_bird"),
    "wolves": ("/wolves/", "_wolves_", "lycan_wolf", "fotw_wolf", "warhound"),
    "eidolon": ("/eidolon/", "eidelon.vmdl", "_eidolon", "cosmic_probe", "severed_shades"),
}

_META_NON_EQUIP_SLOTS: frozenset[str] = frozenset({
    "hero_base", "persona_selector", "voice", "ambient_effects", "taunt", "action_item",
    "ability_effects_1", "ability_effects_2", "ability_effects_3", "ability_effects_4", "ability_ultimate",
})
_TIDE_ARCANA_RIG_EQUIV: frozenset[str] = frozenset({
    "models/items/tidehunter/tidehunter_arcana/tidehunter_arcana.vmdl",
    "models/items/tidehunter/tidehunter_arcana/tidehunter_arcana_style1.vmdl",
})
_WR_ARCANA_RIG_EQUIV: frozenset[str] = frozenset({
    "models/items/windrunner/windrunner_arcana/wr_arcana_base.vmdl",
    "models/items/windrunner/windrunner_arcana/wr_arcana_zinogre_mail.vmdl",
})

_CJK_ONLY_RE = re.compile(r"[\u4e00-\u9fff]+")
_VALID_SHORT_CJK_RE = re.compile(r"^[\u4e00-\u9fff]{1,6}$")
_SLOT_SUFFIX_STRIPS: tuple[str, ...] = (
    "捆绑包", "套装", "武器", "副手", "王冠", "护腕", "长剑", "面具", "肩铠",
    "腰带", "头部", "手臂", "背部", "尾部", "利爪", "护肩", "头饰", "披风",
    "坐骑", "战斧", "坚盾", "战矛", "战盔", "护甲", "铠甲", "腿部", "颈部", "底座",
)

KV3_MAGIC4 = 0x4B563304
KV3_FORMAT_GENERIC = bytes(
    [0x7C, 0x16, 0x12, 0x74, 0xE9, 0x06, 0x98, 0x46, 0xAF, 0xF2, 0xE6, 0x3E, 0xB9, 0xA9, 0x84, 0xE7]
)
NT_NULL, NT_BOOL, NT_INT64, NT_UINT64, NT_DOUBLE, NT_STRING, NT_BLOB = 1, 2, 3, 4, 5, 6, 7
NT_ARRAY, NT_OBJECT, NT_ARRAY_TYPED, NT_INT32, NT_UINT32 = 8, 9, 10, 11, 12
NT_BOOL_TRUE, NT_BOOL_FALSE, NT_INT64_ZERO, NT_INT64_ONE = 13, 14, 15, 16
NT_DOUBLE_ZERO, NT_DOUBLE_ONE, NT_FLOAT, NT_INT16, NT_UINT16 = 17, 18, 19, 20, 21
NT_INT8, NT_UINT8, NT_ARRAY_BYTE_LEN, NT_ARRAY_AUX, NT_UINT32_ZERO, NT_UINT32_ONE = 22, 23, 24, 25, 26, 27


@dataclass
class KVNode:
    ntype: int
    val: Any
    flag: int = 0
    subflag: int = 0


@dataclass(frozen=True)
class ModelVpkMeta:
    model: str
    m_meshGroups: list[str]
    m_refMeshGroupMasks: list[int]
    m_refLODGroupMasks: list[int]
    m_nDefaultMeshGroupMask: int
    material_groups: list[str]
    embedded_vpcfs: list[str]
    vmdl_z_min: float
    vmdl_z_max: float
    unscaled_xy: float
    hitboxes: list[str] = field(default_factory=list)
    attachments: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class ModelIdleWargameMetrics:
    model: str
    vmdl_z_min: float
    vmdl_z_max: float
    unscaled_crown_z: float
    unscaled_xy: float
    idle_root_dz: float
    unscaled_core_torso_r: float
    unscaled_wingspan_xy: float
    unscaled_front_snout_x: float
    unscaled_hitloc_z: float = 74.0

    def to_bbox_dict(self, *, model_override: str | None = None) -> dict[str, Any]:
        return {
            "model": model_override if model_override is not None else self.model,
            "vmdl_z_min": self.vmdl_z_min,
            "vmdl_z_max": self.vmdl_z_max,
            "unscaled_crown_z": self.unscaled_crown_z,
            "unscaled_xy": self.unscaled_xy,
            "idle_root_dz": self.idle_root_dz,
            "unscaled_core_torso_r": self.unscaled_core_torso_r,
            "unscaled_wingspan_xy": self.unscaled_wingspan_xy,
            "unscaled_front_snout_x": self.unscaled_front_snout_x,
        }


_BACK_DRAPE_BONE_RE = re.compile(r"spine_3|neck", re.IGNORECASE)
_TORSO_EXCL_BONE_RE = re.compile(
    r"wing|feather|membrane|tail|weapon|sword|spear|lance|halberd|whip|anchor|hook|banner|flag|cape|cloak|scarf|"
    r"skirt|dress|robe_back|loincloth|belt_flap|tassel|chain|rope|lantern|totem|shield|quiver|shoulderpad|clavicle|"
    r"floating|orb_|hair|braid|pony|mane|bangs|beard|moustache|whisker|tentacle|antler|horn|ear\d|fin_|staff|wand|"
    r"bow|gun|cannon|barrel|catapult\d*_[1-9]|bicep|elbow|forearm|wrist|hand|arm_lower|arm_upper|arm_deltoid|"
    r"leftarm[123]|rightarm[123]|finger|thumb|pinky|index_|middle_|ring_|claw|pinch|jaw_weapon|rhand_|lhand_|offhand|"
    r"ankle|ball_|toe|foot|knee|thigh|leg_upper|leg_lower|leg_thigh|leftleg[012]|rightleg[012]|"
    r"front_ankle|hind_ankle|front_leg|hind_leg|neck|jaw|snout|beak|mouth",
    re.IGNORECASE,
)
_CROWN_EXCL_BONE_RE = re.compile(
    r"weapon|sword|spear|lance|halberd|whip|anchor|hook|banner|flag|staff|wand|bow|gun|wing|feather|membrane|"
    r"wingclaw|elbowflap|tail|catapult\d*_[1-9]|shoulderpad|bicep|elbow|forearm|wrist|hand|arm_lower|arm_upper|"
    r"leftarm[23]|rightarm[23]|finger|thumb|hair|bangs|ear\d",
    re.IGNORECASE,
)
_SNOUT_EXCL_BONE_RE = re.compile(
    r"wing|feather|membrane|tail|weapon|sword|spear|lance|halberd|whip|anchor|hook|banner|flag|cape|cloak|scarf|"
    r"skirt|dress|robe_back|loincloth|belt_flap|tassel|chain|rope|lantern|totem|shield|quiver|shoulderpad|clavicle|"
    r"floating|orb_|hair|braid|pony|mane|bangs|beard|moustache|whisker|tentacle|antler|horn|ear\d|fin_|staff|wand|"
    r"bow|gun|cannon|barrel|catapult\d*_[1-9]|bicep|elbow|forearm|wrist|hand|arm_lower|arm_upper|arm_deltoid|"
    r"leftarm[123]|rightarm[123]|finger|thumb|pinky|index_|middle_|ring_|claw|pinch|jaw_weapon|rhand_|lhand_|offhand|"
    r"ankle|ball_|toe|foot|knee|thigh|leg_upper|leg_lower|leg_thigh|leftleg[012]|rightleg[012]|"
    r"front_ankle|hind_ankle|front_leg|hind_leg",
    re.IGNORECASE,
)
_WEARABLE_CROWN_ALLOWED_SLOTS: frozenset[str] = frozenset({
    "", "head", "neck", "back", "shoulder", "armor", "body_head", "mount", "misc", "costume",
})
_WEARABLE_CROWN_EXCL_PATH_RE = re.compile(
    r"(?:^|[/_.-])(?:weapon|offhand|off_hand|tail|wings?|cape|cloak|arms|belt|legs|skirt|boots|ambient|fx)(?:$|[/_.-]|\d)",
    re.IGNORECASE,
)
_PERSONA_SLOT_SUFFIX_RE = re.compile(r"_persona_\d+$")


def _quat_mul(
    q1: tuple[float, float, float, float],
    q2: tuple[float, float, float, float],
) -> tuple[float, float, float, float]:
    x1, y1, z1, w1 = q1
    x2, y2, z2, w2 = q2
    return (
        w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
        w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
        w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
    )


def _quat_rot(
    q: tuple[float, float, float, float],
    v: tuple[float, float, float],
) -> tuple[float, float, float]:
    qx, qy, qz, qw = q
    vx, vy, vz = v
    tx = 2.0 * (qy * vz - qz * vy)
    ty = 2.0 * (qz * vx - qx * vz)
    tz = 2.0 * (qx * vy - qy * vx)
    return (
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    )


def decode_quat48(buf: bytes | bytearray, offset: int) -> tuple[float, float, float, float]:
    """Decode a Source 2 cyclic 48-bit compressed quaternion `(x, y, z, w)`."""
    v0, v1, v2 = struct.unpack_from("<3H", buf, offset)
    inv_scale = 1.0 / (16384.0 * math.sqrt(2.0))
    a = ((v0 & 0x7FFF) - 16384) * inv_scale
    b = ((v1 & 0x7FFF) - 16384) * inv_scale
    c = ((v2 & 0x7FFF) - 16384) * inv_scale
    d = math.sqrt(max(0.0, 1.0 - a * a - b * b - c * c))
    if v2 >> 15:
        d = -d
    code = ((v0 >> 15) << 1) | (v1 >> 15)
    if code == 0:
        return (a, b, c, d)
    if code == 1:
        return (d, a, b, c)
    if code == 2:
        return (c, d, a, b)
    return (b, c, d, a)


# ---------------------------------------------------------------------------
# Pure-Stdlib `liblz4` / `libzstd` Decompression & BinaryKV3 / Container I/O
# ---------------------------------------------------------------------------
class NativeCompression:
    """System `liblz4` and `libzstd` wrapper supporting frame, dict, and stream decompression."""

    def __init__(self) -> None:
        lz4_name = ctypes.util.find_library("lz4")
        zstd_name = ctypes.util.find_library("zstd")
        if not lz4_name or not zstd_name:
            raise RuntimeError("System liblz4 / libzstd not found for BinaryKV3 decompression")
        self.lz4 = ctypes.CDLL(lz4_name)
        self.lz4.LZ4_decompress_safe.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_int]
        self.lz4.LZ4_decompress_safe.restype = ctypes.c_int
        self.lz4.LZ4_decompress_safe_usingDict.argtypes = [
            ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_int,
        ]
        self.lz4.LZ4_decompress_safe_usingDict.restype = ctypes.c_int
        self.zstd = ctypes.CDLL(zstd_name)
        self.zstd.ZSTD_decompress.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t]
        self.zstd.ZSTD_decompress.restype = ctypes.c_size_t
        self.zstd.ZSTD_isError.argtypes = [ctypes.c_size_t]
        self.zstd.ZSTD_isError.restype = ctypes.c_uint
        self.zstd.ZSTD_createDStream.argtypes = []
        self.zstd.ZSTD_createDStream.restype = ctypes.c_void_p
        self.zstd.ZSTD_initDStream.argtypes = [ctypes.c_void_p]
        self.zstd.ZSTD_initDStream.restype = ctypes.c_size_t
        self.zstd.ZSTD_freeDStream.argtypes = [ctypes.c_void_p]
        self.zstd.ZSTD_freeDStream.restype = ctypes.c_size_t
        self.zstd.ZSTD_decompressStream.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
        self.zstd.ZSTD_decompressStream.restype = ctypes.c_size_t

    def decompress_lz4(self, src: bytes, expected_len: int) -> bytes:
        if expected_len == 0:
            return b""
        dst = ctypes.create_string_buffer(expected_len)
        if self.lz4.LZ4_decompress_safe(src, dst, len(src), expected_len) != expected_len:
            raise ValueError("LZ4 decompress size mismatch")
        return dst.raw

    def decompress_lz4_with_dict(self, src: bytes, max_dst_len: int, dict_bytes: bytes) -> bytes:
        dst = ctypes.create_string_buffer(max_dst_len)
        written = self.lz4.LZ4_decompress_safe_usingDict(src, dst, len(src), max_dst_len, dict_bytes, len(dict_bytes))
        if written < 0:
            raise ValueError("LZ4 chained decompress failed")
        return dst.raw[:written]

    def decompress_zstd(self, src: bytes, expected_len: int) -> bytes:
        if expected_len == 0:
            return b""
        dst = ctypes.create_string_buffer(expected_len)
        written = self.zstd.ZSTD_decompress(dst, expected_len, src, len(src))
        if self.zstd.ZSTD_isError(written) or written != expected_len:
            raise ValueError("ZSTD decompress size mismatch")
        return dst.raw

    def decompress_zstd_blobs(self, src: bytes, blob_lengths: list[int]) -> list[bytes]:
        total_out = sum(blob_lengths)
        if total_out == 0:
            return [b"" for _ in blob_lengths]

        class ZSTD_Buffer(ctypes.Structure):
            _fields_ = [("src_or_dst", ctypes.c_void_p), ("size", ctypes.c_size_t), ("pos", ctypes.c_size_t)]

        dstream = self.zstd.ZSTD_createDStream()
        try:
            self.zstd.ZSTD_initDStream(dstream)
            in_raw = ctypes.create_string_buffer(src, len(src))
            out_raw = ctypes.create_string_buffer(total_out)
            in_b = ZSTD_Buffer(ctypes.cast(in_raw, ctypes.c_void_p), len(src), 0)
            out_b = ZSTD_Buffer(ctypes.cast(out_raw, ctypes.c_void_p), total_out, 0)
            while out_b.pos < total_out or in_b.pos < len(src):
                p_in, p_out = in_b.pos, out_b.pos
                ret = self.zstd.ZSTD_decompressStream(dstream, ctypes.byref(out_b), ctypes.byref(in_b))
                if self.zstd.ZSTD_isError(ret):
                    raise ValueError(f"ZSTD stream error: {ret}")
                if ret == 0 and in_b.pos < len(src):
                    self.zstd.ZSTD_initDStream(dstream)
                elif in_b.pos == p_in and out_b.pos == p_out:
                    break
            joined = out_raw.raw[:total_out]
            out_blobs: list[bytes] = []
            cur = 0
            for blen in blob_lengths:
                out_blobs.append(joined[cur : cur + blen])
                cur += blen
            return out_blobs
        finally:
            self.zstd.ZSTD_freeDStream(dstream)


_NATIVE_CODEC: NativeCompression | None = None


def get_native_codec() -> NativeCompression:
    global _NATIVE_CODEC
    if _NATIVE_CODEC is None:
        _NATIVE_CODEC = NativeCompression()
    return _NATIVE_CODEC


def align_offset(offset: int, alignment: int) -> int:
    rem = offset % alignment
    return offset if rem == 0 else offset + (alignment - rem)


def read_cstr(buf: bytes, pos: int) -> tuple[str, int]:
    end = buf.find(b"\x00", pos)
    if end < 0:
        return buf[pos:].decode("utf-8", errors="replace"), len(buf)
    return buf[pos:end].decode("utf-8", errors="replace"), end + 1


def murmur2(data: bytes, seed: int = 0x31415926) -> int:
    m, r, length = 0x5BD1E995, 24, len(data)
    h = (seed ^ length) & 0xFFFFFFFF
    idx = 0
    while length >= 4:
        k = (struct.unpack_from("<I", data, idx)[0] * m) & 0xFFFFFFFF
        k = ((k ^ (k >> r)) * m) & 0xFFFFFFFF
        h = ((h * m) ^ k) & 0xFFFFFFFF
        idx += 4
        length -= 4
    if length == 3:
        h ^= data[idx + 2] << 16
    if length >= 2:
        h ^= data[idx + 1] << 8
    if length >= 1:
        h = ((h ^ data[idx]) * m) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * m) & 0xFFFFFFFF
    return (h ^ (h >> 15)) & 0xFFFFFFFF


def parse_resource_container(data: bytes) -> dict[str, Any]:
    """Parse a compiled Source 2 resource header (`.vmdl_c`, etc.) into block slices."""
    _file_size, header_ver, res_ver, block_off_rel, block_count = struct.unpack_from("<IHHII", data, 0)
    if header_ver != 12:
        raise ValueError(f"Unexpected Source 2 header version: {header_ver}")
    table_start = 8 + block_off_rel
    blocks: list[dict[str, Any]] = []
    by_type: dict[str, bytes] = {}
    for i in range(block_count):
        pos = table_start + i * 12
        btype = data[pos : pos + 4].decode("ascii", errors="replace")
        rel_off, bsize = struct.unpack_from("<II", data, pos + 4)
        abs_off = pos + 4 + rel_off
        bdata = data[abs_off : abs_off + bsize]
        blocks.append({"type": btype, "offset": abs_off, "size": bsize, "data": bdata})
        by_type[btype] = bdata
    return {"resource_version": res_ver, "blocks": blocks, "by_type": by_type}


def serialize_resource_container(res_ver: int, blocks: list[tuple[str, bytes]]) -> bytes:
    """Serialize `(block_type, payload)` pairs into a 16-byte-aligned Source 2 resource file."""
    stream = io.BytesIO()
    stream.write(struct.pack("<IHHII", 0, 12, res_ver, 8, len(blocks)))
    table_start = stream.tell()
    for btype, _ in blocks:
        stream.write(btype.encode("ascii")[:4].ljust(4, b" ") + struct.pack("<II", 0, 0))
    offsets_and_sizes: list[tuple[int, int]] = []
    for _btype, bdata in blocks:
        cur = stream.tell()
        pad = (16 - (cur % 16)) % 16
        if pad:
            stream.write(b"\x00" * pad)
        boff = stream.tell()
        stream.write(bdata)
        offsets_and_sizes.append((boff, len(bdata)))
    file_size = stream.tell()
    stream.seek(0)
    stream.write(struct.pack("<I", file_size))
    for i, (boff, bsz) in enumerate(offsets_and_sizes):
        meta_off_pos = table_start + i * 12 + 4
        stream.seek(meta_off_pos)
        stream.write(struct.pack("<II", boff - meta_off_pos, bsz))
    return stream.getvalue()


def parse_rerl_binary(bdata: bytes) -> list[str]:
    if len(bdata) < 8:
        return []
    rel_off, count = struct.unpack_from("<ii", bdata, 0)
    if count <= 0:
        return []
    out: list[str] = []
    for i in range(count):
        entry_pos = rel_off + i * 16
        if entry_pos + 16 > len(bdata):
            break
        _res_id, str_rel = struct.unpack_from("<Qq", bdata, entry_pos)
        s_pos = entry_pos + 8 + str_rel
        if 0 <= s_pos < len(bdata):
            nul = bdata.find(b"\x00", s_pos)
            raw = bdata[s_pos:nul] if nul >= 0 else bdata[s_pos:]
            out.append(raw.decode("utf-8", errors="replace"))
    return out


class _LaneBuffer:
    __slots__ = ("b1", "p1", "b2", "p2", "b4", "p4", "b8", "p8")

    def __init__(self, b1: bytes = b"", b2: bytes = b"", b4: bytes = b"", b8: bytes = b"") -> None:
        self.b1, self.p1 = b1, 0
        self.b2, self.p2 = b2, 0
        self.b4, self.p4 = b4, 0
        self.b8, self.p8 = b8, 0

    def u8(self) -> int: v = self.b1[self.p1]; self.p1 += 1; return v
    def i8(self) -> int: v = struct.unpack_from("<b", self.b1, self.p1)[0]; self.p1 += 1; return v
    def i16(self) -> int: v = struct.unpack_from("<h", self.b2, self.p2)[0]; self.p2 += 2; return v
    def u16(self) -> int: v = struct.unpack_from("<H", self.b2, self.p2)[0]; self.p2 += 2; return v
    def i32(self) -> int: v = struct.unpack_from("<i", self.b4, self.p4)[0]; self.p4 += 4; return v
    def u32(self) -> int: v = struct.unpack_from("<I", self.b4, self.p4)[0]; self.p4 += 4; return v
    def f32(self) -> float: v = struct.unpack_from("<f", self.b4, self.p4)[0]; self.p4 += 4; return v
    def i64(self) -> int: v = struct.unpack_from("<q", self.b8, self.p8)[0]; self.p8 += 8; return v
    def u64(self) -> int: v = struct.unpack_from("<Q", self.b8, self.p8)[0]; self.p8 += 8; return v
    def f64(self) -> float: v = struct.unpack_from("<d", self.b8, self.p8)[0]; self.p8 += 8; return v


def kvnode_to_plain(node: KVNode) -> Any:
    if node.ntype == NT_OBJECT:
        return {k: kvnode_to_plain(v) for k, v in node.val}
    if node.ntype == NT_ARRAY:
        return [kvnode_to_plain(x) for x in node.val]
    return node.val


def decode_typed_kv3(block: bytes, codec: NativeCompression | None = None) -> tuple[bytes, KVNode]:
    """Decode BinaryKV3 v1..v5 preserving exact `KVNode` scalar/blob types and format GUID."""
    magic = struct.unpack_from("<I", block, 0)[0]
    version = magic & 0xFF
    if (magic & 0xFFFFFF00) != 0x4B563300 or not (1 <= version <= 5):
        raise ValueError(f"Unsupported BinaryKV3 magic: 0x{magic:08X}")
    format_guid = block[4:20]
    comp_method = struct.unpack_from("<I", block, 20)[0]
    pos = 24

    comp_frame_size = count_b2 = count_types = count_blocks = size_blobs_bytes = 0
    count_b1_buf2 = count_b2_buf2 = count_b4_buf2 = count_b8_buf2 = count_objs_buf2 = 0
    if version == 1:
        count_b1, count_b4, count_b8, size_uncomp_total = struct.unpack_from("<iiii", block, pos)
        pos += 16
        size_uncomp_buf1, size_comp_buf1 = size_uncomp_total, len(block) - pos
        size_uncomp_buf2 = size_comp_buf2 = 0
    else:
        comp_dict_id, comp_frame_size = struct.unpack_from("<HH", block, pos)
        pos += 4
        if comp_dict_id != 0:
            raise ValueError(f"Unsupported KV3 dict: {comp_dict_id}")
        (
            count_b1, count_b4, count_b8, count_types, _co, _ca,
            size_uncomp_total, size_comp_total, count_blocks, size_blobs_bytes,
        ) = struct.unpack_from("<iiiiHHiiii", block, pos)
        pos += 36
        if version >= 4:
            count_b2, _ = struct.unpack_from("<ii", block, pos)
            pos += 8
        if version >= 5:
            (
                size_uncomp_buf1, size_comp_buf1, size_uncomp_buf2, size_comp_buf2,
                count_b1_buf2, count_b2_buf2, count_b4_buf2, count_b8_buf2,
                _cn, count_objs_buf2, _ca5, _cae5,
            ) = struct.unpack_from("<12i", block, pos)
            pos += 48
        else:
            size_uncomp_buf1, size_comp_buf1 = size_uncomp_total, size_comp_total
            size_uncomp_buf2 = size_comp_buf2 = 0

    eff_codec = (codec or get_native_codec()) if comp_method != 0 else None

    def read_buf_data(uncomp_sz: int, comp_sz: int) -> bytes:
        nonlocal pos
        if comp_method == 0:
            out = block[pos : pos + uncomp_sz]; pos += uncomp_sz; return out
        assert eff_codec is not None
        if comp_method == 1:
            out = eff_codec.decompress_lz4(block[pos : pos + comp_sz], uncomp_sz); pos += comp_sz; return out
        if comp_method == 2:
            out = eff_codec.decompress_zstd(block[pos : pos + comp_sz], uncomp_sz); pos += comp_sz; return out
        raise ValueError(f"Unsupported KV3 comp_method: {comp_method}")

    size_decomp_buf1 = size_uncomp_buf1 + size_blobs_bytes if (version < 5 and comp_method == 2) else size_uncomp_buf1
    buf1_full = read_buf_data(size_decomp_buf1, size_comp_buf1)
    buf1_span = buf1_full[:size_uncomp_buf1]

    off = 0
    b1_1 = buf1_span[off : off + count_b1] if count_b1 > 0 else b""
    off += count_b1
    b1_2 = b1_4 = b1_8 = b""
    if count_b2 > 0:
        off = align_offset(off, 2); b1_2 = buf1_span[off : off + count_b2 * 2]; off += count_b2 * 2
    if count_b4 > 0:
        off = align_offset(off, 4); b1_4 = buf1_span[off : off + count_b4 * 4]; off += count_b4 * 4
    if count_b8 > 0:
        off = align_offset(off, 8); b1_8 = buf1_span[off : off + count_b8 * 8]; off += count_b8 * 8
    elif version < 5:
        off = align_offset(off, 8)

    lane1 = _LaneBuffer(b1_1, b1_2, b1_4, b1_8)
    count_strings = lane1.i32()
    strings_v: list[str] = []
    blob_meta_buf = b""

    if version >= 5:
        s_cursor = lane1.p1
        for _ in range(count_strings):
            s_val, s_cursor = read_cstr(lane1.b1, s_cursor)
            strings_v.append(s_val)
        lane1.p1 = s_cursor
        aux_lane = lane1
        buf2_span = read_buf_data(size_uncomp_buf2, size_comp_buf2)
        off2 = count_objs_buf2 * 4
        obj_lengths_bytes = buf2_span[:off2]
        b2_1 = buf2_span[off2 : off2 + count_b1_buf2] if count_b1_buf2 > 0 else b""
        off2 += count_b1_buf2
        b2_2 = b2_4 = b2_8 = b""
        if count_b2_buf2 > 0:
            off2 = align_offset(off2, 2); b2_2 = buf2_span[off2 : off2 + count_b2_buf2 * 2]; off2 += count_b2_buf2 * 2
        if count_b4_buf2 > 0:
            off2 = align_offset(off2, 4); b2_4 = buf2_span[off2 : off2 + count_b4_buf2 * 4]; off2 += count_b4_buf2 * 4
        if count_b8_buf2 > 0:
            off2 = align_offset(off2, 8); b2_8 = buf2_span[off2 : off2 + count_b8_buf2 * 8]; off2 += count_b8_buf2 * 8
        types_bytes = buf2_span[off2 : off2 + count_types]
        off2 += count_types
        if count_blocks > 0:
            blob_meta_buf = buf2_span[off2:]
        main_lane = _LaneBuffer(b2_1, b2_2, b2_4, b2_8)
    else:
        obj_lengths_bytes = b""
        aux_lane = main_lane = lane1
        s_start = off
        for _ in range(count_strings):
            s_val, off = read_cstr(buf1_span, off)
            strings_v.append(s_val)
        types_len = (size_uncomp_total - off - 4) if version == 1 else (count_types - off + s_start)
        types_bytes = buf1_span[off : off + types_len]
        off += types_len
        if count_blocks > 0:
            blob_meta_buf = buf1_span[off:]

    blobs: list[bytes] = []
    if count_blocks > 0:
        end_lens = count_blocks * 4
        blob_lengths = list(struct.unpack_from(f"<{count_blocks}i", blob_meta_buf, 0))
        frame_sizes_buf = blob_meta_buf[end_lens + 4 :]
        if comp_method == 0:
            for blen in blob_lengths:
                blobs.append(block[pos : pos + blen]); pos += blen
        elif comp_method == 1:
            assert eff_codec is not None
            fs_pos, dict_tail = 0, b""
            for blen in blob_lengths:
                chunks: list[bytes] = []
                got = 0
                while got < blen:
                    c_len = struct.unpack_from("<H", frame_sizes_buf, fs_pos)[0]; fs_pos += 2
                    c_src = block[pos : pos + c_len]; pos += c_len
                    dec_chunk = eff_codec.decompress_lz4_with_dict(c_src, min(comp_frame_size or blen, blen - got), dict_tail)
                    chunks.append(dec_chunk)
                    got += len(dec_chunk)
                    dict_tail = (dict_tail + dec_chunk)[-65536:]
                blobs.append(b"".join(chunks))
        elif comp_method == 2:
            assert eff_codec is not None
            if version >= 5:
                comp_blobs_sz = size_comp_total - size_comp_buf1 - size_comp_buf2
                blobs = eff_codec.decompress_zstd_blobs(block[pos : pos + comp_blobs_sz], blob_lengths)
                pos += comp_blobs_sz
            else:
                b_cursor = size_uncomp_buf1
                for blen in blob_lengths:
                    blobs.append(buf1_full[b_cursor : b_cursor + blen]); b_cursor += blen

    t_pos = ol_pos = blob_idx = 0

    def get_str(sid: int) -> str:
        return strings_v[sid] if 0 <= sid < len(strings_v) else ""

    def read_type() -> tuple[int, int, int]:
        nonlocal t_pos
        db = types_bytes[t_pos]; t_pos += 1
        fl = subfl = 0
        if version >= 3:
            if db & 0x80: fl = types_bytes[t_pos]; t_pos += 1
            if db & 0x40: subfl = types_bytes[t_pos]; t_pos += 1
            db &= 0x3F
        else:
            if db & 0x80:
                raw_fl = types_bytes[t_pos]; t_pos += 1
                fl = 1 if raw_fl & 1 else (2 if raw_fl & 2 else (3 if raw_fl & 8 else (4 if raw_fl & 16 else (5 if raw_fl & 32 else 0))))
            db &= 0x7F
        return db, fl, subfl

    def read_node(dtype: int, fl: int, subfl: int, lane: _LaneBuffer) -> KVNode:
        nonlocal ol_pos, blob_idx
        if dtype == NT_NULL: return KVNode(NT_NULL, None, fl, subfl)
        if dtype in (NT_BOOL_TRUE, NT_BOOL_FALSE): return KVNode(NT_BOOL, dtype == NT_BOOL_TRUE, fl, subfl)
        if dtype == NT_BOOL: return KVNode(NT_BOOL, lane.u8() != 0, fl, subfl)
        if dtype in (NT_INT64_ZERO, NT_INT64_ONE): return KVNode(NT_INT64, 0 if dtype == NT_INT64_ZERO else 1, fl, subfl)
        if dtype in (NT_UINT32_ZERO, NT_UINT32_ONE): return KVNode(NT_UINT32, 0 if dtype == NT_UINT32_ZERO else 1, fl, subfl)
        if dtype in (NT_DOUBLE_ZERO, NT_DOUBLE_ONE): return KVNode(NT_DOUBLE, 0.0 if dtype == NT_DOUBLE_ZERO else 1.0, fl, subfl)
        if dtype == NT_INT8: return KVNode(NT_INT8, lane.i8(), fl, subfl)
        if dtype == NT_UINT8: return KVNode(NT_UINT8, lane.u8(), fl, subfl)
        if dtype == NT_INT16: return KVNode(NT_INT16, lane.i16(), fl, subfl)
        if dtype == NT_UINT16: return KVNode(NT_UINT16, lane.u16(), fl, subfl)
        if dtype == NT_INT32: return KVNode(NT_INT32, lane.i32(), fl, subfl)
        if dtype == NT_UINT32: return KVNode(NT_UINT32, lane.u32(), fl, subfl)
        if dtype == NT_FLOAT: return KVNode(NT_FLOAT, lane.f32(), fl, subfl)
        if dtype == NT_INT64: return KVNode(NT_INT64, lane.i64(), fl, subfl)
        if dtype == NT_UINT64: return KVNode(NT_UINT64, lane.u64(), fl, subfl)
        if dtype == NT_DOUBLE: return KVNode(NT_DOUBLE, lane.f64(), fl, subfl)
        if dtype == NT_STRING: return KVNode(NT_STRING, get_str(main_lane.i32()), fl, subfl)
        if dtype == NT_BLOB:
            if version < 2:
                blen = main_lane.i32(); b = main_lane.b1[main_lane.p1 : main_lane.p1 + blen]; main_lane.p1 += blen
            else:
                b = blobs[blob_idx]; blob_idx += 1
            return KVNode(NT_BLOB, bytes(b), fl, subfl)
        if dtype == NT_ARRAY:
            alen = main_lane.i32()
            return KVNode(NT_ARRAY, [read_node(*read_type(), main_lane) for _ in range(alen)], fl, subfl)
        if dtype in (NT_ARRAY_TYPED, NT_ARRAY_BYTE_LEN, NT_ARRAY_AUX):
            alen = main_lane.i32() if dtype == NT_ARRAY_TYPED else main_lane.u8()
            sub_t, sub_f, sub_sf = read_type()
            elem_lane = aux_lane if dtype == NT_ARRAY_AUX else main_lane
            return KVNode(NT_ARRAY, [read_node(sub_t, sub_f, sub_sf, elem_lane) for _ in range(alen)], fl, subfl)
        if dtype == NT_OBJECT:
            if version >= 5:
                olen = struct.unpack_from("<i", obj_lengths_bytes, ol_pos)[0]; ol_pos += 4
            else:
                olen = main_lane.i32()
            pairs = [(get_str(main_lane.i32()), read_node(*read_type(), main_lane)) for _ in range(olen)]
            return KVNode(NT_OBJECT, pairs, fl, subfl)
        raise ValueError(f"Unsupported KV3 node type: {dtype}")

    return format_guid, read_node(*read_type(), main_lane)


def decode_kv3_plain(block: bytes, codec: NativeCompression | None = None) -> Any:
    """Decode BinaryKV3 v1..v5 into plain Python dicts/lists/scalars."""
    return kvnode_to_plain(decode_typed_kv3(block, codec)[1])


# ---------------------------------------------------------------------------
# Pure-Stdlib `.vmdl_c` Metadata, Hitbox, Attachment & Meshgroup Inspector
# ---------------------------------------------------------------------------
def render_model(mdl: str) -> str:
    return PATCHED_MODEL_REMAP.get(mdl, mdl)


def render_models(mdls: list[str]) -> list[str]:
    return [render_model(m) for m in mdls]


class Source2ModelInspector:
    """In-process pure-stdlib `.vmdl_c` `DATA`, `RERL`, and `MDAT` metadata reader."""

    def __init__(
        self,
        vpk_path: Path,
        pak: VpkArchive,
        addon_game_dir: Path | None = None,
        *,
        error_cls: type[Exception] = ValueError,
    ) -> None:
        self.vpk_path = vpk_path
        self.pak = pak
        self.addon_game_dir = addon_game_dir or (REPO_ROOT / "addons" / "outworld_tavern" / "game")
        self.error_cls = error_cls
        self._cache: dict[str, ModelVpkMeta] = {}
        self._metrics_cache: dict[str, ModelIdleWargameMetrics] = {}
        self._codec: NativeCompression | None = None

    def model_exists(self, mdl: str) -> bool:
        if not mdl:
            return False
        rel_c = render_model(mdl).lstrip("/") + "_c"
        raw_c = mdl.lstrip("/") + "_c"
        return (raw_c in self.pak) or (rel_c in self.pak) or (self.addon_game_dir / rel_c).is_file()

    def inspect(self, mdl: str) -> ModelVpkMeta:
        norm = mdl.strip().lstrip("/")
        if norm in self._cache:
            return self._cache[norm]

        vpk_rel_c = norm + "_c"
        local_c = self.addon_game_dir / (render_model(norm) + "_c")
        if vpk_rel_c not in self.pak and not local_c.is_file():
            raise self.error_cls(f"Model not found in pak01_dir.vpk or local addon: {norm}")

        if self._codec is None:
            self._codec = get_native_codec()
        raw = self.pak[vpk_rel_c].read() if vpk_rel_c in self.pak else local_c.read_bytes()
        rc = parse_resource_container(raw)
        data_doc: dict[str, Any] = {}
        mdat_docs: list[dict[str, Any]] = []
        rerl_refs: list[str] = []
        for blk in rc["blocks"]:
            btype, bdata = blk["type"], blk["data"]
            if btype == "RERL":
                rerl_refs.extend(parse_rerl_binary(bdata))
            elif btype == "DATA":
                obj = decode_kv3_plain(bdata, self._codec)
                if isinstance(obj, dict):
                    data_doc = obj
            elif btype == "MDAT":
                obj = decode_kv3_plain(bdata, self._codec)
                if isinstance(obj, dict):
                    mdat_docs.append(obj)

        embedded_vpcfs = sorted({
            r for r in rerl_refs if r.endswith(".vpcf") and "generic_gameplay/dust_impact" not in r
        })
        m_mesh_groups = [str(x) for x in (data_doc.get("m_meshGroups") or [])]
        ref_mesh_masks = [int(x) & 0xFFFFFFFFFFFFFFFF for x in (data_doc.get("m_refMeshGroupMasks") or [])]
        ref_lod_masks = [int(x) for x in (data_doc.get("m_refLODGroupMasks") or [])]
        raw_def = data_doc.get("m_nDefaultMeshGroupMask", 0xFFFFFFFFFFFFFFFF)
        default_mask = (int(raw_def) & 0xFFFFFFFFFFFFFFFF) if raw_def is not None else 0xFFFFFFFFFFFFFFFF
        mat_groups = [
            str(mg.get("m_name", ""))
            for mg in (data_doc.get("m_materialGroups") or [])
            if isinstance(mg, dict) and mg.get("m_name") is not None
        ]

        scene_bounds: list[tuple[list[float], list[float]]] = []
        hb_bounds: list[tuple[list[float], list[float]]] = []
        hitboxes: list[str] = []
        attachments: list[str] = []
        for md in mdat_docs:
            for so in md.get("m_sceneObjects") or []:
                if isinstance(so, dict) and isinstance(so.get("m_vMinBounds"), list) and isinstance(so.get("m_vMaxBounds"), list):
                    scene_bounds.append((so["m_vMinBounds"], so["m_vMaxBounds"]))
            for hbs in md.get("m_hitboxsets") or []:
                val = hbs.get("value", hbs) if isinstance(hbs, dict) else {}
                if isinstance(val, dict):
                    for hb in val.get("m_HitBoxes") or []:
                        if isinstance(hb, dict):
                            hnm = str(hb.get("m_name") or "")
                            if hnm and hnm not in hitboxes:
                                hitboxes.append(hnm)
                            if isinstance(hb.get("m_vMinBounds"), list) and isinstance(hb.get("m_vMaxBounds"), list):
                                hb_bounds.append((hb["m_vMinBounds"], hb["m_vMaxBounds"]))
            for att in md.get("m_attachments") or []:
                if isinstance(att, dict):
                    anm = str(att.get("key") or (att.get("value") or {}).get("m_name") or "")
                    if anm and anm not in attachments:
                        attachments.append(anm)

        bounds = scene_bounds or hb_bounds
        if bounds:
            x0, y0, z0 = min(float(b[0][0]) for b in bounds), min(float(b[0][1]) for b in bounds), min(float(b[0][2]) for b in bounds)
            x1, y1, z1 = max(float(b[1][0]) for b in bounds), max(float(b[1][1]) for b in bounds), max(float(b[1][2]) for b in bounds)
            z_min, z_max = round(z0, 2), round(max(z0 + 20.0, z1), 2)
            unscaled_xy = round(max(36.0, x1 - x0, y1 - y0), 2)
        else:
            z_min, z_max, unscaled_xy = 0.0, 165.0, 140.0

        meta = ModelVpkMeta(
            model=norm,
            m_meshGroups=m_mesh_groups,
            m_refMeshGroupMasks=ref_mesh_masks,
            m_refLODGroupMasks=ref_lod_masks,
            m_nDefaultMeshGroupMask=default_mask,
            material_groups=mat_groups,
            embedded_vpcfs=embedded_vpcfs,
            vmdl_z_min=z_min,
            vmdl_z_max=z_max,
            unscaled_xy=unscaled_xy,
            hitboxes=hitboxes,
            attachments=attachments,
        )
        self._cache[norm] = meta
        return meta

    def _read_decoded_blocks(self, norm: str) -> dict[str, Any]:
        vpk_rel_c = norm + "_c"
        local_c = self.addon_game_dir / (render_model(norm) + "_c")
        if vpk_rel_c not in self.pak and not local_c.is_file():
            raise self.error_cls(f"Model not found in pak01_dir.vpk or local addon: {norm}")
        if self._codec is None:
            self._codec = get_native_codec()
        raw = self.pak[vpk_rel_c].read() if vpk_rel_c in self.pak else local_c.read_bytes()
        rc = parse_resource_container(raw)
        out: dict[str, Any] = {"MDAT": []}
        for blk in rc["blocks"]:
            btype = blk["type"]
            if btype in ("DATA", "ASEQ", "AGRP", "ANIM"):
                obj = decode_kv3_plain(blk["data"], self._codec)
                if isinstance(obj, dict):
                    out[btype] = obj
            elif btype == "MDAT":
                obj = decode_kv3_plain(blk["data"], self._codec)
                if isinstance(obj, dict):
                    out["MDAT"].append(obj)
        return out

    def inspect_idle_wargame_metrics(self, mdl: str) -> ModelIdleWargameMetrics:
        """Decode frame-0 `ACT_DOTA_IDLE` skeletal FK + `MDAT[0]` hitboxes into intrinsic wargame bounds."""
        norm = mdl.strip().lstrip("/")
        if norm in self._metrics_cache:
            return self._metrics_cache[norm]

        if norm == "models/heroes/wisp/wisp.vmdl":
            wisp_m = ModelIdleWargameMetrics(
                model=norm,
                vmdl_z_min=0.0,
                vmdl_z_max=148.0,
                unscaled_crown_z=148.0,
                unscaled_xy=56.0,
                idle_root_dz=0.0,
                unscaled_core_torso_r=28.0,
                unscaled_wingspan_xy=56.0,
                unscaled_front_snout_x=28.0,
                unscaled_hitloc_z=74.0,
            )
            self._metrics_cache[norm] = wisp_m
            return wisp_m

        blks = self._read_decoded_blocks(norm)
        data = blks.get("DATA") or {}
        mdats: list[dict[str, Any]] = blks.get("MDAT") or []
        mdat0: dict[str, Any] = mdats[0] if mdats else {}

        s_bounds: list[tuple[list[float], list[float]]] = []
        for md in mdats:
            for so in md.get("m_sceneObjects") or []:
                if isinstance(so, dict) and isinstance(so.get("m_vMinBounds"), list) and isinstance(so.get("m_vMaxBounds"), list):
                    s_bounds.append((so["m_vMinBounds"], so["m_vMaxBounds"]))

        src_blks = blks
        if is_tiny_rig("", norm) and norm != TINY_BASE_ANIM_MODEL:
            has_detailed_default_hb = any(
                str(hbs.get("key") or (hbs.get("value") or {}).get("m_name") or "").lower() == "default"
                and len(((hbs.get("value") or hbs).get("m_HitBoxes") or [])) >= 4
                for hbs in (mdat0.get("m_hitboxsets") or [])
                if isinstance(hbs, dict)
            )
            if ("ANIM" not in blks or not has_detailed_default_hb) and self.model_exists(TINY_BASE_ANIM_MODEL):
                src_blks = self._read_decoded_blocks(TINY_BASE_ANIM_MODEL)
                mdat0 = (src_blks.get("MDAT") or [{}])[0]
                data = src_blks.get("DATA") or data

        skel = data.get("m_modelSkeleton") or {}
        bnames = [str(n) for n in (skel.get("m_boneName") or [])]
        parents = [int(p) for p in (skel.get("m_nParent") or [])]
        bpos_bind = [
            (float(p[0]), float(p[1]), float(p[2]))
            for p in (skel.get("m_bonePosParent") or [])
            if isinstance(p, (list, tuple)) and len(p) >= 3
        ]
        brot_bind = [
            (float(r[0]), float(r[1]), float(r[2]), float(r[3]))
            for r in (skel.get("m_boneRotParent") or [])
            if isinstance(r, (list, tuple)) and len(r) >= 4
        ]
        nb = len(bnames)
        bidx = {n: i for i, n in enumerate(bnames)}
        bidx_low = {n.lower(): i for i, n in enumerate(bnames)}

        def compute_fk(
            pos_arr: list[tuple[float, float, float]],
            rot_arr: list[tuple[float, float, float, float]],
        ) -> tuple[list[tuple[float, float, float]], list[tuple[float, float, float, float]]]:
            wpos: list[tuple[float, float, float]] = [(0.0, 0.0, 0.0)] * nb
            wrot: list[tuple[float, float, float, float]] = [(0.0, 0.0, 0.0, 1.0)] * nb
            for i in range(nb):
                p = parents[i] if i < len(parents) else -1
                lp = pos_arr[i] if i < len(pos_arr) else (0.0, 0.0, 0.0)
                lr = rot_arr[i] if i < len(rot_arr) else (0.0, 0.0, 0.0, 1.0)
                if p < 0 or p >= i:
                    wpos[i] = lp
                    wrot[i] = lr
                else:
                    rp = _quat_rot(wrot[p], lp)
                    wpos[i] = (wpos[p][0] + rp[0], wpos[p][1] + rp[1], wpos[p][2] + rp[2])
                    wrot[i] = _quat_mul(wrot[p], lr)
            return wpos, wrot

        bind_wpos, _bind_wrot = compute_fk(bpos_bind, brot_bind)
        idle_pos = list(bpos_bind) if len(bpos_bind) == nb else [(0.0, 0.0, 0.0)] * nb
        idle_rot = list(brot_bind) if len(brot_bind) == nb else [(0.0, 0.0, 0.0, 1.0)] * nb

        aseq = src_blks.get("ASEQ")
        agrp = src_blks.get("AGRP")
        anim = src_blks.get("ANIM")
        picked_anim: dict[str, Any] | None = None
        if isinstance(anim, dict) and isinstance(agrp, dict) and nb > 0:
            anim_by_name = {
                str(a.get("m_name") or ""): a
                for a in (anim.get("m_animArray") or [])
                if isinstance(a, dict)
            }
            if isinstance(aseq, dict):
                seq_names = [str(x) for x in (aseq.get("m_localSequenceNameArray") or [])]
                seqs = [s for s in (aseq.get("m_localS1SeqDescArray") or []) if isinstance(s, dict)]

                def _seq_to_anim(s_desc: dict[str, Any]) -> dict[str, Any] | None:
                    ref = (s_desc.get("m_fetch") or {}).get("m_localReferenceArray") or []
                    if ref and 0 <= int(ref[0]) < len(seq_names):
                        cand_nm = seq_names[int(ref[0])]
                        if cand_nm in anim_by_name:
                            return anim_by_name[cand_nm]
                    return anim_by_name.get(str(s_desc.get("m_sName") or ""))

                # 1. Exact unmodified ACT_DOTA_IDLE (`len(acts) == 1`)
                for s_desc in seqs:
                    acts = [
                        str(a.get("m_name") or "")
                        for a in (s_desc.get("m_activityArray") or [])
                        if isinstance(a, dict)
                    ]
                    if acts == ["ACT_DOTA_IDLE"]:
                        cand = _seq_to_anim(s_desc)
                        if cand is not None:
                            picked_anim = cand
                            break
                # 2. Modified ACT_DOTA_IDLE (e.g., arcana rigs without unmodified idle), avoiding injured/aggressive
                if picked_anim is None:
                    mod_cands: list[tuple[int, int, dict[str, Any]]] = []
                    for s_desc in seqs:
                        acts = [
                            str(a.get("m_name") or "")
                            for a in (s_desc.get("m_activityArray") or [])
                            if isinstance(a, dict)
                        ]
                        if "ACT_DOTA_IDLE" in acts:
                            cand = _seq_to_anim(s_desc)
                            if cand is not None:
                                is_bad = int(any(m in ("injured", "aggressive", "stun", "die", "rare") for m in acts))
                                mod_cands.append((is_bad, len(acts), cand))
                    if mod_cands:
                        mod_cands.sort(key=lambda x: (x[0], x[1]))
                        picked_anim = mod_cands[0][2]
                # 3. First *idle* sequence fallback
                if picked_anim is None:
                    for s_desc in seqs:
                        sn_low = str(s_desc.get("m_sName") or "").lower()
                        if "idle" in sn_low and "injured" not in sn_low:
                            cand = _seq_to_anim(s_desc)
                            if cand is not None:
                                picked_anim = cand
                                break
            if picked_anim is None:
                for anm_k, anm_v in anim_by_name.items():
                    if "idle" in anm_k.lower():
                        picked_anim = anm_v
                        break

        if picked_anim is not None and isinstance(anim, dict) and isinstance(agrp, dict):
            decs = [str(d.get("m_szName") or "") for d in (anim.get("m_decoderArray") or []) if isinstance(d, dict)]
            segs = anim.get("m_segmentArray") or []
            channels = (agrp.get("m_decodeKey") or {}).get("m_dataChannelArray") or []
            fbs = (picked_anim.get("m_pData") or {}).get("m_frameblockArray") or []
            if fbs and isinstance(fbs[0], dict):
                for seg_i in fbs[0].get("m_segmentIndexArray") or []:
                    if not (0 <= int(seg_i) < len(segs)):
                        continue
                    seg = segs[int(seg_i)]
                    if not isinstance(seg, dict):
                        continue
                    lc = int(seg.get("m_nLocalChannel", -1))
                    cont = seg.get("m_container")
                    if not isinstance(cont, (bytes, bytearray)) or len(cont) < 8 or not (0 <= lc < len(channels)):
                        continue
                    ch = channels[lc]
                    ch_var = str(ch.get("m_szVariableName") or "")
                    if ch_var not in ("Position", "Angle"):
                        continue
                    el_to_bone = dict(zip(ch.get("m_nElementIndexArray") or [], ch.get("m_szElementNameArray") or []))
                    dec_i, _card, n_el, _sz = struct.unpack_from("<4H", cont, 0)
                    if not (0 <= dec_i < len(decs)) or n_el <= 0 or len(cont) < 8 + 2 * n_el:
                        continue
                    dname = decs[dec_i]
                    el_ids = struct.unpack_from(f"<{n_el}H", cont, 8)
                    off = 8 + 2 * n_el
                    if ch_var == "Position":
                        if dname in ("CCompressedStaticVector3", "CCompressedAnimVector3") and off + n_el * 6 <= len(cont):
                            for i, eid in enumerate(el_ids):
                                bn = el_to_bone.get(eid)
                                bi = bidx.get(bn) if bn else None
                                if bi is not None:
                                    vx, vy, vz = struct.unpack_from("<3e", cont, off + i * 6)
                                    idle_pos[bi] = (float(vx), float(vy), float(vz))
                        elif dname in ("CCompressedStaticFullVector3", "CCompressedFullVector3") and off + n_el * 12 <= len(cont):
                            for i, eid in enumerate(el_ids):
                                bn = el_to_bone.get(eid)
                                bi = bidx.get(bn) if bn else None
                                if bi is not None:
                                    vx, vy, vz = struct.unpack_from("<3f", cont, off + i * 12)
                                    idle_pos[bi] = (float(vx), float(vy), float(vz))
                        elif dname == "CCompressedDeltaVector3" and off + n_el * 18 <= len(cont):
                            for i, eid in enumerate(el_ids):
                                bn = el_to_bone.get(eid)
                                bi = bidx.get(bn) if bn else None
                                if bi is not None:
                                    bx, by, bz = struct.unpack_from("<3f", cont, off + i * 12)
                                    dx, dy, dz = struct.unpack_from("<3e", cont, off + n_el * 12 + i * 6)
                                    idle_pos[bi] = (float(bx + dx), float(by + dy), float(bz + dz))
                    elif ch_var == "Angle":
                        if dname in ("CCompressedStaticQuaternion", "CCompressedAnimQuaternion") and off + n_el * 6 <= len(cont):
                            for i, eid in enumerate(el_ids):
                                bn = el_to_bone.get(eid)
                                bi = bidx.get(bn) if bn else None
                                if bi is not None:
                                    idle_rot[bi] = decode_quat48(cont, off + i * 6)
                        elif dname == "CCompressedFullQuaternion" and off + n_el * 16 <= len(cont):
                            for i, eid in enumerate(el_ids):
                                bn = el_to_bone.get(eid)
                                bi = bidx.get(bn) if bn else None
                                if bi is not None:
                                    qx, qy, qz, qw = struct.unpack_from("<4f", cont, off + i * 16)
                                    idle_rot[bi] = (float(qx), float(qy), float(qz), float(qw))

        idle_wpos, idle_wrot = compute_fk(idle_pos, idle_rot)

        idle_root_dz = 0.0
        if nb > 0:
            best_r: int | None = None
            for i in range(nb):
                if bnames[i].lower() in ("root", "root0_jnt", "root_0", "root_jnt"):
                    best_r = i
                    break
            if best_r is None:
                for i in range(nb):
                    if bnames[i].lower() in ("pelvis", "root_motion", "hip", "hips"):
                        best_r = i
                        break
            if best_r is None:
                root_idxs = [i for i, p in enumerate(parents) if p == -1]
                for ri in root_idxs:
                    if abs(idle_wpos[ri][2] - bind_wpos[ri][2]) > 0.01:
                        best_r = ri
                        break
                if best_r is None and root_idxs:
                    best_r = root_idxs[0]
            if best_r is not None:
                idle_root_dz = idle_wpos[best_r][2] - bind_wpos[best_r][2]

        hbs_all: list[tuple[str, float, float, float, float, float, float]] = []
        has_weapon_hbset = False
        for hbs in mdat0.get("m_hitboxsets") or []:
            if not isinstance(hbs, dict):
                continue
            set_name = str(hbs.get("key") or (hbs.get("value") or {}).get("m_name") or "").lower()
            if set_name in ("weapon", "weapons", "weapon_left", "weapon_right"):
                has_weapon_hbset = True
            if set_name not in ("default", "head", "head_mount"):
                continue
            val = hbs.get("value", hbs)
            if not isinstance(val, dict):
                continue
            for hb in val.get("m_HitBoxes") or []:
                if not isinstance(hb, dict):
                    continue
                mn, mx = hb.get("m_vMinBounds"), hb.get("m_vMaxBounds")
                if not (isinstance(mn, list) and isinstance(mx, list) and len(mn) >= 3 and len(mx) >= 3):
                    continue
                bname = str(hb.get("m_sBoneName") or hb.get("m_name") or "")
                ldx = abs(float(mx[0]) - float(mn[0]))
                ldy = abs(float(mx[1]) - float(mn[1]))
                ldz = abs(float(mx[2]) - float(mn[2]))
                if (ldx * ldy * ldz) > 2.2e6 and min(ldx, ldy, ldz) > 105.0:
                    continue
                if ldz > 115.0 and _BACK_DRAPE_BONE_RE.search(bname):
                    continue
                bi = bidx.get(bname)
                if bi is None:
                    bi = bidx_low.get(bname.lower())
                wp = idle_wpos[bi] if (bi is not None and bi < len(idle_wpos)) else (0.0, 0.0, 0.0)
                wr = idle_wrot[bi] if (bi is not None and bi < len(idle_wrot)) else (0.0, 0.0, 0.0, 1.0)
                xs: list[float] = []
                ys: list[float] = []
                zs: list[float] = []
                for cx in (float(mn[0]), float(mx[0])):
                    for cy in (float(mn[1]), float(mx[1])):
                        for cz in (float(mn[2]), float(mx[2])):
                            rx, ry, rz = _quat_rot(wr, (cx, cy, cz))
                            xs.append(wp[0] + rx)
                            ys.append(wp[1] + ry)
                            zs.append(wp[2] + rz)
                hbs_all.append((bname, min(xs), max(xs), min(ys), max(ys), min(zs), max(zs)))

        if s_bounds:
            sx0 = min(float(b[0][0]) for b in s_bounds)
            sy0 = min(float(b[0][1]) for b in s_bounds)
            sz0 = min(float(b[0][2]) for b in s_bounds)
            sx1 = max(float(b[1][0]) for b in s_bounds)
            sy1 = max(float(b[1][1]) for b in s_bounds)
            sz1 = max(float(b[1][2]) for b in s_bounds)
            mesh_dx = max(0.0, sx1 - sx0)
            mesh_dy = max(0.0, sy1 - sy0)
            mesh_xy = max(36.0, mesh_dx, mesh_dy)
        elif hbs_all:
            sx0 = min(h[1] for h in hbs_all)
            sy0 = min(h[3] for h in hbs_all)
            sz0 = min(h[5] for h in hbs_all)
            sx1 = max(h[2] for h in hbs_all)
            sy1 = max(h[4] for h in hbs_all)
            sz1 = max(h[6] for h in hbs_all)
            mesh_dx = max(0.0, sx1 - sx0)
            mesh_dy = max(0.0, sy1 - sy0)
            mesh_xy = max(36.0, mesh_dx, mesh_dy)
        else:
            sz0, sz1 = 0.0, 165.0
            mesh_dx = mesh_dy = mesh_xy = 140.0

        if len(hbs_all) <= 1:
            mn_d, mx_d = min(mesh_dx, mesh_dy), max(mesh_dx, mesh_dy)
            if mn_d > 0.0 and (mx_d / mn_d) > 1.8:
                core_torso_r = 0.5 * mn_d
            else:
                core_torso_r = 0.5 * math.sqrt(max(1.0, mesh_dx * mesh_dy))
            core_torso_r = max(16.0, core_torso_r)
            crown_z = max(32.0, sz1 + idle_root_dz)
            wingspan_xy = max(mesh_xy, 2.0 * core_torso_r)
            front_snout_x = core_torso_r
        else:
            hb_xy = max(
                max(h[2] for h in hbs_all) - min(h[1] for h in hbs_all),
                max(h[4] for h in hbs_all) - min(h[3] for h in hbs_all),
            )
            torso_hbs = [h for h in hbs_all if not _TORSO_EXCL_BONE_RE.search(h[0])] or hbs_all
            crown_hbs = [h for h in hbs_all if not _CROWN_EXCL_BONE_RE.search(h[0])] or hbs_all
            snout_hbs = [h for h in hbs_all if not _SNOUT_EXCL_BONE_RE.search(h[0])] or torso_hbs

            cx0 = min(h[1] for h in torso_hbs)
            cx1 = max(h[2] for h in torso_hbs)
            cy0 = min(h[3] for h in torso_hbs)
            cy1 = max(h[4] for h in torso_hbs)
            r_x = 0.5 * max(22.0, cx1 - cx0)
            r_y = 0.5 * max(22.0, cy1 - cy0)
            core_torso_r = 0.84 * max(math.sqrt(0.5 * (r_x * r_x + r_y * r_y)), 0.92 * r_y)

            hb_crown_z = max(h[6] for h in crown_hbs)
            mesh_idle_z = sz1 + idle_root_dz
            crown_z = mesh_idle_z if (hb_crown_z < mesh_idle_z <= hb_crown_z + 75.0) else hb_crown_z

            if hb_xy > 1.25 * mesh_xy:
                wingspan_xy = 0.5 * (mesh_xy + hb_xy)
            else:
                wingspan_xy = max(hb_xy, mesh_xy, 2.0 * core_torso_r)

            hb_snout_x = max(h[2] for h in snout_hbs)
            torso_center_x = 0.5 * (cx0 + cx1)
            neck_lead = hb_snout_x - torso_center_x
            if neck_lead > 52.0 and (not has_weapon_hbset) and r_y < 0.45 * r_x:
                front_snout_x = hb_snout_x + 0.55 * neck_lead
            else:
                front_snout_x = hb_snout_x

        att_hitloc_val: dict[str, Any] | None = None
        for md_att_src in (*mdats, *(src_blks.get("MDAT") or [])):
            if isinstance(md_att_src, dict):
                for att in md_att_src.get("m_attachments") or []:
                    if isinstance(att, dict) and str(att.get("key") or "") == "attach_hitloc":
                        cand_v = att.get("value")
                        if isinstance(cand_v, dict):
                            att_hitloc_val = cand_v
                            break
            if att_hitloc_val is not None:
                break
        if att_hitloc_val is not None:
            att_bname = str((att_hitloc_val.get("m_influenceNames") or [""])[0] or "")
            att_off_raw = (att_hitloc_val.get("m_vInfluenceOffsets") or [[0.0, 0.0, 0.0]])[0]
            att_off = (float(att_off_raw[0]), float(att_off_raw[1]), float(att_off_raw[2]))
            att_root_tf = bool((att_hitloc_val.get("m_bInfluenceRootTransform") or [False])[0])
            if att_root_tf or not att_bname:
                hitloc_z_val = att_off[2]
            else:
                att_bi = bidx.get(att_bname)
                if att_bi is None:
                    att_bi = bidx_low.get(att_bname.lower())
                if att_bi is not None and att_bi < len(idle_wpos):
                    hitloc_z_val = idle_wpos[att_bi][2] + _quat_rot(idle_wrot[att_bi], att_off)[2]
                else:
                    hitloc_z_val = 0.58 * max(32.0, crown_z)
        else:
            hitloc_z_val = 0.58 * max(32.0, crown_z)

        metrics = ModelIdleWargameMetrics(
            model=norm,
            vmdl_z_min=round(sz0, 2),
            vmdl_z_max=round(max(sz0 + 20.0, sz1), 2),
            unscaled_crown_z=round(max(32.0, crown_z), 2),
            unscaled_xy=round(mesh_xy, 2),
            idle_root_dz=round(idle_root_dz, 2),
            unscaled_core_torso_r=round(max(16.0, core_torso_r), 2),
            unscaled_wingspan_xy=round(max(36.0, wingspan_xy), 2),
            unscaled_front_snout_x=round(front_snout_x, 2),
            unscaled_hitloc_z=round(max(24.0, hitloc_z_val), 2),
        )
        self._metrics_cache[norm] = metrics
        return metrics


# ---------------------------------------------------------------------------
# Wearable Filters & Tiny / NS / TA / Io / Troll Custom Rig Helpers
# ---------------------------------------------------------------------------
def is_non_wearable_model(mdl: str, hero_npc: str = "") -> bool:
    ml = (mdl or "").strip().lower()
    if not ml:
        return True
    if hero_npc == "npc_dota_hero_techies" and "_arms/" in ml:
        return True
    if hero_npc in ("npc_dota_hero_shredder", "npc_dota_hero_sven") and ("siege_golem_" in ml or "glittering_hawk_" in ml):
        return False
    return any(sub in ml for sub in NON_WEARABLE_PATH_SUBSTRINGS)


is_non_wearable_unit_model = is_non_wearable_model


def filter_unit_wearables(
    models: list[str],
    rig_model: str = "",
    hero_npc: str = "",
    econ_tables: dict[str, Any] | None = None,
    item_defs: list[Any] | None = None,
) -> list[str]:
    """Filter summoned/error/rig-duplicate models and optionally deduplicate overlapping econ wearable slots."""
    rig_norm = (rig_model or "").strip().lower()
    cleaned: list[str] = []
    seen_mdls: set[str] = set()
    for m in models:
        ms = str(m or "").strip()
        mn = ms.lower()
        if not mn or mn == rig_norm or mn in seen_mdls or is_non_wearable_model(ms, hero_npc):
            continue
        if rig_norm == "models/heroes/luna/luna.vmdl" and mn == "models/heroes/luna/luna_head.vmdl":
            continue
        seen_mdls.add(mn)
        cleaned.append(ms)
    if not econ_tables or len(cleaned) <= 1:
        return cleaned

    mp_map: dict[str, list[dict[str, Any]]] = econ_tables.get("mp_to_items", {})
    exp_defs = {int(d) for d in (item_defs or []) if str(d).isdigit()}
    resolved_meta: list[tuple[str, int | None, str, str, bool]] = []
    for m in cleaned:
        cands = mp_map.get(m, [])
        if not cands:
            resolved_meta.append((m, None, "", "", False))
            continue
        best = sorted(
            cands,
            key=lambda c: (
                1 if int(c["def_id"]) in exp_defs else 0,
                1 if (hero_npc and hero_npc in c.get("heroes", [])) else 0,
                2 if c.get("prefab") == "wearable" else (1 if c.get("prefab") == "default_item" else 0),
                -int(c["def_id"]),
            ),
            reverse=True,
        )[0]
        prefab_s = str(best.get("prefab") or "")
        raw_slot = str(best.get("slot") or "").strip().lower()
        norm_slot = "weapon" if (not raw_slot and prefab_s in ("wearable", "default_item")) else raw_slot
        if norm_slot in _META_NON_EQUIP_SLOTS:
            norm_slot = ""
        resolved_meta.append((m, int(best["def_id"]), prefab_s, norm_slot, bool(best.get("is_additional"))))

    slot_has_custom = {sl for (_m, _did, pf, sl, is_add) in resolved_meta if sl and pf != "default_item" and not is_add}
    deduped: list[str] = []
    occupied_slots: dict[str, int] = {}
    for m, did, pf, sl, is_add in resolved_meta:
        if is_add or not sl or did is None:
            deduped.append(m)
            continue
        if pf == "default_item" and sl in slot_has_custom:
            continue
        prev_did = occupied_slots.get(sl)
        if prev_did is not None and prev_did != did:
            continue
        occupied_slots[sl] = did
        deduped.append(m)

    if hero_npc == "npc_dota_hero_keeper_of_the_light":
        kotl_defaults = (
            "models/heroes/keeper_of_the_light/kotl_mount.vmdl",
            "models/heroes/keeper_of_the_light/kotl_horse_accesories.vmdl",
        )
        kotl_mount_subs = ("mount", "horse", "stag", "griffin", "pegasus", "steed", "roehrin")
        has_custom_mount = ("mount" in slot_has_custom) or any(
            w.lower() not in kotl_defaults
            and (
                any(sub in w.lower() for sub in kotl_mount_subs)
                or any(str(it.get("slot") or "").strip().lower() == "mount" and it.get("prefab") != "default_item" for it in mp_map.get(w, []))
            )
            for w in deduped
        )
        if has_custom_mount:
            deduped = [w for w in deduped if w.lower() not in kotl_defaults]
    elif hero_npc == "npc_dota_hero_alchemist":
        alch_goblin_head = "models/heroes/alchemist/alchemist_goblin_head.vmdl"
        has_razzil_neck_hat = ("neck" in slot_has_custom) or any(
            not w.lower().startswith("models/heroes/alchemist/")
            and (
                any(sub in w.lower() for sub in ("_hat", "hat.", "_head", "head_", "/head/", "_helm", "crown", "_hair", "_neck"))
                or any(str(it.get("slot") or "").strip().lower() in ("neck", "head") and it.get("prefab") != "default_item" for it in mp_map.get(w, []))
            )
            for w in deduped
        )
        if has_razzil_neck_hat:
            deduped = [w for w in deduped if w.lower() != alch_goblin_head]
    return deduped


filter_hero_wearables = filter_unit_wearables


def is_tiny_rig(hero_npc: str, rig_mdl: str) -> bool:
    rl = (rig_mdl or "").strip().lower()
    return hero_npc == "npc_dota_hero_tiny" or "/tiny/" in rl or "/tiny_0" in rl


def split_tiny_body_and_weapon(
    rig_mdl: str, wearables: list[str], *, ensure_default_tree: bool = False
) -> tuple[str, list[str], list[str]]:
    """Split Tiny Grow-4 body rig from tree/weapon wearables, returning `(eff_rig, weapons, extra_anim_precache)`."""
    rl = (rig_mdl or "").lower()
    rig_is_grow4 = any(tok in rl for tok in ("lvl_04", "_t4", "_large", "_giant_04", "tiny_astral_order_back", "tiny_04"))
    body_mdl = rig_mdl if rig_is_grow4 else ""
    weap_mdls: list[str] = []
    for wm in wearables:
        wl = wm.lower()
        if "tiny_01" in wl or "tiny_02" in wl or "tiny_03" in wl:
            continue
        if any(tok in wl for tok in ("weapon", "sword", "_tree", "club", "palm", "haunted_tree", "crystal_vine")):
            weap_mdls.append(wm)
        elif not body_mdl and any(tok in wl for tok in ("lvl_04", "_t4", "_large", "_giant_04", "_back.vmdl", "_04.vmdl")):
            body_mdl = wm
    if ensure_default_tree and not weap_mdls:
        weap_mdls.append(DEFAULT_TINY_TREE_MODEL)
    eff_rig = body_mdl if body_mdl else TINY_BASE_ANIM_MODEL
    extra_anim_pc = [TINY_BASE_ANIM_MODEL] if eff_rig != TINY_BASE_ANIM_MODEL else []
    return eff_rig, weap_mdls, extra_anim_pc


def resolve_ns_night_wearables(day_wearables: list[str]) -> list[str]:
    out: list[str] = []
    for wm in day_wearables:
        if wm.endswith("_night.vmdl"):
            out.append(wm)
        elif "/black_nihility/black_nihility_" in wm:
            out.append(wm.replace("/black_nihility/black_nihility_", "/black_nihility/black_nihility_night_"))
        elif wm.endswith(".vmdl"):
            out.append(wm[:-5] + "_night.vmdl")
        else:
            out.append(wm)
    return out


def resolve_ta_or_io_projectile(
    hero_npc: str, wearables: list[str], default_proj: str = "", default_speed: int = 1100
) -> tuple[str, int]:
    """Resolve Templar Assassin Focal / Io Calavera immortal attack projectiles and speeds."""
    if hero_npc == "npc_dota_hero_templar_assassin":
        has_focal = any("psi_blades_immortal.vmdl" in w.lower() for w in wearables)
        proj = (
            "particles/econ/items/templar_assassin/templar_assassin_focal/ta_focal_base_attack.vpcf"
            if has_focal
            else "particles/units/heroes/hero_templar_assassin/templar_assassin_base_attack.vpcf"
        )
        return proj, (default_speed if default_speed > 0 else 1000)
    if hero_npc == "npc_dota_hero_wisp":
        has_cal = any("io_calavera" in w.lower() for w in wearables)
        proj = (
            "particles/econ/items/wisp/calavera/io_calavera_attack.vpcf"
            if has_cal
            else "particles/units/heroes/hero_wisp/wisp_base_attack.vpcf"
        )
        return proj, 1200
    return default_proj, (default_speed if default_speed > 0 else 1100)


def resolve_io_ti7_extra_assets(wearables: list[str]) -> tuple[list[str], list[str], list[str]]:
    lows = [wm.lower() for wm in wearables if wm]
    mdls: list[str] = []
    pfxs: list[str] = []
    pfolders: list[str] = []
    if any("io_ti7" in wl for wl in lows):
        mdls.extend(["models/items/io/io_ti7/io_ti7_heart.vmdl", "models/items/io/io_ti7/io_ti7_additive.vmdl"])
        pfxs.append("particles/econ/items/wisp/wisp_ambient_ti7.vpcf")
        pfolders.append("particles/econ/items/wisp")
    if any("dark_carnival_io" in wl for wl in lows):
        mdls.append("models/items/io/dark_carnival_io/dark_carnival_io_card.vmdl")
        pfxs.extend([
            "particles/econ/items/wisp/io_carnival/io_carnival_ambient.vpcf",
            "particles/econ/items/wisp/io_carnival/io_carnival_guardian.vpcf",
            "particles/econ/items/wisp/io_carnival/io_carnival_guardian_explosion.vpcf",
            "particles/units/heroes/hero_wisp/wisp_attack_warmup.vpcf",
        ])
        pfolders.append("particles/econ/items/wisp/io_carnival")
    return mdls, pfxs, pfolders


def compute_unit_flags(
    hero_npc: str, rig_mdl: str, wearables_list: list[str], is_melee: bool, day_night_swap: bool = False
) -> int:
    rig_low = (rig_mdl or "").strip().lower()
    w_lows = [wm.lower() for wm in wearables_list if wm]
    flags = 0
    if is_tiny_rig(hero_npc, rig_low):
        flags |= FLAG_TINY_RIG
        if not any(tok in wl for wl in w_lows for tok in ("weapon", "sword", "tree", "club", "palm", "crystal_vine")):
            flags |= FLAG_TINY_DEFAULT_TREE
        if "tiny_prestige" in rig_low or any("tiny_prestige" in wl for wl in w_lows):
            flags |= FLAG_TINY_PRESTIGE
        if "ti9_cache" in rig_low or "palm" in rig_low or any("ti9_cache" in wl or "palm" in wl for wl in w_lows):
            flags |= FLAG_TINY_PALM
    if hero_npc == "npc_dota_hero_templar_assassin" or "lanaya" in rig_low or "templar_assassin" in rig_low:
        flags |= FLAG_TA_PSI_BLADES
    if hero_npc == "npc_dota_hero_night_stalker" or "nightstalker" in rig_low or day_night_swap:
        flags |= FLAG_NS_NIGHT_SWAP
    if "heroes/wisp/wisp.vmdl" in rig_low and not any(
        tok in wl for wl in w_lows for tok in ("io_ti7", "dark_carnival_io", "io_calavera")
    ):
        flags |= FLAG_WISP_ZERO_MESH
    if any(tok in wl for wl in w_lows for tok in ("io_ti7", "dark_carnival_io", "io_calavera")):
        flags |= FLAG_IO_TI7_IDLE_SEQ
    if (hero_npc == "npc_dota_hero_troll_warlord" or rig_low == "models/heroes/troll_warlord/troll_warlord.vmdl") and is_melee:
        flags |= FLAG_TROLL_MELEE
    return flags


def compute_prebaked_activity_modifiers(
    hero_npc: str,
    rig_mdl: str,
    rig_mg: str,
    wearables_list: list[str],
    wearable_act_mods_all: dict[str, list[str]],
    is_melee: bool,
) -> list[str]:
    eff_rig = (rig_mdl or "").strip().lower()
    mg = str(rig_mg or "").strip()
    out: list[str] = []
    seen: set[str] = set()

    def _add(mod: str) -> None:
        if mod and mod not in seen:
            seen.add(mod); out.append(mod)

    for rm in ARCANA_RIG_ACT_MODIFIERS.get(eff_rig, ()):
        _add(rm)
    if mg == "1":
        if eff_rig == "models/items/pudge/arcana/pudge_arcana_base.vmdl":
            _add("green")
        elif eff_rig in (
            "models/items/drow/drow_arcana/drow_arcana.vmdl",
            "models/items/spectre/spectre_arcana/spectre_arcana_base.vmdl",
            "models/heroes/juggernaut/juggernaut_arcana.vmdl",
        ):
            _add("red")
        elif eff_rig == "models/items/razor/razor_arcana/razor_arcana.vmdl":
            _add("teal")
    elif mg == "2" and eff_rig == "models/items/razor/razor_arcana/razor_arcana.vmdl":
        _add("teal")

    if (hero_npc == "npc_dota_hero_monkey_king" or eff_rig == "models/heroes/monkey_king/monkey_king.vmdl") and mg in ("1", "2", "3", "4"):
        _add("arcana")
    if (hero_npc == "npc_dota_hero_lina" or eff_rig == "models/heroes/lina/lina.vmdl") and mg in ("1", "2"):
        _add("fiery_soul")
    if (hero_npc == "npc_dota_hero_troll_warlord" or eff_rig == "models/heroes/troll_warlord/troll_warlord.vmdl") and is_melee:
        _add("melee")

    for wm in wearables_list:
        wl = (wm or "").strip().lower()
        if not wl:
            continue
        if any(sub in wl for sub in _LC_DUALWIELD_WEAPON_SUBSTRS):
            _add("dualwield"); _add("arcana")
        if "monkey_king_arcana" in wl or ("monkey_king/" in wl and "_arcana" in wl): _add("arcana")
        if "origins_flamehair" in wl: _add("fiery_soul")
        if "ogre_cosmic_head_arcana_refit" in wl: _add("cosmic")
        if "arms_deso" in wl: _add("desolation")
        if "fireborn_odachi" in wl or "/odachi/" in wl: _add("odachi")
        if "jugg_ti8_sword" in wl: _add("ti8")
        if "arms_of_the_rogue" in wl: _add("sven_shield")
        if "sven_ti7_immortal_sword" in wl: _add("ti7")
        if "techies/bigshot/bigshot" in wl: _add("techies_arcana")
        if "mh_antimage_kirin_weapon" in wl: _add("monster_weapon")
        if "mh_antimage_kirin_offhand" in wl: _add("monster_offhand")
        if "jakiro_ti7_immortal_head" in wl: _add("ti7")
        for am_auto in wearable_act_mods_all.get(wl, ()):
            _add(am_auto)
    return out


def _split_s2_meshgroup(full_name: str) -> tuple[str, int | None, str]:
    body, cname = full_name, ""
    mk = full_name.find("#&")
    if mk >= 0:
        cname = full_name[mk + 2 :]; body = full_name[:mk].rstrip("_")
    sep = body.rfind("_@")
    if sep > 0 and body[sep + 2 :].isdigit():
        return body[:sep], int(body[sep + 2 :]), cname
    return body, None, cname


def resolve_wearable_bodygroups(
    mdl_data_kv: dict[str, Any],
    parent_rig: str = "",
    explicit_bgs: dict[str, int] | None = None,
    is_wearable: bool = True,
) -> dict[str, int]:
    mgs = [str(x) for x in (mdl_data_kv.get("m_meshGroups") or [])]
    rmasks = [int(x) for x in (mdl_data_kv.get("m_refMeshGroupMasks") or [])]
    lmasks = [int(x) for x in (mdl_data_kv.get("m_refLODGroupMasks") or [])]
    raw_def = mdl_data_kv.get("m_nDefaultMeshGroupMask", 0xFFFFFFFFFFFFFFFF)
    active_mask = int(raw_def) & 0xFFFFFFFFFFFFFFFF if raw_def is not None else 0xFFFFFFFFFFFFFFFF

    calls: dict[str, int] = {}
    if not is_wearable and parent_rig in DEFAULT_RIG_BODYGROUPS:
        for k, v in DEFAULT_RIG_BODYGROUPS[parent_rig].items():
            calls[k] = int(v)
    if len(mgs) <= 1 or not rmasks:
        if explicit_bgs:
            for k, v in explicit_bgs.items():
                calls[str(k)] = int(v)
        return calls

    groups: dict[str, dict[int, tuple[int, str]]] = {}
    for bit_i, full in enumerate(mgs[:64]):
        bg, cidx, cname = _split_s2_meshgroup(full)
        if cidx is not None:
            groups.setdefault(bg, {})[cidx] = (bit_i, cname)

    arc_lvl = ARCANA_RIG_LEVEL.get(parent_rig, 0)
    if "arcana" in groups:
        ag = groups["arcana"]
        c0_name = ag.get(0, (-1, ""))[1].lower()
        if arc_lvl > 0 and arc_lvl in ag:
            calls["arcana"] = arc_lvl
        elif is_wearable and "_dummy" in c0_name and 1 in ag:
            calls["arcana"] = 1

    def count_active_lod0(mask: int) -> int:
        combined_lod = 0
        for lm in lmasks:
            combined_lod |= lm
        lowest_lod_bit = (combined_lod & -combined_lod) if combined_lod else 1
        return sum(
            1 for m_i, rm in enumerate(rmasks)
            if (m_i >= len(lmasks) or lmasks[m_i] == 0 or (lmasks[m_i] & lowest_lod_bit) != 0) and (rm & mask) != 0
        )

    def apply_choice(mask: int, bg: str, cidx: int) -> int:
        for _ci, (b_i, _cn) in groups.get(bg, {}).items():
            mask &= ~(1 << b_i)
        if cidx in groups.get(bg, {}):
            mask |= 1 << groups[bg][cidx][0]
        return mask

    for bg, cidx in calls.items():
        active_mask = apply_choice(active_mask, bg, cidx)
    if count_active_lod0(active_mask) == 0:
        for bg, chs in groups.items():
            if bg not in calls and 0 in chs and 1 in chs and ("empty" in chs[0][1].lower() or "_dummy" in chs[0][1].lower()):
                calls[bg] = 1
                active_mask = apply_choice(active_mask, bg, 1)
                if count_active_lod0(active_mask) > 0:
                    break
    if explicit_bgs:
        for bg, cidx in explicit_bgs.items():
            calls[str(bg)] = int(cidx)
            active_mask = apply_choice(active_mask, str(bg), int(cidx))
    return calls


def resolve_parent_rig_bodygroups(
    rig_mdl: str,
    hero_npc: str,
    wearables: list[str],
    econ_tables: dict[str, Any],
    explicit_rig_bgs: dict[str, int] | None = None,
) -> dict[str, int]:
    out = {k: int(v) for k, v in DEFAULT_RIG_BODYGROUPS.get(rig_mdl, {}).items()}
    bg_vis_map: dict[str, list[dict[str, Any]]] = econ_tables.get("wearable_bg_vis", {})
    for w in wearables:
        for rule in bg_vis_map.get(w, []):
            asset = rule["asset"]
            if (
                asset in (rig_mdl, hero_npc)
                or (rig_mdl in _TIDE_ARCANA_RIG_EQUIV and asset in _TIDE_ARCANA_RIG_EQUIV)
                or (rig_mdl in _WR_ARCANA_RIG_EQUIV and asset in _WR_ARCANA_RIG_EQUIV)
            ):
                out[rule["bg"]] = int(rule["val"])
    if explicit_rig_bgs:
        for k, v in explicit_rig_bgs.items():
            out[str(k)] = int(v)
    return out


def normalize_material_group_name(raw_mg: str, vmdl_mat_groups: list[str] | None) -> str:
    mg = str(raw_mg or "").strip()
    if not mg or mg == "default" or not vmdl_mat_groups or len(vmdl_mat_groups) <= 1:
        return mg
    if mg not in vmdl_mat_groups and mg.isdigit():
        idx = int(mg)
        if 0 <= idx < len(vmdl_mat_groups):
            return str(vmdl_mat_groups[idx])
    return mg


def resolve_itemdef_for_wearable(
    mdl: str,
    hero_npc: str,
    w_bgs: dict[str, int],
    explicit_econ_skin: int | None,
    econ_tables: dict[str, Any],
    sp_itemdef_skins: dict[int, int] | None = None,
    explicit_defs: set[int] | None = None,
) -> tuple[int | None, int]:
    cands = econ_tables.get("mp_to_items", {}).get(mdl, [])
    if not cands:
        return None, 0
    best = sorted(
        cands,
        key=lambda c: (
            1 if (sp_itemdef_skins and int(c["def_id"]) in sp_itemdef_skins) else 0,
            1 if (explicit_defs and int(c["def_id"]) in explicit_defs) else 0,
            1 if (hero_npc and hero_npc in c.get("heroes", [])) else 0,
            2 if c.get("prefab") == "default_item" else (1 if c.get("prefab") == "wearable" else 0),
            -int(c["def_id"]),
        ),
        reverse=True,
    )[0]
    def_id_i = int(best["def_id"])
    skin_idx = 0
    if explicit_econ_skin is not None:
        skin_idx = int(explicit_econ_skin)
    elif sp_itemdef_skins and sp_itemdef_skins.get(def_id_i, 0) > 0:
        skin_idx = int(sp_itemdef_skins[def_id_i])
    elif best.get("skin") is not None and int(best["skin"]) > 0:
        skin_idx = int(best["skin"])
    elif "arcana" in w_bgs:
        arc_lv = str(w_bgs["arcana"])
        arc_map = best.get("arc_to_style", {})
        if arc_lv in arc_map:
            skin_idx = int(arc_map[arc_lv])
        elif w_bgs["arcana"] >= 2:
            skin_idx = int(w_bgs["arcana"]) - 1
    return def_id_i, skin_idx


def sanitize_short_cjk(
    skin_name_zh: str,
    hero_zh: str,
    existing_zh: str = "",
    *,
    same_hero: bool = True,
    prefer_captain_suffix: bool = False,
) -> str:
    """Produce a `1..6` pure CJK string (`^[\\u4e00-\\u9fff]{1,6}$`), preserving `existing_zh` if no CJK."""
    existing_cjk = "".join(_CJK_ONLY_RE.findall(existing_zh or ""))[:6]
    hero_cjk = "".join(_CJK_ONLY_RE.findall(hero_zh or ""))[:6]
    raw = (skin_name_zh or "").strip()
    if raw in ("", "默认外观"):
        return existing_cjk if (same_hero and existing_cjk) else (hero_cjk[:6] or existing_cjk or "无名英雄")

    cleaned = re.sub(r"[（(][^）)]*[）)]", "", raw)
    for pfx in (f"{hero_zh}·", f"{hero_zh} · ", f"{hero_zh}-", f"{hero_zh}—"):
        if hero_zh and cleaned.startswith(pfx):
            cleaned = cleaned[len(pfx) :].strip()
    primary_seg = re.split(r"[+＋/／|｜]", cleaned)[0].strip()
    sub_segs = [s.strip() for s in re.split(r"[-—·:：]", primary_seg) if s.strip()]
    cjk = "".join(_CJK_ONLY_RE.findall(sub_segs[0] if sub_segs else primary_seg))
    for suf in _SLOT_SUFFIX_STRIPS:
        if cjk.endswith(suf) and len(cjk) - len(suf) >= 2:
            cjk = cjk[: -len(suf)]
            break
    if not cjk:
        cjk = "".join(_CJK_ONLY_RE.findall(cleaned))
    if not cjk:
        return existing_cjk if (existing_cjk and same_hero) else (hero_cjk[:6] or existing_cjk or "秘境精锐")
    if prefer_captain_suffix and hero_cjk and len(cjk) <= 4 and not cjk.endswith(hero_cjk[-2:]):
        merged = (cjk[:4] + hero_cjk[-2:])[:6]
        if _VALID_SHORT_CJK_RE.fullmatch(merged):
            return merged
    out = cjk[:6]
    assert _VALID_SHORT_CJK_RE.fullmatch(out), f"Invalid CJK short name {out!r}"
    return out


def clean_commander_skinset_zh(skin_name_zh: str) -> str:
    parts = [p.strip() for p in (skin_name_zh or "").split("+") if p.strip()]
    return " · ".join(parts[:2])[:42] if parts else "传世统帅战甲"


# ---------------------------------------------------------------------------
# JSONL I/O & `data/units/_vpk_cache/*.jsonl` Path Resolution
# ---------------------------------------------------------------------------
def load_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        raise FileNotFoundError(f"Required JSONL file not found: {path}")
    rows: list[dict[str, Any]] = []
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        s = raw.strip()
        if not s or s.startswith("#") or s.startswith("//"):
            continue
        try:
            obj = json.loads(s)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Malformed JSONL at {path}:{lineno}: {exc}") from exc
        if not isinstance(obj, dict):
            raise ValueError(f"Expected JSON object at {path}:{lineno}")
        rows.append(obj)
    return rows


def serialize_jsonl(rows: list[dict[str, Any]]) -> str:
    return "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)


def resolve_vpk_cache_path(units_dir: Path, filename: str, *, for_write: bool = False) -> Path:
    """Resolve `data/units/_vpk_cache/<filename>` first, falling back to `data/units/<filename>`."""
    fname = filename if filename.endswith((".jsonl", ".json")) else f"{filename}.jsonl"
    cache_dir = units_dir / VPK_CACHE_SUBDIR
    cache_path = cache_dir / fname
    legacy_path = units_dir / fname
    if cache_path.is_file() or (for_write and (cache_dir.is_dir() or not legacy_path.is_file())):
        return cache_path
    return legacy_path if legacy_path.is_file() else cache_path


def load_vpk_cache_jsonl(units_dir: Path, filename: str, *, required: bool = True) -> list[dict[str, Any]]:
    path = resolve_vpk_cache_path(units_dir, filename)
    if not path.is_file():
        if required:
            raise FileNotFoundError(f"Required VPK cache JSONL not found: {path}")
        return []
    return load_jsonl(path)


def load_wearable_act_mods(units_dir: Path) -> tuple[dict[str, list[str]], dict[str, list[tuple[int, int]]]]:
    """Load `(wearable_act_mods_by_model_lower, special_attach_by_uid)` from `_vpk_cache/wearable_act_mods.jsonl` or fallback JSON."""
    act_mods: dict[str, list[str]] = {}
    special_attach: dict[str, list[tuple[int, int]]] = {}
    jsonl_path = resolve_vpk_cache_path(units_dir, "wearable_act_mods.jsonl")
    if jsonl_path.is_file():
        for row in load_jsonl(jsonl_path):
            if row.get("record_type") == "special_attach" or ("uid" in row and ("items" in row or "item_styles" in row or "pairs" in row)):
                uid = str(row.get("uid") or row.get("unit_uid") or "")
                raw_pairs = row.get("item_styles") or row.get("pairs") or row.get("items") or []
                parsed: list[tuple[int, int]] = []
                for it in raw_pairs:
                    if isinstance(it, (list, tuple)) and len(it) >= 2:
                        parsed.append((int(it[0]), int(it[1])))
                    elif isinstance(it, dict) and "def" in it:
                        parsed.append((int(it["def"]), int(it.get("style", 0))))
                if uid:
                    special_attach[uid] = parsed
                continue
            mdl = str(row.get("model") or row.get("wearable") or "").strip().lower()
            mods = row.get("act_mods") or row.get("modifiers") or row.get("mods") or []
            if mdl and isinstance(mods, list):
                act_mods[mdl] = [str(x) for x in mods if str(x)]
        return act_mods, special_attach

    legacy_json = units_dir / "wearable_activity_modifiers.json"
    if legacy_json.is_file():
        doc = json.loads(legacy_json.read_text(encoding="utf-8"))
        act_mods = {str(m).lower(): [str(x) for x in mods] for m, mods in (doc.get("wearable_act_mods") or {}).items()}
        special_attach = {str(u): [(int(it[0]), int(it[1])) for it in pairs] for u, pairs in (doc.get("special_attach_itemdefs") or {}).items()}
    return act_mods, special_attach


def load_vmdl_bboxes(units_dir: Path) -> dict[str, dict[str, float]]:
    """Load cached `.vmdl` bbox & idle FK wargame metrics from `_vpk_cache/vmdl_bboxes.jsonl`."""
    out: dict[str, dict[str, float]] = {}
    bbox_path = resolve_vpk_cache_path(units_dir, "vmdl_bboxes.jsonl")
    if bbox_path.is_file():
        for r in load_jsonl(bbox_path):
            mdl = str(r.get("model") or "").strip()
            if mdl:
                z_min = float(r.get("vmdl_z_min", 0.0))
                z_max = float(r.get("vmdl_z_max", 165.0))
                crown_z = float(r.get("unscaled_crown_z", z_max))
                uxy = float(r.get("unscaled_xy", 140.0))
                core_r = float(r.get("unscaled_core_torso_r", round(max(16.0, 0.35 * uxy), 2)))
                out[mdl] = {
                    "vmdl_z_min": z_min,
                    "vmdl_z_max": z_max,
                    "unscaled_crown_z": crown_z,
                    "unscaled_xy": uxy,
                    "idle_root_dz": float(r.get("idle_root_dz", 0.0)),
                    "unscaled_core_torso_r": core_r,
                    "unscaled_wingspan_xy": float(r.get("unscaled_wingspan_xy", uxy)),
                    "unscaled_front_snout_x": float(r.get("unscaled_front_snout_x", core_r)),
                }
        return out
    legacy_ws = units_dir / "wargame_unit_specs.jsonl"
    if legacy_ws.is_file():
        for r in load_jsonl(legacy_ws):
            mdl = str(r.get("model") or "").strip()
            if mdl and mdl not in out and "vmdl_z_max" in r:
                sc = float(r.get("new_scale") or 1.0) or 1.0
                z_max = float(r.get("vmdl_z_max", 165.0))
                uxy = round(float(r.get("world_xy") or 140.0) / sc, 2) if sc > 0 else 140.0
                core_r = round(max(16.0, 0.35 * uxy), 2)
                out[mdl] = {
                    "vmdl_z_min": float(r.get("vmdl_z_min", 0.0)),
                    "vmdl_z_max": z_max,
                    "unscaled_crown_z": float(r.get("unscaled_crown_z", z_max)),
                    "unscaled_xy": uxy,
                    "idle_root_dz": 0.0,
                    "unscaled_core_torso_r": core_r,
                    "unscaled_wingspan_xy": uxy,
                    "unscaled_front_snout_x": core_r,
                }
    return out


def load_econ_item_slots(units_dir: Path) -> dict[str, str]:
    """Load `{wearable_model: primary_econ_slot}` from `_vpk_cache/econ_itemdefs.jsonl`."""
    slots: dict[str, str] = {}
    for row in load_vpk_cache_jsonl(units_dir, "econ_itemdefs.jsonl", required=False):
        if row.get("record_type") != "mp_to_items":
            continue
        mdl = str(row.get("model") or "").strip()
        if not mdl:
            continue
        picked = ""
        for item in row.get("items") or []:
            if isinstance(item, dict):
                sl = str(item.get("slot") or "").strip().lower()
                if sl:
                    picked = sl
                    break
        slots[mdl] = picked
    return slots


def is_crown_contributing_wearable(wearable_model: str, raw_slot: str = "") -> bool:
    """Return True iff wearable `wearable_model` (in econ `raw_slot`) contributes to dressed crown height."""
    sl = (raw_slot or "").strip().lower()
    sl_norm = _PERSONA_SLOT_SUFFIX_RE.sub("", sl.removeprefix("persona_"))
    if sl not in _WEARABLE_CROWN_ALLOWED_SLOTS and sl_norm not in _WEARABLE_CROWN_ALLOWED_SLOTS:
        return False
    return _WEARABLE_CROWN_EXCL_PATH_RE.search(wearable_model) is None


def load_unit_scale_refs(units_dir: Path) -> dict[str, float]:
    """Load baseline `unit_scale_ref` records (`uid -> ref_scale`) from `_vpk_cache/vmdl_bboxes.jsonl`."""
    refs: dict[str, float] = {}
    bbox_path = resolve_vpk_cache_path(units_dir, "vmdl_bboxes.jsonl")
    if bbox_path.is_file():
        for r in load_jsonl(bbox_path):
            if r.get("record_type") == "unit_scale_ref" and r.get("uid"):
                sc = float(r.get("ref_scale") or 0.0)
                if sc > 0.0:
                    refs[str(r["uid"]).strip()] = sc
    return refs


def sync_unit_row_scale_bounds(
    row: dict[str, Any],
    bboxes: dict[str, dict[str, float]],
    scale_refs: dict[str, float],
    econ_item_slots: dict[str, str] | None = None,
) -> None:
    """Derive closed-form wargame bounds (`loco`, `set_hull`, `body_vis_r`, `attack_range`, `sep_radius`,
    `proj_collision_size`, `ring_radius`, `health_bar_offset`) from intrinsic frame-0 `ACT_DOTA_IDLE` FK
    metrics in `_vpk_cache/vmdl_bboxes.jsonl` whenever `combat.new_scale` (or construct `scale`) differs
    from its `unit_scale_ref` baseline (`0` drift when untouched).
    """
    uid = str(row.get("uid") or "").strip()
    if not uid or row.get("role") == "UTILITY_ANCHOR":
        return
    cb = row.get("combat") if isinstance(row.get("combat"), dict) else None
    ref_sc = scale_refs.get(uid)

    if cb is not None and "new_scale" in cb:
        cb_sc = float(cb["new_scale"])
        if "scale" in row:
            top_sc = float(row["scale"])
            cur_sc = top_sc if (ref_sc is not None and abs(top_sc - ref_sc) > 1e-5 and abs(cb_sc - ref_sc) <= 1e-5) else cb_sc
            row["scale"] = cur_sc
        else:
            cur_sc = cb_sc
        cb["new_scale"] = cur_sc
    elif "scale" in row:
        cur_sc = float(row["scale"])
    else:
        return

    assert cur_sc > 0.0, f"Unit {uid} scale must be > 0, got {cur_sc}"

    if ref_sc is not None and ref_sc > 0.0 and abs(cur_sc - ref_sc) <= 1e-5:
        return

    loadout = row.get("loadout") if isinstance(row.get("loadout"), dict) else {}
    base_npc = str(loadout.get("base_npc") or row.get("hero_npc") or row.get("source_hero_npc") or "").strip()
    raw_cb_mdl = str((cb or {}).get("model") or "").strip()
    raw_rig_mdl = str(loadout.get("rig_model") or row.get("model") or "").strip()
    rig_mdl = render_model(raw_cb_mdl or raw_rig_mdl)
    rig_bb = bboxes.get(rig_mdl)
    if rig_bb is None and raw_cb_mdl:
        rig_bb = bboxes.get(raw_cb_mdl)
    if rig_bb is None and raw_rig_mdl:
        rig_bb = bboxes.get(render_model(raw_rig_mdl)) or bboxes.get(raw_rig_mdl)
    if rig_bb is None:
        return

    lo_items = loadout.get("items") if isinstance(loadout.get("items"), list) else []
    wearables: list[str] = []
    seen_w: set[str] = set()
    for it in lo_items:
        if not isinstance(it, dict):
            continue
        raw_wm = str(it.get("model") or "").strip()
        if not raw_wm:
            continue
        rm_wm = render_model(raw_wm)
        if rm_wm == rig_mdl or rm_wm in seen_w or is_non_wearable_model(raw_wm, base_npc):
            continue
        seen_w.add(rm_wm)
        wearables.append(raw_wm)

    has_wearables = len(wearables) > 0
    rig_crown_z = float(rig_bb["unscaled_crown_z"])
    rig_idle_dz = float(rig_bb.get("idle_root_dz", 0.0))
    eff_crown_z = rig_crown_z
    for raw_wm in wearables:
        rm_wm = render_model(raw_wm)
        w_bb = bboxes.get(rm_wm) or bboxes.get(raw_wm)
        if w_bb is None:
            continue
        raw_slot = (econ_item_slots or {}).get(raw_wm) or (econ_item_slots or {}).get(rm_wm) or ""
        if is_crown_contributing_wearable(raw_wm, raw_slot):
            w_idle_z = float(w_bb["vmdl_z_max"]) + rig_idle_dz
            if w_idle_z <= rig_crown_z + 72.0:
                eff_crown_z = max(eff_crown_z, w_idle_z)

    world_z = round(max(32.0, cur_sc * eff_crown_z), 1)
    world_xy = round(max(44.0, cur_sc * float(rig_bb.get("unscaled_wingspan_xy", rig_bb["unscaled_xy"]))), 1)
    core_torso_r = round(max(16.0, cur_sc * float(rig_bb["unscaled_core_torso_r"])), 1)
    front_snout_x = cur_sc * float(rig_bb.get("unscaled_front_snout_x", rig_bb["unscaled_core_torso_r"]))

    orig_loco = str((cb or {}).get("loco") or "")
    fly_z = int((cb or {}).get("fly_z") or 0)
    role = str(row.get("role") or "")
    atk_cap = str((cb or {}).get("attack_cap") or row.get("attack_cap") or "")
    is_air = (orig_loco == "AIR") or (fly_z > 0)
    is_ranged = "RANGED" in atk_cap
    is_melee = "MELEE" in atk_cap
    is_boss = (
        row.get("enemy_rank") == "BOSS"
        or uid.startswith("EB")
        or role in ("SOVEREIGN_CRYSTAL", "TRAINING_DUMMY", "WARGAME_RULER")
    )
    is_cmd = uid.startswith("CM")
    is_hero_leader = (
        uid.startswith(("EH", "AH", "TW", "NG"))
        or role in ("TIMEWARPED_CONSTRUCT", "NEUTRAL_GUARDIAN", "BENCH_CAPTAIN")
    )

    # 1. `loco` & `set_hull` (`== effective_padded_hull_radius`)
    if is_air:
        loco = "AIR"
        set_hull = 0.0
    elif is_boss:
        loco = "COLOSSAL"
        set_hull = float(max(46, min(58, int(round(28.0 + 0.22 * core_torso_r)))))
    elif is_cmd:
        loco = "COLOSSAL" if orig_loco == "COLOSSAL" else "BASTION"
        set_hull = float(max(24, min(36, int(round(19.0 + 0.17 * core_torso_r)))))
    elif is_hero_leader:
        loco = "BASTION"
        raw_h = 18.5 + 0.18 * core_torso_r - (1.0 if is_ranged else 0.0)
        set_hull = float(max(24, min(36, 2 * int(round(raw_h / 2.0)))))
    else:
        raw_h = 10.5 + 0.20 * core_torso_r - (1.0 if is_ranged else 0.0)
        max_c_hull = 28 if is_ranged else 32
        set_hull = float(max(16, min(max_c_hull, 2 * int(round(raw_h / 2.0)))))
        if is_ranged:
            loco = "COMPACT"
        elif core_torso_r >= 78.0 or (orig_loco == "BASTION" and core_torso_r >= 58.0):
            loco = "BASTION"
        else:
            loco = "COMPACT"

    # 2. `body_vis_r`
    body_vis_r = round(core_torso_r + (5.0 if has_wearables else (2.0 if core_torso_r < 95.0 else 0.0)), 1)

    # 3. Melee `attack_range` floor
    base_atk = int((cb or {}).get("attack_range") or row.get("attack_range") or 100)
    eff_atk = base_atk
    if is_melee and not is_ranged:
        need = max(front_snout_x, 0.95 * core_torso_r) - set_hull + (18.0 if is_air else 16.0)
        if need > base_atk + 3.0:
            eff_atk = min(280, int(5 * round(need / 5.0)))

    # 4. `sep_radius`
    if is_air:
        raw_sep = int(round(52.0 + 0.128 * world_xy))
        if is_ranged:
            sep_radius = max(76, min(116, raw_sep))
        else:
            sep_radius = max(76, min(min(112, max(96, eff_atk - 4)), raw_sep))
    else:
        sep_radius = 0

    # 5. `proj_collision_size`
    if is_air:
        proj_col = max(22, min(38, int(round(17.0 + 0.29 * core_torso_r))))
    else:
        proj_col = max(20, min(68, int(round(0.75 * set_hull + 0.165 * core_torso_r + 4.0))))

    # 6. `ring_radius`
    if is_air:
        ring_radius = max(46, min(78, int(round(35.0 + 0.068 * world_xy))))
    elif is_boss:
        ring_radius = max(110, min(150, int(round(68.0 + 0.55 * core_torso_r))))
    elif is_hero_leader or is_cmd:
        ring_radius = max(64, min(116, int(round(49.0 + 0.55 * core_torso_r))))
    else:
        ring_radius = max(44, min(110, int(round(23.0 + 0.72 * core_torso_r))))

    # 7. `health_bar_offset` (raw world Z; never add `fly_z` because VisualZDelta already lifts m_vecAbsOrigin.z)
    hbo = max(130, min(900, int(round(world_z + 37.0))))

    if cb is not None:
        cb["unscaled_crown_z"] = round(eff_crown_z, 2)
        cb["world_z"] = world_z
        cb["world_xy"] = world_xy
        cb["body_vis_r"] = body_vis_r
        cb["loco"] = loco
        cb["set_hull_radius_arg"] = set_hull
        cb["effective_padded_hull_radius"] = set_hull
        cb["sep_radius"] = sep_radius
        cb["proj_collision_size"] = proj_col
        cb["ring_radius"] = ring_radius
        cb["health_bar_offset"] = hbo
        if is_melee and "attack_range" in cb:
            cb["attack_range"] = eff_atk

    if "body_vis_r" in row:
        row["body_vis_r"] = body_vis_r
    if "hull_radius" in row and float(row["hull_radius"]) > 0.0:
        row["hull_radius"] = set_hull if set_hull > 0.0 else float(row["hull_radius"])
    if "soldier_hull_radius" in row and float(row["soldier_hull_radius"]) > 0.0 and ref_sc and ref_sc > 0.0:
        row["soldier_hull_radius"] = round(max(8.0, min(32.0, float(row["soldier_hull_radius"]) * (cur_sc / ref_sc))), 1)
    if "ring_radius" in row:
        row["ring_radius"] = ring_radius
    if "hb_offset" in row:
        row["hb_offset"] = hbo
    if "proj_collision_size" in row and row["proj_collision_size"] is not None:
        row["proj_collision_size"] = proj_col


# ---------------------------------------------------------------------------
# Unified Unit `loadout` Validator & Legacy Extractor
# ---------------------------------------------------------------------------
def validate_unit_loadout(
    loadout: dict[str, Any],
    *,
    require_hero_npc: bool = False,
    inspector: Source2ModelInspector | None = None,
) -> dict[str, Any]:
    """Validate and normalize a unit `loadout` dict into canonical schema."""
    if not isinstance(loadout, dict):
        raise ValueError(f"Expected unit loadout dict, got {type(loadout).__name__}")
    base_npc = str(loadout.get("base_npc") or "").strip()
    if require_hero_npc and not base_npc.startswith("npc_dota_hero_"):
        raise ValueError(f"Unit loadout requires valid hero base_npc ('npc_dota_hero_*'), got {base_npc!r}")
    rig_model = str(loadout.get("rig_model") or "").strip()
    if not rig_model or not rig_model.endswith(".vmdl"):
        raise ValueError(f"Unit loadout requires non-empty '.vmdl' rig_model, got {rig_model!r}")

    skinset_zh = str(loadout.get("skinset_zh") or "").strip()
    mat_group = str(loadout.get("material_group") or "").strip()
    if mat_group == "default":
        mat_group = ""

    raw_bgs = loadout.get("bodygroups") or {}
    if not isinstance(raw_bgs, dict):
        raise ValueError(f"Unit loadout bodygroups must be a dict, got {type(raw_bgs).__name__}")
    bodygroups: dict[str, int] = {}
    for bk, bv in raw_bgs.items():
        if isinstance(bv, bool) or not str(bv).lstrip("-").isdigit():
            raise ValueError(f"Invalid bodygroup value for {bk!r}: {bv!r}")
        bodygroups[str(bk)] = int(bv)

    raw_items = loadout.get("items") if loadout.get("items") is not None else []
    if not isinstance(raw_items, list):
        raise ValueError(f"Unit loadout items must be a list, got {type(raw_items).__name__}")

    norm_items: list[dict[str, Any]] = []
    for idx, it in enumerate(raw_items):
        if not isinstance(it, dict):
            raise ValueError(f"loadout.items[{idx}] must be a dict, got {type(it).__name__}")
        raw_def, raw_style = it.get("def", 0), it.get("style", 0)
        if isinstance(raw_def, bool) or isinstance(raw_style, bool):
            raise ValueError(f"loadout.items[{idx}] def/style cannot be boolean")
        try:
            def_i, style_i = int(raw_def), int(raw_style)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"loadout.items[{idx}] invalid def/style: {it!r}") from exc
        if def_i < 0 or style_i < 0:
            raise ValueError(f"loadout.items[{idx}] negative def/style: def={def_i}, style={style_i}")
        mdl_s = str(it.get("model") or "").strip()
        if mdl_s and not mdl_s.endswith(".vmdl"):
            raise ValueError(f"loadout.items[{idx}] model must end with '.vmdl' when non-empty, got {mdl_s!r}")

        item_out: dict[str, Any] = {"def": def_i, "style": style_i, "model": mdl_s}
        if it.get("attach"):
            item_out["attach"] = str(it["attach"]).strip()
        if it.get("material_group") and str(it["material_group"]).strip() not in ("", "default"):
            item_out["material_group"] = str(it["material_group"]).strip()
        if isinstance(it.get("bodygroups"), dict) and it["bodygroups"]:
            item_out["bodygroups"] = {str(k): int(v) for k, v in it["bodygroups"].items()}
        norm_items.append(item_out)

    raw_vfx = loadout.get("ambient_vfx") if loadout.get("ambient_vfx") is not None else []
    if not isinstance(raw_vfx, list) or not all(isinstance(v, (str, dict)) for v in raw_vfx):
        raise ValueError("Unit loadout ambient_vfx must be a list of strings or dicts")

    if inspector is not None:
        wearables_chk = [it["model"] for it in norm_items if it["model"]]
        eff_rig, eff_w, _ = (
            split_tiny_body_and_weapon(rig_model, wearables_chk, ensure_default_tree=True)
            if is_tiny_rig(base_npc, rig_model)
            else (rig_model, wearables_chk, [])
        )
        for m_chk in [eff_rig, *eff_w]:
            if not inspector.model_exists(m_chk):
                raise inspector.error_cls(f"Missing VPK model in unit loadout: {m_chk!r}")

    return {
        "base_npc": base_npc,
        "skinset_zh": skinset_zh,
        "rig_model": rig_model,
        "material_group": mat_group,
        "bodygroups": bodygroups,
        "items": norm_items,
        "ambient_vfx": copy.deepcopy(raw_vfx),
    }


def extract_unit_loadout(rec: dict[str, Any]) -> dict[str, Any]:
    """Return validated `loadout` from `rec['loadout']` if present, or synthesize it from legacy unit fields."""
    if isinstance(rec.get("loadout"), dict):
        return validate_unit_loadout(rec["loadout"])
    if isinstance(rec.get("hero_captains"), list) and rec["hero_captains"] and isinstance(rec["hero_captains"][0], dict):
        return extract_unit_loadout(rec["hero_captains"][0])

    base_npc = str(rec.get("hero_npc") or rec.get("source_hero_npc") or "").strip()
    rig_model = str(rec.get("rig_model") or rec.get("base_model") or rec.get("model") or "").strip()
    skinset_zh = str(
        rec.get("commander_skinset_zh") or rec.get("skin_name_zh") or rec.get("unit_title_zh") or rec.get("name_zh") or ""
    ).strip()
    mat_group = str(rec.get("rig_material_group") or rec.get("material_group") or "").strip()
    if mat_group == "default":
        mat_group = ""
    raw_bgs = rec.get("rig_bodygroups") or {}
    bodygroups = {str(k): int(v) for k, v in raw_bgs.items()} if isinstance(raw_bgs, dict) else {}

    raw_models = rec.get("commander_models") or rec.get("wearable_models") or rec.get("models") or rec.get("bonemerge_models") or []
    raw_defs = [int(d) for d in (rec.get("commander_item_defs") or rec.get("item_defs") or []) if str(d).isdigit()]
    mstyles = rec.get("model_styles") if isinstance(rec.get("model_styles"), dict) else {}

    items: list[dict[str, Any]] = []
    for idx, wm in enumerate(raw_models):
        wms = str(wm or "").strip()
        if not wms:
            continue
        st_d = mstyles.get(wms, {}) if isinstance(mstyles, dict) else {}
        style_i = int(st_d.get("econ_skin", 0) or 0) if isinstance(st_d, dict) else 0
        entry: dict[str, Any] = {"def": raw_defs[idx] if idx < len(raw_defs) else 0, "style": style_i, "model": wms}
        if isinstance(st_d, dict):
            if st_d.get("material_group") and str(st_d["material_group"]) not in ("", "default"):
                entry["material_group"] = str(st_d["material_group"])
            if isinstance(st_d.get("bodygroups"), dict) and st_d["bodygroups"]:
                entry["bodygroups"] = {str(k): int(v) for k, v in st_d["bodygroups"].items()}
        items.append(entry)

    raw_vfx: list[Any] = list(rec.get("ambient_vfx") or [])
    if rec.get("ambient_fx") and rec["ambient_fx"] not in raw_vfx:
        raw_vfx.append(str(rec["ambient_fx"]))

    return validate_unit_loadout({
        "base_npc": base_npc, "skinset_zh": skinset_zh, "rig_model": rig_model,
        "material_group": mat_group, "bodygroups": bodygroups, "items": items, "ambient_vfx": raw_vfx,
    })


ZERO_VPK_COSMETIC_HEROES: frozenset[str] = frozenset({
    "npc_dota_hero_kez",
    "npc_dota_hero_largo",
})


def _is_default_hero_wearable(
    raw_mdl: str,
    def_i: int,
    base_npc: str,
    style_i: int,
    mg_s: str,
    mp_to_items: dict[str, list[dict[str, Any]]] | None,
    default_models_by_hero: dict[str, set[str]] | None,
) -> bool:
    mdl_lc = raw_mdl.strip().lower()
    if mdl_lc.startswith("models/items/"):
        return False
    if default_models_by_hero is not None and mdl_lc in default_models_by_hero.get(base_npc, ()):
        if def_i <= 0 or mp_to_items is None:
            return True
    if mp_to_items is not None:
        cands = mp_to_items.get(raw_mdl) or mp_to_items.get(mdl_lc) or []
        if def_i > 0:
            for c in cands:
                if int(c.get("def_id", -1)) == def_i:
                    if "persona" in str(c.get("slot") or "").lower():
                        return False
                    return str(c.get("prefab") or "") == "default_item"
        if cands:
            hero_cands = [c for c in cands if base_npc in (c.get("heroes") or [])] or cands
            if any("persona" in str(c.get("slot") or "").lower() for c in hero_cands):
                return False
            return all(str(c.get("prefab") or "") == "default_item" for c in hero_cands)
        if default_models_by_hero is not None and mdl_lc in default_models_by_hero.get(base_npc, ()):
            return True
        return False
    return (
        mdl_lc.startswith("models/heroes/")
        and not any(tok in mdl_lc for tok in ("arcana", "persona", "_alt."))
        and style_i == 0
        and mg_s in ("", "default", "0")
    )


def compute_canonical_skinset_signature(
    rec_or_loadout: dict[str, Any],
    *,
    mp_to_items: dict[str, list[dict[str, Any]]] | None = None,
    default_models_by_hero: dict[str, set[str]] | None = None,
) -> tuple[str, str, str, frozenset[tuple[str, int | str]]]:
    """Compute canonical hero-rig skinset signature `(base_npc, rig_model, material_group, frozenset((mdl, style)))`."""
    if (
        isinstance(rec_or_loadout, dict)
        and "loadout" not in rec_or_loadout
        and "rig_model" in rec_or_loadout
        and "items" in rec_or_loadout
    ):
        lo = validate_unit_loadout(rec_or_loadout)
    else:
        lo = extract_unit_loadout(rec_or_loadout)

    base_npc = str(lo["base_npc"] or "").strip()
    rig_model = str(lo["rig_model"] or "").strip().lower()
    mat_group = str(lo["material_group"] or "").strip()
    if mat_group == "default":
        mat_group = ""

    non_default: set[tuple[str, int | str]] = set()
    for it in lo["items"]:
        raw_mdl = str(it.get("model") or "").strip()
        if not raw_mdl:
            continue
        mdl_lc = raw_mdl.lower()
        if mdl_lc == rig_model or is_non_wearable_model(raw_mdl, base_npc):
            continue
        def_i = int(it.get("def", 0) or 0)
        style_i = int(it.get("style", 0) or 0)
        mg_s = str(it.get("material_group") or "").strip()
        if _is_default_hero_wearable(raw_mdl, def_i, base_npc, style_i, mg_s, mp_to_items, default_models_by_hero):
            continue
        if mg_s and mg_s not in ("default", "0") and style_i == 0:
            eff_style: int | str = int(mg_s) if mg_s.isdigit() else mg_s
        else:
            eff_style = style_i
        non_default.add((mdl_lc, eff_style))

    return (base_npc, rig_model, mat_group, frozenset(non_default))


def extract_non_default_wearable_models(
    rec_or_loadout: dict[str, Any],
    *,
    mp_to_items: dict[str, list[dict[str, Any]]] | None = None,
    default_models_by_hero: dict[str, set[str]] | None = None,
) -> frozenset[str]:
    """Return lowercase `.vmdl` paths of all non-default wearables (plus custom item / Tiny Grow-4 body rig if applicable)."""
    base_npc, rig_model, _mg, pairs = compute_canonical_skinset_signature(
        rec_or_loadout, mp_to_items=mp_to_items, default_models_by_hero=default_models_by_hero
    )
    mdls = {m for m, _st in pairs}
    if rig_model and (
        rig_model.startswith("models/items/")
        or (base_npc == "npc_dota_hero_tiny" and rig_model != TINY_BASE_ANIM_MODEL.lower())
    ):
        mdls.add(rig_model)
    return frozenset(mdls)


__all__ = [
    "ARCANA_RIG_ACT_MODIFIERS", "ARCANA_RIG_LEVEL", "DEFAULT_RIG_BODYGROUPS", "DEFAULT_RIG_MATERIAL_GROUPS",
    "DEFAULT_TINY_TREE_MODEL", "FLAG_IO_TI7_IDLE_SEQ", "FLAG_NS_NIGHT_SWAP", "FLAG_TA_PSI_BLADES",
    "FLAG_TINY_DEFAULT_TREE", "FLAG_TINY_PALM", "FLAG_TINY_PRESTIGE", "FLAG_TINY_RIG", "FLAG_TROLL_MELEE",
    "FLAG_WISP_ZERO_MESH", "KV3_FORMAT_GENERIC", "KV3_MAGIC4", "KVNode", "ModelIdleWargameMetrics", "ModelVpkMeta",
    "NON_WEARABLE_PATH_SUBSTRINGS", "NS_DAY_MODEL", "NS_DEFAULT_DAY_WEARABLES", "NS_DEFAULT_NIGHT_WEARABLES",
    "NS_EXTRA_PRECACHE_PARTICLES", "NS_NIGHT_MODEL", "NT_ARRAY", "NT_ARRAY_AUX", "NT_ARRAY_BYTE_LEN",
    "NT_ARRAY_TYPED", "NT_BLOB", "NT_BOOL", "NT_BOOL_FALSE", "NT_BOOL_TRUE", "NT_DOUBLE", "NT_DOUBLE_ONE",
    "NT_DOUBLE_ZERO", "NT_FLOAT", "NT_INT16", "NT_INT32", "NT_INT64", "NT_INT64_ONE", "NT_INT64_ZERO",
    "NT_INT8", "NT_NULL", "NT_OBJECT", "NT_STRING", "NT_UINT16", "NT_UINT32", "NT_UINT32_ONE",
    "NT_UINT32_ZERO", "NT_UINT64", "NT_UINT8", "NativeCompression", "PATCHED_MODEL_REMAP",
    "SUMMON_KIND_SUBSTRINGS", "Source2ModelInspector", "TINY_BASE_ANIM_MODEL", "VPK_CACHE_SUBDIR",
    "ZERO_HITBOX_UNIT_MODELS", "ZERO_VPK_COSMETIC_HEROES", "align_offset", "clean_commander_skinset_zh",
    "compute_canonical_skinset_signature", "compute_prebaked_activity_modifiers", "compute_unit_flags",
    "decode_kv3_plain", "decode_quat48", "decode_typed_kv3", "extract_non_default_wearable_models",
    "extract_unit_loadout", "filter_hero_wearables", "filter_unit_wearables", "get_native_codec",
    "is_crown_contributing_wearable", "is_non_wearable_model", "is_non_wearable_unit_model", "is_tiny_rig", "kvnode_to_plain",
    "load_econ_item_slots", "load_jsonl", "load_unit_scale_refs", "load_vmdl_bboxes", "load_vpk_cache_jsonl", "load_wearable_act_mods", "murmur2",
    "normalize_material_group_name", "parse_rerl_binary", "parse_resource_container", "read_cstr",
    "render_model", "render_models", "resolve_io_ti7_extra_assets", "resolve_itemdef_for_wearable",
    "resolve_ns_night_wearables", "resolve_parent_rig_bodygroups", "resolve_ta_or_io_projectile",
    "resolve_vpk_cache_path", "resolve_wearable_bodygroups", "sanitize_short_cjk", "serialize_jsonl",
    "serialize_resource_container", "split_tiny_body_and_weapon", "sync_unit_row_scale_bounds", "validate_unit_loadout",
]
