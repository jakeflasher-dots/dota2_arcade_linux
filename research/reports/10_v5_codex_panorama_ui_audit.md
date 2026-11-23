# Outworld Tavern V5 — Codex Adversarial Audit: Panorama UI & Event Integration (`task-1852`)

- **Status**: `COMPLETED (exit 0)`
- **Completed At**: `2026-11-22T06:48:39-05:00`
- **Codex Session ID**: `01a20300-9ccf-7ae0-835c-e0b1af0a51da`
- **Model & Effort**: `gpt-6.2-astra` (`model_reasoning_effort="max"`, `sandbox: read-only`)
- **Tokens Used**: `423,479`
- **Rollout JSONL**: `/home/jakeshea/.codex/sessions/2026/11/22/rollout-2026-11-22T06-25-01-01a20300-9ccf-7ae0-835c-e0b1af0a51da.jsonl`
- **Full Step Output Log**: `/home/jakeshea/.gemini/antigravity-cli/brain/c5b64fca-6a76-4eba-8802-748a3f910a24/.system_generated/steps/1852/output.txt`

---

## Codex Final Findings

- **Forge C→S phase gate is too permissive.** UI only allows Forge edits in `PREP`/`MILESTONE_PREP` (`hud_omg_forge.ts:202-204,462,604-612`), but server handlers accept every non-combat phase (`GameMode.ts:1130-1155,1174-1201`). A forged/stale client event can swap, unlock, reroll, lock, or set signature during `DOORS`, `REWARD`, `MILESTONE_SHOP`, `VICTORY`, or `DEFEAT`.  
  **Fix:** gate client-originated Forge events to the same two phases; preserve console-test bypass separately.

- **Door-card text can intercept clicks.** The only chooser handlers are on the card root and environment badge (`hud_tavern.ts:2086-2088`), but door title/difficulty/wave/forecast/reward labels omit `hittest="false"` (`hud_tavern.xml:431,441,447,453,463,469,475,485,491`). Clicking text can fail to activate the card.  
  **Fix:** add `hittest="false"` to those labels.

- **Forge drawer shadow overlaps the innate strip.** The drawer ends at `y=706`, but its `10px` offset/`28px` blur shadow extends into the strip beginning at `y=712` (`hud_omg_forge.css:158-170,260-273`).  
  **Fix:** reduce/remove the drawer shadow or increase the inter-panel gap.

- **Innate-strip shadow violates the `<752` clearance.** The strip’s declared bottom is `748`, but its `4px` offset/`12px` blur paints below `y=752` (`hud_omg_forge.css:158-170`).  
  **Fix:** remove the shadow or reduce it to stay within the native-HUD clearance.

- **Modal layout budget is not disjoint from the always-visible strip.** `OtModal` may occupy `y=82..738`, while `OtCmdInnateStrip` occupies `y=712..748`; modal phases are explicitly enabled in `hud_tavern.ts:1004-1013,1016-1032`, and the strip is never hidden.  
  **Fix:** collapse the strip whenever `modalWanted()` is true, or cap modal height at `<=630px`.

- **Revision guards accept stale snapshots.** All guards reject only equal revisions, not older ones (`hud_tavern.ts:1053,1480,1495,1554,1679,1816`; `hud_omg_forge.ts:654,673,681`). A delayed lower revision can overwrite newer UI state.  
  **Fix:** reject `rev <= lastRev` while retaining the negative initial sentinels.

- **URI sanitizer still forwards weak refs.** `resolveImage` returns raw `file://...` values for unsupported schemes and malformed `{images}` paths (`hud_tavern.ts:296-305`), then `setImg` passes them to `SetImage` (`hud_tavern.ts:267-269`).  
  **Fix:** reject every non-`s2r://` result instead of returning raw `file://` paths.
