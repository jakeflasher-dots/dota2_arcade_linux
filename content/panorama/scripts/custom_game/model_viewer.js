// Model Viewer HUD (throwaway demo). Data comes from model_viewer_data.js:
//   MV_DATA = [{k, u, id, n, c, p, s}], MV_CATS = [category names]

var MV_PAGE_SIZE = 250;
var MV_TAG_HALF_W = 56;
var MV_TAG_Y_OFFSET = 34;
var mvFiltered = [];   // indices into MV_DATA
var mvPage = 0;
var mvCur = -1;        // position in mvFiltered of the current model
var mvCurUnit = "";    // unit name of the current model
var mvCat = "";        // "" = all
var mvSearchPending = false;
var mvRows = [];       // preallocated row pool
var mvTags = [];       // active world-space HP-bar UID tags: [{ent, uid, hb, panel}]
var mvTagTicking = false;

function MvEl(id) {
    return $("#" + id);
}

function MvBuildPool() {
    var list = MvEl("MvList");
    for (var i = 0; i < MV_PAGE_SIZE; i++) {
        var row = $.CreatePanel("Button", list, "");
        row.AddClass("MvItem");
        var name = $.CreatePanel("Label", row, "");
        name.AddClass("MvItemName");
        var sub = $.CreatePanel("Label", row, "");
        sub.AddClass("MvItemSub");
        row.SetPanelEvent("onactivate", MvRowHandler(i));
        mvRows.push({ panel: row, name: name, sub: sub });
    }
}

function MvRowHandler(slot) {
    return function () {
        var pos = mvPage * MV_PAGE_SIZE + slot;
        if (pos < mvFiltered.length) {
            MvSpawnAt(pos);
        }
    };
}

function MvBuildCats() {
    var dd = MvEl("MvCat");
    for (var i = 0; i < MV_CATS.length; i++) {
        var opt = $.CreatePanel("Label", dd, "mvcat_" + i);
        opt.text = MV_CATS[i];
        dd.AddOption(opt);
    }
    dd.SetSelected("mvcat_all");
}

function MvOnCat() {
    var sel = MvEl("MvCat").GetSelected();
    var id = sel ? sel.id : "mvcat_all";
    if (id === "mvcat_all") {
        mvCat = "";
    } else {
        var n = parseInt(id.substring(6), 10);
        mvCat = (n >= 0 && n < MV_CATS.length) ? MV_CATS[n] : "";
    }
    MvApplyFilter();
}

function MvOnSearch() {
    if (mvSearchPending) {
        return;
    }
    mvSearchPending = true;
    $.Schedule(0.25, function () {
        mvSearchPending = false;
        MvApplyFilter();
    });
}

function MvApplyFilter() {
    var term = (MvEl("MvSearch").text || "").trim().toLowerCase();
    mvFiltered = [];
    for (var i = 0; i < MV_DATA.length; i++) {
        var d = MV_DATA[i];
        if (mvCat !== "" && d.c !== mvCat) {
            continue;
        }
        if (term !== "" &&
            d.n.toLowerCase().indexOf(term) < 0 &&
            d.p.toLowerCase().indexOf(term) < 0 &&
            (d.id || "").toLowerCase().indexOf(term) < 0 &&
            d.u.toLowerCase().indexOf(term) < 0) {
            continue;
        }
        mvFiltered.push(i);
    }
    // Keep the current model selected if it is still in the filtered list.
    mvCur = -1;
    for (var j = 0; j < mvFiltered.length; j++) {
        if (MV_DATA[mvFiltered[j]].u === mvCurUnit) {
            mvCur = j;
            break;
        }
    }
    mvPage = mvCur >= 0 ? Math.floor(mvCur / MV_PAGE_SIZE) : 0;
    MvRender();
}

function MvPageCount() {
    return Math.max(1, Math.ceil(mvFiltered.length / MV_PAGE_SIZE));
}

function MvRender() {
    var start = mvPage * MV_PAGE_SIZE;
    for (var i = 0; i < MV_PAGE_SIZE; i++) {
        var r = mvRows[i];
        var pos = start + i;
        if (pos < mvFiltered.length) {
            var d = MV_DATA[mvFiltered[pos]];
            r.name.text = (pos + 1) + ". " + (d.id || d.k) + "  " + d.n;
            r.sub.text = d.c + "  |  " + d.p;
            r.panel.RemoveClass("Hidden");
            r.panel.SetHasClass("MvSelected", pos === mvCur);
        } else {
            r.panel.AddClass("Hidden");
            r.panel.RemoveClass("MvSelected");
        }
    }
    MvEl("MvPageLabel").text = "Page " + (mvPage + 1) + " / " + MvPageCount() + "  (" + mvFiltered.length + ")";
    MvEl("MvList").ScrollToTop();
}

function MvPage(delta) {
    var next = mvPage + delta;
    if (next < 0 || next >= MvPageCount()) {
        return;
    }
    mvPage = next;
    MvRender();
}

function MvSpawnAt(pos) {
    if (pos < 0 || pos >= mvFiltered.length) {
        return;
    }
    var d = MV_DATA[mvFiltered[pos]];
    mvCur = pos;
    mvCurUnit = d.u;
    var page = Math.floor(pos / MV_PAGE_SIZE);
    if (page !== mvPage) {
        mvPage = page;
        MvRender();
    } else {
        for (var i = 0; i < MV_PAGE_SIZE; i++) {
            mvRows[i].panel.SetHasClass("MvSelected", page * MV_PAGE_SIZE + i === pos);
        }
    }
    MvEl("MvCurName").text = (pos + 1) + " / " + mvFiltered.length + "  " + (d.id || d.k) + "  " + d.n;
    MvEl("MvCurPath").text = d.p + "  (" + d.s + " anims)";
    MvEl("MvStatus").text = "Spawning...";
    var keep = MvEl("MvKeep").checked ? 1 : 0;
    GameEvents.SendCustomGameEventToServer("mv_spawn", { u: d.u, keep: keep });
}

function MvStep(delta) {
    if (mvFiltered.length === 0) {
        return;
    }
    if (mvCur < 0) {
        MvSpawnAt(delta < 0 ? mvFiltered.length - 1 : 0);
        return;
    }
    var next = (mvCur + delta + mvFiltered.length) % mvFiltered.length;
    MvSpawnAt(next);
}

function MvClearTags() {
    for (var i = 0; i < mvTags.length; i++) {
        if (mvTags[i].panel && mvTags[i].panel.IsValid()) {
            mvTags[i].panel.DeleteAsync(0);
        }
    }
    mvTags = [];
}

function MvAddTag(ent, uid, hb) {
    var layer = MvEl("MvLabels");
    if (!layer) {
        return;
    }
    for (var i = 0; i < mvTags.length; i++) {
        if (mvTags[i].ent === ent) {
            return;
        }
    }
    var box = $.CreatePanel("Panel", layer, "");
    box.AddClass("MvOverhead");
    box.AddClass("Hidden");
    box.hittest = false;
    box.hittestchildren = false;
    var lbl = $.CreatePanel("Label", box, "");
    lbl.hittest = false;
    // html=true with a leading <span> prevents Panorama from interpreting leading '#' as a loc token.
    lbl.html = true;
    lbl.text = "<span>" + String(uid) + "</span>";
    mvTags.push({ ent: ent, uid: String(uid), hb: hb || 200, panel: box });
    if (!mvTagTicking) {
        mvTagTicking = true;
        MvTickLabels();
    }
}

function MvTickLabels() {
    if (mvTags.length === 0) {
        mvTagTicking = false;
        return;
    }
    var root = $.GetContextPanel();
    var sh = Game.GetScreenHeight();
    var sw = Game.GetScreenWidth();
    var scaleX = (root && root.actualuiscale_x > 0) ? root.actualuiscale_x : (sh / 1080);
    var scaleY = (root && root.actualuiscale_y > 0) ? root.actualuiscale_y : scaleX;
    var alive = [];
    for (var i = 0; i < mvTags.length; i++) {
        var t = mvTags[i];
        if (!t.panel || !t.panel.IsValid()) {
            continue;
        }
        if (t.ent <= 0 || !Entities.IsValidEntity(t.ent) || !Entities.IsAlive(t.ent)) {
            t.panel.DeleteAsync(0);
            continue;
        }
        var o = Entities.GetAbsOrigin(t.ent);
        if (!o) {
            t.panel.AddClass("Hidden");
            alive.push(t);
            continue;
        }
        var wx = Game.WorldToScreenX(o[0], o[1], o[2] + t.hb);
        var wy = Game.WorldToScreenY(o[0], o[1], o[2] + t.hb);
        if (wx < -60 || wy < -40 || wx > sw + 60 || wy > sh + 40) {
            t.panel.AddClass("Hidden");
        } else {
            var ux = Math.round(wx / scaleX) - MV_TAG_HALF_W;
            var uy = Math.round(wy / scaleY) - MV_TAG_Y_OFFSET;
            t.panel.style.position = ux + "px " + uy + "px 0px";
            t.panel.RemoveClass("Hidden");
        }
        alive.push(t);
    }
    mvTags = alive;
    if (mvTags.length > 0) {
        $.Schedule(0.033, MvTickLabels);
    } else {
        mvTagTicking = false;
    }
}

function MvClear() {
    MvClearTags();
    GameEvents.SendCustomGameEventToServer("mv_clear", {});
    MvEl("MvStatus").text = "Cleared";
}

function MvOnCleared() {
    MvClearTags();
}

function MvOnSpawned(data) {
    if (Number(data.keep) === 0) {
        MvClearTags();
    }
    var uid = data.uid || data.u;
    MvAddTag(data.ent, uid, Number(data.hb) || 200);
    MvEl("MvStatus").text = "Spawned " + uid + " (" + data.count + " on field) - selected, right-click to move/attack";
    GameUI.SetCameraTargetPosition([data.x, data.y, data.z], 0.3);
    GameUI.SelectUnit(data.ent, false);
}

function MvDummy() {
    GameEvents.SendCustomGameEventToServer("mv_dummy", {});
    MvEl("MvStatus").text = "Dummy moved in front of the last unit";
}

function MvAttack() {
    GameEvents.SendCustomGameEventToServer("mv_attack", {});
    MvEl("MvStatus").text = "All viewer units attacking the dummy";
}

function MvOnError(data) {
    MvEl("MvStatus").text = "Error: " + data.u + " - " + data.msg;
}

(function () {
    MvBuildPool();
    MvBuildCats();
    MvEl("MvKeep").checked = true;
    MvEl("MvSearch").SetPanelEvent("ontextentrychange", MvOnSearch);
    GameEvents.Subscribe("mv_spawned", MvOnSpawned);
    GameEvents.Subscribe("mv_cleared", MvOnCleared);
    GameEvents.Subscribe("mv_error", MvOnError);
    MvApplyFilter();
})();
