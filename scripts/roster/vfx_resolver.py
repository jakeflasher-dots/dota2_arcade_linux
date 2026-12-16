"""Cosmetic `.vpcf` ambient VFX & econ style resolver for `RosterBuilder`."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from arcade_linux.vpk_loadout_lib import render_model

from .ambient_particles import model_ambients

if TYPE_CHECKING:
    from .builder import RosterBuilder


def infer_econ_rig_style(rig_mdl_s: str, rig_mg_s: str) -> str:
    rl = rig_mdl_s.lower()
    mg_s = str(rig_mg_s or "").strip()
    if "imperia.vmdl" in rl:
        return "2"
    if "monkey_king.vmdl" in rl and mg_s in ("1", "2", "3", "4"):
        return str(int(mg_s) - 1)
    if "earthshaker_arcana.vmdl" in rl:
        return "1" if mg_s in ("02", "1", "2") else "0"
    return "1" if mg_s in ("1", "2") else "0"


def _rig_item_style(b: RosterBuilder, lo: dict[str, Any], ds: str, rig_mg: str, fallback: str) -> str:
    # A captured model-less base may carry a zero placeholder alongside a selected hero skin.
    explicit = lo["item_styles"].get(ds, "0")
    return explicit if explicit != "0" else b.econ_visuals.rig_style(ds, rig_mg, fallback)


def resolve_worn_activities(
    b: RosterBuilder, lo: dict[str, Any], rig: str, mg: str, worn: list[str], baked: list[str],
) -> list[str]:
    """Keep authored rig stances and select only the equipped styles' whole-body activities."""
    worn_defs = {lo["model_defs"][m] for m in worn if m in lo["model_defs"]}
    fallback = infer_econ_rig_style(rig, mg)
    declared: set[str] = set()
    chosen: list[str] = []
    for ds, style in lo["item_styles"].items():
        if ds not in worn_defs:
            item = b.items_vfx_map.get(ds, {})
            if item.get("mp") or (rig not in item.get("entity_models", ()) and item.get("slot") != "hero_base"):
                continue
            if item.get("entity_models") and rig not in item["entity_models"]:
                continue
            style = _rig_item_style(b, lo, ds, mg, fallback)
        declared.update(
            m["modifier"] for m in b.econ_visuals.modifiers.get(ds, ())
            if m["type"] == "activity" and "modifier" in m
        )
        for m in b.econ_visuals.active(ds, "activity", style, 0):
            if m.get("asset", "ALL") == "ALL" and m.get("gesture") != "1" and "modifier" in m:
                chosen.append(m["modifier"])
    return list(dict.fromkeys([am for am in baked if am not in declared or am in chosen] + chosen))


def _collect_active_econ_items(
    b: RosterBuilder,
    h_npc_s: str,
    eff_rig_s: str,
    rig_mg_s: str,
    wearables_s: list[str],
    lo: dict[str, Any],
) -> tuple[list[tuple[str, str, str, bool]], str]:
    rl = eff_rig_s.lower()
    is_persona_rig = any(sub in rl for sub in b.persona_rig_substrs)
    rig_st = infer_econ_rig_style(eff_rig_s, rig_mg_s)
    w_set = set(wearables_s)
    explicit_defs = set(lo["item_defs"])
    model_defs = lo["model_defs"]
    styles = lo["item_styles"]
    did_to_worn_mdl = {model_defs[wm]: wm for wm in wearables_s if wm in model_defs}
    active_items: list[tuple[str, str, str, bool]] = []
    seen_dids_v: set[str] = set()

    for d_def in b.hero_zero_mp_defaults.get(h_npc_s, []):
        iv = b.items_vfx_map.get(d_def)
        if not iv or (("persona" in iv["slot"].lower()) != is_persona_rig):
            continue
        if h_npc_s == "npc_dota_hero_wisp" and (
            "heroes/wisp/wisp.vmdl" not in rl
            or any(tok in w.lower() for w in wearables_s for tok in ("io_ti7", "dark_carnival_io", "io_calavera"))
        ):
            continue
        if d_def not in seen_dids_v:
            seen_dids_v.add(d_def)
            active_items.append((d_def, rig_st, "", False))

    rig_dids = list(b.rig_ap_items_map.get(eff_rig_s, []))
    if eff_rig_s == "models/items/windrunner/windrunner_arcana/wr_arcana_zinogre_mail.vmdl":
        for wr_did in b.rig_ap_items_map.get("models/items/windrunner/windrunner_arcana/wr_arcana_base.vmdl", []):
            if wr_did not in rig_dids:
                rig_dids.append(wr_did)
    if "monkey_king.vmdl" in rl and str(rig_mg_s) in ("1", "2", "3", "4") and "9050" in b.items_vfx_map:
        rig_dids.append("9050")
    has_lc_dual = h_npc_s == "npc_dota_hero_legion_commander" and any(
        sub in w.lower() for w in wearables_s for sub in b.lc_dualwield_substrs
    )
    if has_lc_dual and "5810" in b.items_vfx_map:
        rig_dids.append("5810")
    for d_rig in rig_dids:
        iv = b.items_vfx_map.get(d_rig)
        if not iv or d_rig in seen_dids_v:
            continue
        mp_r = did_to_worn_mdl.get(d_rig, iv["mp"])
        only_body = bool(mp_r and mp_r not in w_set)
        eff_rig_item_st = (
            styles.get(d_rig, rig_st) if mp_r in w_set
            else _rig_item_style(b, lo, d_rig, rig_mg_s, rig_st)
        )
        seen_dids_v.add(d_rig)
        active_items.append((d_rig, eff_rig_item_st, mp_r if not only_body else "", only_body))

    for wm_chk in wearables_s:
        if wm_chk in model_defs:
            continue
        for c_it in b.mp_to_items.get(wm_chk, []):
            did_to_worn_mdl.setdefault(str(c_it["def_id"]), wm_chk)

    for sp_did, sp_sk in lo["sp_attach"]:
        ds = str(sp_did)
        if ds in b.items_vfx_map and ds not in seen_dids_v:
            mp_sp = did_to_worn_mdl.get(ds) or (b.items_vfx_map[ds]["mp"] if b.items_vfx_map[ds]["mp"] in w_set else "")
            seen_dids_v.add(ds)
            active_items.append((ds, str(sp_sk), mp_sp, False))

    for wm in wearables_s:
        # Refits and alternate-style meshes can differ from the definition's model_player.
        if wm in model_defs:
            ds_w = model_defs[wm]
            if ds_w in b.items_vfx_map and ds_w not in seen_dids_v:
                seen_dids_v.add(ds_w)
                active_items.append((ds_w, styles[ds_w], wm, False))
            continue
        cands_i = b.mp_to_items.get(wm, [])
        if not cands_i:
            continue
        best_c = sorted(
            cands_i,
            key=lambda c: (
                1 if str(c["def_id"]) in explicit_defs else 0,
                1 if h_npc_s in c.get("heroes", []) else 0,
                2 if c.get("prefab") == "default_item" else 1,
                -int(c["def_id"]),
            ),
            reverse=True,
        )[0]
        ds_w = str(best_c["def_id"])
        if ds_w not in b.items_vfx_map or ds_w in seen_dids_v:
            continue
        st_info = lo["model_styles"].get(wm, {})
        w_st = str(st_info["econ_skin"]) if st_info.get("econ_skin") is not None else rig_st
        seen_dids_v.add(ds_w)
        active_items.append((ds_w, w_st, wm, False))

    for exp_ds in sorted(explicit_defs, key=lambda x: int(x)):
        if exp_ds in b.items_vfx_map and exp_ds not in seen_dids_v:
            iv_e = b.items_vfx_map[exp_ds]
            ent_mdls_e = [str(x).lower() for x in (iv_e.get("entity_models") or []) if x]
            if ent_mdls_e and rl not in ent_mdls_e:
                continue
            mp_e = str(iv_e.get("mp") or "")
            worn_m = did_to_worn_mdl.get(exp_ds) or (mp_e if mp_e in w_set else "")
            if not mp_e or worn_m or mp_e.lower() == rl:
                seen_dids_v.add(exp_ds)
                item_st = (
                    _rig_item_style(b, lo, exp_ds, rig_mg_s, rig_st)
                    if ent_mdls_e or iv_e["slot"] == "hero_base" else styles[exp_ds]
                )
                active_items.append((exp_ds, item_st, worn_m, False))

    return active_items, rig_st


def _build_repl_and_cp_maps(
    b: RosterBuilder,
    active_items: list[tuple[str, str, str, bool]],
) -> tuple[dict[str, str], dict[str, dict[int, list[float]]]]:
    repl_map: dict[str, str] = {}
    for ds_a, st_act, _src_m, _ob in active_items:
        iv = b.items_vfx_map[ds_a]
        by_asset: dict[str, set[str]] = {}
        for a_vp, _m_vp, st_f in iv["p_repl"]:
            by_asset.setdefault(a_vp, set()).add(st_f)
        for a_vp, m_vp, st_f in iv["p_repl"]:
            defined_r_st = by_asset[a_vp]
            if st_f in ("*", st_act) or (st_act not in defined_r_st and "*" not in defined_r_st and st_f == "0"):
                repl_map[a_vp] = m_vp

    cp_overrides_map: dict[str, dict[int, list[float]]] = {}
    for ds_a, st_act, _src_m, _ob in active_items:
        iv = b.items_vfx_map[ds_a]
        p_cps_list = iv.get("p_cps") or []
        if not p_cps_list:
            continue
        defined_cp_st: dict[tuple[str, int], set[str]] = {}
        for cp_vp, cp_i, _cp_vec, st_f in p_cps_list:
            defined_cp_st.setdefault((str(cp_vp), int(cp_i)), set()).add(str(st_f))
        for cp_vp, cp_i, cp_vec, st_f in p_cps_list:
            vp_key, cp_num, st_s = str(cp_vp), int(cp_i), str(st_f)
            def_sts = defined_cp_st[(vp_key, cp_num)]
            if st_s in ("*", st_act) or (st_act not in def_sts and "*" not in def_sts and st_s == "0"):
                vec_vals = [float(cp_vec[0]), float(cp_vec[1]), float(cp_vec[2])]
                cp_overrides_map.setdefault(vp_key, {})[cp_num] = vec_vals
                mapped_vp = repl_map.get(vp_key)
                if mapped_vp:
                    cp_overrides_map.setdefault(mapped_vp, {})[cp_num] = vec_vals
    return repl_map, cp_overrides_map


def resolve_unit_cosmetic_vfx_specs(
    b: RosterBuilder,
    h_npc_s: str,
    eff_rig_s: str,
    rig_mg_s: str,
    wearables_s: list[str],
    lo: dict[str, Any],
) -> list[dict[str, Any]]:
    rl = eff_rig_s.lower()
    w_set = set(wearables_s)
    active_items, rig_st = _collect_active_econ_items(
        b, h_npc_s, eff_rig_s, rig_mg_s, wearables_s, lo
    )
    arcana_level = b.econ_visuals.arcana_level((ds, st) for ds, st, _, _ in active_items)
    repl_map, cp_overrides_map = _build_repl_and_cp_maps(b, active_items)

    out_specs: list[dict[str, Any]] = []
    seen_fx: set[str] = set()

    def push_fx(vp_s: str, src_m: str) -> None:
        if vp_s in seen_fx or "_loadout" in vp_s:
            return
        seen_fx.add(vp_s)
        b.used_vpcf_drivers.add(vp_s)
        rec_fx: dict[str, Any] = {"fx": vp_s, "mdl": render_model(src_m) if src_m else ""}
        if vp_s in cp_overrides_map:
            rec_fx["cps"] = [
                [cp_k, vec_v[0], vec_v[1], vec_v[2]] for cp_k, vec_v in sorted(cp_overrides_map[vp_s].items())
            ]
        out_specs.append(rec_fx)

    if "invoker_kid.vmdl" in rl:
        has_da_kid = any("dark_artistry" in w.lower() or "magus_apex_kid" in w.lower() for w in wearables_s)
        kid_orbs = (
            (
                "particles/econ/items/invoker_kid/invoker_dark_artistry/invoker_kid_dark_artistry_quas_orb.vpcf",
                "particles/econ/items/invoker_kid/invoker_dark_artistry/invoker_kid_dark_artistry_wex_orb.vpcf",
                "particles/econ/items/invoker_kid/invoker_dark_artistry/invoker_kid_dark_artistry_exort_orb.vpcf",
            )
            if has_da_kid
            else (
                "particles/units/heroes/hero_invoker_kid/invoker_kid_quas_orb.vpcf",
                "particles/units/heroes/hero_invoker_kid/invoker_kid_wex_orb.vpcf",
                "particles/units/heroes/hero_invoker_kid/invoker_kid_exort_orb.vpcf",
            )
        )
        for ko_vp in kid_orbs:
            push_fx(ko_vp, "")

    # Default persona pieces can own particles absent from the older dependency catalog.
    is_persona = any(part in rl for part in b.persona_rig_substrs)
    for mdl_chk in [eff_rig_s, *wearables_s]:
        if not is_persona and mdl_chk not in b.vmdl_embedded_vpcfs:
            continue
        for vp_e in model_ambients(b.pak, mdl_chk):
            fin_e = repl_map.get(vp_e, vp_e)
            if "null.vpcf" not in fin_e:
                push_fx(fin_e, mdl_chk if mdl_chk in w_set else "")

    if "earthshaker_arcana.vmdl" in rl:
        push_fx(
            "particles/econ/items/earthshaker/earthshaker_arcana/earthshaker_arcana_arm_ambient_v2.vpcf"
            if rig_st == "1"
            else "particles/econ/items/earthshaker/earthshaker_arcana/earthshaker_arcana_arm_ambient.vpcf",
            "",
        )
    for ds_a, st_act, src_m, only_body in active_items:
        iv = b.items_vfx_map[ds_a]
        # A treant, wolf or golem has its own rig. Its spell replacements still apply above.
        if not src_m and iv["slot"].startswith(("ability", "summon")):
            continue
        if any(m["type"] == "particle_create" for m in b.econ_visuals.modifiers.get(ds_a, ())):
            # Toy Butcher hook cosmetics specify the created system in "asset".
            creates = [
                m.get("modifier") or m["asset"]
                for m in b.econ_visuals.active(ds_a, "particle_create", st_act, arcana_level)
            ]
        else:
            creates = [vp for vp, st in iv["p_create"] if st in ("*", st_act)]
        for vp_r in [*creates, *iv["attached_ps"]]:
            fin_vp = repl_map.get(vp_r, vp_r)
            if "null.vpcf" in fin_vp or (only_body and not any(bs in fin_vp for bs in b.body_safe_rig_vpcf_substrs)):
                continue
            push_fx(fin_vp, src_m)

    return out_specs
