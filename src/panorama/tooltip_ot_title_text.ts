// Shared Custom Rich Title+Body Tooltip (`tooltip_ot_title_text.ts`) — ensures `ot_tokens.css` styles all inline `.OtInlineStat` icons uniformly.

interface OtTitleTipPayload {
    readonly t?: string;
    readonly b?: string;
}

const tipRoot = $.GetContextPanel();
const hdrLbl = $("#OtTitleTipHdr") as LabelPanel | null;
const bodyLbl = $("#OtTitleTipBody") as LabelPanel | null;

function syncOtTitleTip(): void {
    const cfg = GameUI.CustomUIConfig() as Record<string, unknown>;
    const payload = cfg.__otTitleTip as OtTitleTipPayload | undefined;
    const title = payload?.t || "";
    const body = (payload?.b || "").replace(/\r?\n/g, "<br>");
    if (hdrLbl) {
        if (hdrLbl.text !== title) hdrLbl.text = title;
        hdrLbl.SetHasClass("Hidden", title === "");
    }
    if (bodyLbl) {
        if (bodyLbl.text !== body) bodyLbl.text = body;
        bodyLbl.SetHasClass("Hidden", body === "");
    }
}

(GameUI.CustomUIConfig() as Record<string, unknown>).__otSyncRichTitleTooltip = syncOtTitleTip;
tipRoot.SetPanelEvent("ontooltiploaded", syncOtTitleTip);
syncOtTitleTip();
