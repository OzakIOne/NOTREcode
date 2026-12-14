# Web UI quality: from "90 % Linear, 10 % homemade" to one kit held to DESIGN.md

Owner, 2026-12-06: compare the web UI's components, density, dialogs and popovers, typography and polish with Linear,
Raycast, VS Code, Zed and GitHub. Input: Q6 of the per-question blind council
(blind council 2026-12-06): Sol 6.5, Opus 6, Flash failed (empty). Both seats
read code only; nobody looked at the running app, so every visual claim is ⚠ until the visual council of
[replicate-best](../../.agents/skills/replicate-best/SKILL.md) judges screenshots. Status tags as in
[plans/README.md](../README.md). Siblings: [extensibility-gaps §5](extensibility-gaps.md#5-blind-council-2026-12-06-every-hard-wired-shell-piece--its-seam)
(the shell pieces these files hold), [themes-v2](themes-v2.md) T5 (kit variants a theme may pick).

## 1. What already holds (keep)

1. `apps/web/DESIGN.md` reads like Linear's or Vercel's internal guide (Opus): one neutral ramp, one accent, glyph plus
   word per state, 32/36/44 densities, nothing rounder than 8 px.
2. The rules are tested: `packages/design/test/preset.test.ts` (contrast per theme and scheme),
   `apps/web/test/theme-tokens.test.ts` (no raw colours), `apps/web/test/native-title-guard.test.ts`.
3. Pane-sized layout (`paneTight` / `paneNarrow` / `paneCompact`, `dock-fit.system.test.ts`) is Zed's docks: keep it.
4. The confirm dialog (`apps/web/src/web/shell/page-dialog-view.ts`) uses the kit's `Dialog`/`AlertDialog`, Cancel
   first, a bottom sheet on a phone, focus back to the opener.
5. The model picker's anchored popover on desktop and sheet on a phone (Sol).

## 2. Ranked issues (checked on main `wntxnksu`, 2026-12-06)

| Rank | Issue (seat) | ✓/⚠ | Evidence | Copy from |
| ---- | ------------ | --- | -------- | --------- |
| 1 | **No shared popover / menu / sheet surface.** 69 hand-written `boxShadow: 'popover' \| 'palette'` surfaces in 55 files each re-declare border, radius, background (Opus: 67/53) | ✓ | `rg "boxShadow: '(popover\|palette)'"`; e.g. `shell/tab-menu-view.ts`, `packages/web-plugin/src/anchored-panel.ts`, `views/setting-styles.ts` (a `<details>` styled as a sheet) | Radix / Linear: one Menu, Popover, Sheet with fixed anatomy |
| 2 | **Focus ring pasted by hand** 110 times in 67 files, offsets differ (Opus: 90/56) | ✓ | `rg "outlineWidth: '2px'"` | GitHub Primer's single focus utility, VS Code's `focusBorder` |
| 3 | **No layer scale.** `zIndex` takes 0, 1, 2, 3, 4, 5, 6, 10, 20, 25, 30, 40, 41, 45, 49, 50, 59, 60; `packages/design/src/tokens.ts` has no layer token (49 under 50 in `setting-styles.ts`) | ✓ | `rg "zIndex: [0-9]+"` | Radix / Primer: `base`, `sticky`, `popover`, `modal`, `toast` |
| 4 | **Size scale bypassed.** 788 raw `'Npx'`/`'Nrem'` literals in 64 files of `apps/web/src/web` (Opus: 657/63): icon boxes, control heights, lane widths | ✓ | e.g. `views/timeline-component.ts`, `views/setting-styles.ts`, `views/onboarding-component.ts` | VS Code / Primer size tokens (icon 14/16, control 24/28/32/36/44) |
| 5 | **Two list rows for one shape.** Palette row 36 px, model picker row 38 px, defined apart (Sol) | ✓ | `views/palette-component.ts:266`, `views/picker-component.ts:280` | Raycast list item: icon box, title, muted subtitle, accessory, Kbd right |
| 6 | **Review's split diff geometry.** The wide split row is a `1fr 1fr` grid; an added line renders one child, which auto-places in the old column; long lines scroll per cell; no syntax colour though `packages/web-plugin/src/highlight.ts` exists (Sol) | ✓ by reading, ⚠ not rendered | `plugins/reviews/src/ui/review.ts:478`, `:763-764`; no `highlight` import in the file | GitHub split diff: pinned old/new lanes, file-level scroll, gutter comment |
| 7 | **The palette is a styled `div` with `role=dialog`, not the kit's Dialog**; after archiving from it focus falls to the rail behind (Sol) | ✓ | `shell/palette-frame.ts:66`; the gap is written in `apps/web/test/row-actions.system.test.ts:110-111` | Raycast / Linear ⌘K: modal focus trap, action bar for the selected row (⌘K inside) |
| 8 | **Typography hierarchy.** `sm` and `md` are both 13 px; Geist named with no `@font-face` (falls back; fixed by `zzmwyluu`, `apps/web/src/web/base.css:8,18`); the assistant lane caps at `min(85%, 600px)` rather than the 65ch DESIGN.md target (Sol) | ✓ / ⚠ 65ch | `packages/design/src/preset.ts:23-24,30,32`; `views/timeline-component.ts:214`; `apps/web/DESIGN.md:85,212` | Zed: separate UI and reading scales; prose capped, code and tables wide |
| 9 | **The code breaks its own type rules.** Uppercase tracked labels in `login/login-page.ts:248`, `replay/replay-page.ts:115` (also weight 700), `views/discover-component.ts:611` and six plugins (triggers, team, host-monitor, backlog, sessions, self-improve); 111 semibold/bold/600/700 uses in 69 files (some are view titles, ⚠ which) (Opus) | ✓ | `rg "textTransform: 'uppercase'"`, `rg "fontWeight: '(semibold\|bold\|600\|700)'"` | DESIGN.md's own rule; Linear's sentence-case labels |
| 10 | **Thread column density.** 240 px column beside a 60 px rail; rows carry badges, age and two 28 px controls; the narrow composer row scrolls sideways with its scrollbar hidden (Sol) | ✓ sizes, ⚠ crowding | `shell/shell-layout.ts:117-118`; `shell/thread/thread-panel-part.ts:765` (`overflowX: 'auto'`, `scrollbarWidth: 'none'`) | Linear display options (title, state, age by default); a visible overflow menu |
| 11 | **Files too large to polish safely**: `packages/docklayout/src/ui/view.ts` 2 751 lines, `thread-view-part.ts` 2 343, `shell-actions.ts` 2 327 (Opus) | ✓ | `wc -l` | extensibility-gaps rows 2–6, 11 split them along seams |
| 12 | `DESIGN.md:218` still said "native `title` elsewhere for now" though a test bans native `title` (Opus) | fixed | U6, 2026-12-06 review; the row had also fallen out of its table behind a blank line | — |
| 13 | Palette Tab with typed text asks the agent (Sol: keep Tab for focus) | ✓ behaviour, kept | `views/palette-component.ts:1136` | Raycast's own Tab → "Ask AI": deliberate, not a defect |

## 3. The kit work this builds on (landed on main 2026-12-06, review checked the change ids)

1. Round 40 design, workspace `agent-web-ux-r40-design`: `tztytswyskrx` one kit for fields, checkbox, segmented,
   dialog, close and QR; `tyozoysxrzsw` dialogs and QR codes draw with the kit; `omwqlkxnxxsy` no pill radii on chips,
   rails and badges; `zzmwyluuknpp` self-hosted Geist pair, preloaded (closes rank 8's font half).
2. Round 41 kit viewer, workspace `agent-web-ux-r41-kit`: `qnoltkklpyqz` UI kit panel and `kit.catalog`;
   `nqnsxukzruto` each shared component declares its kit examples.

Ranks 1–5 extend that kit; nothing here defines components the kit already owns.

## 4. Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| Q1  | **One surface primitive** (popover, menu, sheet) in the kit, with the layer scale of Q3; every hand-written surface migrates, the palette and the model picker first. | `PREFERRED` |
| Q2  | **`focusRing` / `focusRingInset` utilities in the YumCSS preset**; inline copies are an error after migration. | `PREFERRED` |
| Q3  | **Layer tokens** `base`, `sticky`, `dock`, `popover`, `modal`, `toast` in `packages/design/src/tokens.ts`; a raw `zIndex` number is an error. | `PREFERRED` |
| Q4  | **Size tokens** (icon, dot, control heights, lane widths) and a ratchet on raw px literals in `apps/web/test/styles.test.ts`: the count only goes down, like the lint ratchet. | `PREFERRED` |
| Q5  | **One list row** in the kit (leading icon box, title, subtitle, accessory, Kbd, selected and focus states); palette and picker use it. | `PREFERRED` |
| Q6  | **Type rules as a test**: no `textTransform: 'uppercase'`, weight above 500 only through `viewTitle`. | `PREFERRED` |
| Q7  | **Review split diff** on two pinned lanes with file-level horizontal scroll and the shared highlighter. | `PREFERRED` |
| Q9  | **Press feedback is a fill or colour shift, never a scale.** `:active` darkens the fill one step; the `scale(0.98)` / `0.96` / `0.99` presses go. DESIGN.md "Motion" 2 says so. | `DECIDED` (lead for the owner, 2026-12-06) |
| Q10 | **Thread header on a phone**: the title stays readable; the diff (Review) action lives in the header's ⋯ with Replay. A per-row token cost is deferred ([31](../31-deferred.md)). | `DECIDED` (lead for the owner, 2026-12-06; plans/09) |
| Q8  | **Visual gate, for every UI line of every plan.** Three steps, in order: (1) the helper builds one contact sheet per surface (main, after, reference; 1280 and 390 px) under the feature's artifacts, like `apps/web/artifacts/r40-controls/sheet-1280.png`; (2) the visual council of replicate-best scores the sheets (median ≥ 8), as a pre-filter; (3) the lead opens every sheet before landing and shows them in the report to the owner, whose eye is the gate that counts. A council score never replaces (3): on 2026-12-06 the context column landed while the header, the column and the line under the composer all showed the same checkout and plan step, which one look at `apps/web/artifacts/context-column/desktop-01-column.png` shows. | `DECIDED` (owner and lead, 2026-12-06; widened by the lead's second pass) |

## 5. Slices (failing-first)

| Slice | What | Fails first | Depends | State |
| ----- | ---- | ----------- | ------- | ----- |
| U1 | Layer and size tokens, focus utilities (Q2–Q4) | `apps/web/test/styles.test.ts`: a raw `zIndex` number fails; the px-literal ratchet fails above 788 | — | open (new guard in existing test) |
| U2 | Surface primitive; palette and picker migrated (Q1, Q5, rank 7) | `apps/web/test/palette-focus.system.test.ts`: archiving from the palette keeps focus inside it (today: the rail) | r40 kit (landed), U1 | open |
| U3 | Review split lanes and highlight (Q7) | `plugins/reviews/test/review-split.test.ts`: an added line in split mode sits in the new column | — | open |
| U4 | Type rules test and fixes (Q6) | `apps/web/test/styles.test.ts`: the uppercase list above fails | — | open (new guard in existing test) |
| U5 | Thread column defaults and composer overflow menu (rank 10) | a web scene at 1280 and 390 px; the visual council median ≥ 8 | U2 | open |
| U7 | Press as a fill shift (Q9): `packages/design/src/preset.ts:339`, `packages/web-plugin/src/button-classes.ts:18`, `packages/web-plugin/src/panel.ts:450`, `apps/web/src/web/shell/thread/composer-bar.ts:34`, `apps/web/src/web/views/discover-component.ts:385` | `packages/design/test/preset.test.ts`: no `:active` rule sets `transform`; the active button's background differs from its hover | — | ◐ (`preset.ts` and `button-classes.ts` use fill shift; `preset.test.ts` guard still missing) |
| U6 | DESIGN.md:218 corrected (rank 12) | doc only | — | built (2026-12-06 review) |

Resume here (checked on main `ruxnxxtu`, 2026-12-06): U6 built; U1, U3 and U4 are independent; U2 may start (the r40
kit landed). U1's px ratchet lands in `apps/web/test/styles.test.ts`, red on main today for the pane-recipes debt
(r42-port fixes it): start U1 after that fix lands.
