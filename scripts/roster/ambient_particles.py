"""Read persistent VMDL particles and select gameplay bindings for dressed units."""

from __future__ import annotations

import re
from functools import cache
from typing import Any

from arcade_linux.vpk_loadout_lib import decode_kv3_plain, parse_resource_container
from arcade_linux.vpk_reader import VpkArchive


def _data(pak: VpkArchive, path: str) -> dict[str, Any]:
    resource = parse_resource_container(pak[path + "_c"].read())
    return decode_kv3_plain(resource["by_type"]["DATA"])


@cache
def model_ambients(pak: VpkArchive, model: str) -> tuple[str, ...]:
    # The model's general dependency list also includes every ANIM clip event.
    text = _data(pak, model)["m_modelInfo"].get("m_keyValueText", "")
    return tuple(
        path
        for block in re.findall(r"particle_cfg_list\s*=\s*\[([^\]]*)\]", text)
        for path in re.findall(r'name\s*=\s*resource:"([^"]+\.vpcf)"', block)
    )


_ATTACH = {
    "absorigin": 0, "absorigin_follow": 1, "customorigin": 2, "customorigin_follow": 3,
    "point": 4, "point_follow": 5, "eyes_follow": 6, "overhead_follow": 7,
    "worldorigin": 8, "rootbone_follow": 9, "renderorigin_follow": 10, "center_follow": 13,
}

# These preview sockets are absent on the equipped models and have no downstream
# consumers in the installed graphs. Keep each graph's named and snapshot inputs.
_PREVIEW_ONLY_POINTS = {
    "luna_burning_shadow_ambient.vpcf": (5,),
    "pangolier_immortal_musket_ambient.vpcf": (2, 3),
    "treant_ti7_crimson_immortal_ambient.vpcf": (10,),
    "batrider_ti8_immortal_ambient.vpcf": (7, 8),
    "necro_sullen_harvest_ambient.vpcf": (2,),
    "huskar_ti8_shoulder_ambient.vpcf": (7,),
}


def _point(driver: dict[str, Any]) -> dict[str, Any]:
    mode = driver.get("m_iAttachType", "PATTACH_ABSORIGIN_FOLLOW")
    point = {
        "cp": driver.get("m_iControlPoint", 0),
        "pa": _ATTACH[mode.removeprefix("PATTACH_").lower()],
        "att": driver.get("m_attachmentName", ""),
        "self": int(driver.get("m_entityName") != "parent"),
    }
    if "m_vecOffset" in driver:
        point["vec"] = driver["m_vecOffset"]
    return point


def ambient_driver(
    pak: VpkArchive, path: str, catalog: dict[str, Any] | None, attached: dict[str, Any],
) -> tuple[int, int, list[dict[str, Any]]]:
    configs = _data(pak, path).get("m_controlPointConfigurations", ())
    game = next((cfg for cfg in configs if cfg.get("m_name") == "game"), None)
    if game is not None or catalog is None:
        config = game or next((cfg for cfg in configs if cfg.get("m_name") == "preview"), {})
        points = [_point(driver) for driver in config.get("m_drivers", ())]
    else:
        points = catalog["cps"]

    cps = {c["cp"]: c for c in points}
    owner = attached.get("attach_entity")
    root_self = int(owner == "self") if owner else cps.get(0, {}).get("self", 1)
    if game is None:
        # The economy table supplies runtime bindings omitted or mirrored by the preview.
        for control in attached.get("control_points", {}).values():
            idx = int(control["control_point_index"])
            cps[idx] = {
                "cp": idx, "pa": _ATTACH[control["attach_type"]],
                "att": control.get("attachment", ""), "self": root_self,
            }

    name = path.rsplit("/", 1)[-1]
    for idx in _PREVIEW_ONLY_POINTS.get(name, ()):
        del cps[idx]
    if name in (
        "jugg_slayer_back_ambient.vpcf", "medusa_daughters_ambient.vpcf",
        "dazzle_death_venom_misc_ambient.vpcf",
    ):
        # The child systems skin snapshots to the fitted prop. These models expose no sockets.
        cps = {i: {"cp": i, "pa": 1, "att": "", "self": 1} for i in cps}
    elif name == "hero_spooky_ambient.vpcf":
        # Diretide's CreateOnModel and LockToBone operators need the hero body.
        cps[0] = {"cp": 0, "pa": 1, "att": "", "self": 0}
    elif name == "fv_bracers_of_aeons_ambient_refit_v3.vpcf":
        # The refit supplies wrist_R. The Arcana rig exposes wrist_L as attach_hand2.
        cps[1] = {"cp": 1, "pa": 5, "att": "attach_hand2", "self": 0}
    elif name == "nightstalker_black_nihility_ambient_wing.vpcf":
        # The six inner and outer wing points belong to the fitted Black Nihility back.
        for i in range(3, 9):
            cps[i] = {**cps[i], "self": 1}
    elif name == "greevil_golem_ambient_hands.vpcf":
        # Standalone Greevil sub-system (omits parent's missing attach_mane1..8/L/R sockets).
        root_self = 0
        cps = {
            10: {"cp": 10, "pa": 5, "att": "attach_hand_r", "self": 0},
            11: {"cp": 11, "pa": 5, "att": "attach_hand_l", "self": 0},
        }
    elif name == "greevil_golem_ambient_fire_mouth.vpcf":
        # Standalone Greevil fire-mouth sub-system (omits mouth_lava's unbound CP2/CP5; leaves CP62 HSV default).
        root_self = 0
        cps = {
            12: {"cp": 12, "pa": 5, "att": "attach_mouthFire", "self": 0},
        }
    elif name == "courier_babyrosh_alt_ti8.vpcf":
        # Child #5 (bloom) skins babyroshan_alt_body_fx.vsnap to child CP0 (= parent CP5 via SetParentControlPointsToChildCP).
        cps[5] = {"cp": 5, "pa": 1, "att": "", "self": 0}

    for i, cp in cps.items():
        if cp["pa"] in (4, 5) and not cp["att"]:
            cps[i] = {**cp, "pa": 1}
    root_pa = _ATTACH.get(attached.get("attach_type"), cps.get(0, {}).get("pa", 1))
    return root_pa, root_self, list(cps.values())
