# Questions UI round 11 captures (l-questions-ui-r11)

Captured 2026-12-09 on cachyos from the `l-questions-ui-r11` working copy, stacked on r10. One scratch instance
(`verify-maocode`, scripted model, no tokens), light theme, `reducedMotion: reduce`, pointer parked off the rows.
`.tmp/q5/seed-r11.sh` builds the fixture and `.tmp/q5/capture-r11.mjs` drives Playwright (round 10's scripts plus the
flat Answered shot and the old-read phase); neither is checked in. The fixture processes were stopped by their recorded
PIDs and the instance removed with `scratch down`.

## Fixture

The round-10 fixture, plus one case: after the main shots, the viewer's last read of "Questions check" is moved to three
days back, and the card, the scoped panel and the phone strip are shot again (`*-old-*`).

## Files

| File | Viewport | What it shows |
| --- | --- | --- |
| `pair1-a.png`, `pair2-a.png` | — | Reference pairs (GitHub, Linear), copied from r10. |
| `ours-panel-1280.png` | 1280×800 | `◆ Needs you 4 · 1 new since today 18:xx` over every row it counts; `◇ Earlier 3` a subgroup inside it, its hollow glyph in the avatars' column like every header's; the dot gutter holds only the one new dot. Ages (`40m`, `5h`, `1d`, `3d`) in a right-aligned column; the meta line is `coder · Questions check`. |
| `ours-panel-thread-1280.png` | 1280×800 | "Open in Questions" from the card: scoped, chip beside the title, no "where". |
| `ours-thread-1280.png` | 1280×800 | The card: `Questions · 3 waiting · 1 new` on one line; the quiet `since today 18:xx, your last visit` under it (also the tip of `1 new`); the latest answer under the Answered tab's quote rule; `You · now · commit 373bd54b` with one joiner; `Open in Questions` a quiet row with no footer rule. |
| `ours-thread-old-1280.png` | 1280×800 | Last read three days back: `Questions · 3 waiting · 2 new`, `since Sun 19:54, your last visit`. |
| `anchor-old.json` | 1280×800 | The anchor line and the delta tip read from the page in that state. |
| `ours-panel-old-1280.png` | 1280×800 | The scoped panel in that state: `Needs you 3 · 2 new since Sun …`. |
| `ours-panel-answer-1280.png` | 1280×800 | The open row, boxed; the textarea without a resize grip. |
| `ours-panel-direction-1280.png` | 1280×800 | The direction select, open. |
| `ours-panel-answered-1280.png` | 1280×800 | Answered tab, the row flat like the open rows, no unread dot on the viewer's own answer, `now` in the age column. |
| `ours-panel-answered-open-1280.png` | 1280×800 | The same row expanded: only now boxed, the quote and `You answered · now · commit 373bd54b`. |
| `ours-thread-390.png` | 390×844 | The phone strip: `Questions · 3 waiting · 1 new`, nothing clipped. |
| `ours-thread-old-390.png` | 390×844 | The strip with the three-day-old read: `Questions · 3 waiting · 2 new`. |
| `ours-thread-sheet-390.png`, `ours-thread-sheet-end-390.png` | 390×844 | The one-card sheet, its anchor line, and its end above the pinned footer. |
| `sheet-fit-390.json` | 390×844 | Last row bottom ≤ footer top (the script throws otherwise). |
| `ours-panel-390.png` | 390×844 | Phone panel: title and full-width Search on one row, tabs, then the `Questions check ×` chip on its own row at the desktop's 24 px weight (its × still a 44 px target). |
| `ours-panel-answer-390.png`, `ours-panel-direction-390.png` | 390×844 | The phone's open row and select. |
| `ours-panel-answered-390.png`, `ours-panel-answered-open-390.png` | 390×844 | The phone's Answered tab, flat and expanded. |
| `targets-390.json` | 390×844 | Visible controls under 44 px: only the 1 px screen-reader skip links. |
