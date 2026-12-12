# Every panel kind's page, and its width handle, come from the shell (r113)

The width handle landed (r87) on the pages the shell draws itself. A plugin's panel never reached that code: its kind
carries a `body` (`packages/docklayout/src/ui/sources.ts`), which the layout draws in a hosted body, so
`shell-view.panelView` — where r87's `DocumentColumn` lived — is never called for it. The Work panel, and every other
plugin page, drew no hairline.

Two pieces fix it, both data:

1. `PanelKind.pageColumn` (`packages/runtime-contracts/src/ui.ts`): `page` (the default), `lane`, or `false` for a view
   that fills its pane. Terminal, Preview, Annotations, Files, Threads, Side chat and Board declare `false` next to
   their operations.
2. `LayoutViewInputs.panelFrame` (`packages/docklayout/src/ui/view.ts`): the layout hands every kind's hosted body to the
   host, and `apps/web/src/web/shell/panel-page.ts` draws the shell's page column and the one width handle around it
   (golden rule 16: the kind declares the page, the shell draws the generic case). A view that still brings its own page
   class keeps it — the handle paints that column, and the shell's column stops constraining it.

## Captures

One scratch instance (`node verification/src/scratch/main.ts up`, scripted model, no tokens), one thread, the
`workstream` builtin enabled; every panel opened from the command palette's own row (no URL), pictures at 1280×800 and
390×844.

| File                       | Viewport | Fixture / action list                                              | Measured                                                       |
| -------------------------- | -------- | ------------------------------------------------------------------ | -------------------------------------------------------------- |
| `work-page-desktop.png`    | 1280×800 | Command palette → `Open Work`; pointer on the page's left edge     | page column 880, handle `role="separator"` `aria-valuenow=880` |
| `work-page-phone.png`      | 390×844  | the same, Mod+K opening the palette                                | page column fills 390; the handle is hidden on a phone (r87)   |
| `agents-page-desktop.png`  | 1280×800 | Command palette → `Open Agents` (a view that brings no page class) | the shell's column 1200, handle `aria-valuenow=1200`           |
| `threads-page-desktop.png` | 1280×800 | Command palette → `Open Threads` (declares `pageColumn: false`)    | its body: 0 handles, 0 page columns                            |

The palette side of this batch (query `work`, `Open Work` first at both widths) is `README-palette.md` and its two
pictures on the palette line.

## Checks

1. `CI_HOST=cachyos … remote-test.sh <ws> ./node_modules/.bin/vitest run apps/web/test/panel-page.effect.test.ts
   apps/web/test/document-column.effect.test.ts apps/web/test/palette.test.ts apps/web/test/url-state-surfaces.test.ts`
   → green (see the batch report).
2. `CI_HOST=cachyos … remote-test.sh <ws> bash -c 'NOTRECODE_TYPECHECK_LOCK=off node --run typecheck'` → clean.

## Capture freshness

The `pageColumn` declarations live in eight plugins' UI metadata, which the capture-freshness check fingerprints: their
panel groups were retaken (`NOTRECODE_SCREENSHOTS=1 node verification/src/proofs/main.ts generate --group panel:annotations`
and the same for `processes`, `side-chat`, `terminal`, `threads`) and the scene captures re-stamped
(`NOTRECODE_SCREENSHOTS=1 vitest run apps/web/test/scene-captures.system.test.ts`). The rewritten pictures differ only in
the pixels the harness always re-renders (0.0–0.7 ratio); no page column moved.

## Limits

- Terminal is a hot plugin, not a builtin this scratch home can enable, so the pane-filling capture is the Threads panel
  (also `pageColumn: false`).
- The `panelFrame` seam has live proof (a plugin panel's page and handle above) but no layout unit test yet: a first
  attempt mounted the layout harness and timed out, so it was dropped rather than left flaky. That test is owed in
  `plans/17-verification-debt.md`.
