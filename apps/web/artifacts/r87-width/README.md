# Panel page widths (r87)

The settings panel's one-off width splitter became the one width handle of every panel page: `panelClasses.page` /
`pageLane` (and the Settings section page) carry the shared `mao-document-column` marker, and the shell draws a
`DocumentColumn` handle beside every panel body. A page starts at `web.documentWidth` for its panel kind; dragging its
edge keeps that panel's own width in the address bar (`p.web.<panel>.width`), so two panels of one kind differ, and a
double-click (or Home) goes back to the setting.

## Captures

One scratch instance (`node verification/src/scratch/main.ts up`, scripted model, no tokens), one fixture: Settings
opened from the rail on `?panel=p7&view=settings&settings=general`, commit of this folder's change.

| File                         | Viewport | Pixels   | Scheme | Fixture / action list                                                            | `--expect` |
| ---------------------------- | -------- | -------- | ------ | -------------------------------------------------------------------------------- | ---------- |
| `settings-desktop-880.png`   | 1280×800 | 1280×800 | light  | fresh home; click `#open-settings`; Settings opens on General                    | `General`  |
| `settings-desktop-hover.png` | 1280×800 | 1280×800 | light  | same, pointer on the page's left edge (the hairline shows, `rgb(214, 212, 210)`) | `General`  |
| `settings-desktop-507.png`   | 1280×800 | 1280×800 | light  | same, drag the edge 130 px right; the page is 507 px and the list stays 260 px   | `General`  |
| `settings-hairline-clip.png` | 1280×800 | 160×220  | light  | same hover, cropped to the page's left edge                                      | —          |
| `settings-phone-390.png`     | 390×844  | 390×844  | light  | fresh home; `Menu` → `#open-settings` → first section; page fills 390, no handle | `General`  |

Measured on the live page at 1280: Settings' grid `260px 719px`, section page `max-width: 880px`, handle strip 24×714 at
the page's left edge, `role="separator"`, `aria-valuenow="880"`, `data-drag="ready"`, cursor `col-resize`. After the
drag: `max-width: 507px`, `aria-valuenow="507"`, `?…&p.web.p7.width=507`. After Home: `880px` and the parameter gone.
At 390: no handle (`[data-part="document-column-handle-host"]` is `display: none`) and the page is 390 wide.
`web.documentWidth = {"settings":760}` on the scratch home made a fresh Settings panel open at 760 px.

## Checks

1. `CI_HOST=cachyos … remote-test.sh <ws> bash -c 'NOTRECODE_TYPECHECK_LOCK=off node --run typecheck'` → clean.
2. `CI_HOST=cachyos … remote-test.sh <ws> ./node_modules/.bin/vitest run apps/web/test/document-column.effect.test.ts apps/web/test/url-state-surfaces.test.ts apps/web/test/settings-sections.effect.test.ts apps/web/test/settings-sections-registered.test.ts apps/web/test/shell-update.test.ts apps/web/test/url-state-views.test.ts apps/web/test/ui-copy-guard.test.ts packages/web-plugin/test/panel.effect.test.ts` → 8 files, 60 tests pass.
3. `node --run fmt`, `node tooling/lint-ratchet/main.ts`, `node --run lint:unused`, `node --run regen -- --check` → clean locally.
4. Entry/initial gzip (`node apps/web/src/bundle-size.ts` on cachyos): entry 74 732 B gz (budget 74 800), initial
   351 956 B gz (budget 352 300).

## Limits

- One plugin kind's page was driven in the browser (the Settings section page); the other plugin pages share the same
  `panelClasses.page` / `pageLane` strings, so they take the same marker, but their pages were not each captured.
- The touch drag on a phone is a capture gap: the handle is hidden there by design.
- `panelClasses.page` / `pageLane` were changed in `packages/web-plugin`; island chunks that inline their own class list
  rebuild from those strings, so no panel markup changed.
