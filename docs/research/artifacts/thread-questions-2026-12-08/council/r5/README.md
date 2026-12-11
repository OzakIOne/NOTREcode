# Questions UI round 5 captures (l-questions-ui-r5)

Captured 2026-12-09 on cachyos from the `l-questions-ui-r5` working copy, rebased on main@origin 67b3a594. One scratch
instance (`verify-maocode`, scripted model, no tokens), light theme, `reducedMotion: reduce`. Captured by `.tmp/q5/capture.mjs`
(Playwright), not checked in.

Fixture: thread "Questions check" (one person turn, one scripted reply); five questions from `web-dev`. Three are open
with Yes/No choices. "Keep the old API for one release?" was answered after the first thread read, with the typed
answer "No: keep it one more release." and linked to commit `373bd54b9e21c7a0`. "Drop the legacy exporter?" was
withdrawn. Each browser context last opened the Questions panel two days earlier, which is why the panel says
`New since Mon`. Unlike round 4 there is no workstream ask ("You asked") row, because the workstream plugin has no
asks file in this fixture.

| File                            | Viewport | What it shows                                                                                                                                                                                                                           |
| ------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ours-thread-1280.png`          | 1280×800 | Thread Questions card. `3 questions wait` is not cut; `New since today` wraps under it. Each open row reads `Needs you` in the warning tone. The blue dot sits only on the answered row (new). The commit is a meta line: `→ 373bd54b`. |
| `ours-panel-1280.png`           | 1280×800 | Panel, Open tab, with a dot per new row and `Needs you` on each meta line. The direction control is the app's SelectField.                                                                                                              |
| `ours-panel-answer-1280.png`    | 1280×800 | Open row expanded: radio rows, typed box, Answer and Skip.                                                                                                                                                                              |
| `ours-panel-direction-1280.png` | 1280×800 | Direction SelectField open, with the popover, rows and check mark.                                                                                                                                                                      |
| `ours-panel-answered-1280.png`  | 1280×800 | Answered tab, row expanded: the answer, then `→ 373bd54b` muted.                                                                                                                                                                        |
| `ours-thread-390.png`           | 390×844  | Phone strip above the composer.                                                                                                                                                                                                         |
| `ours-thread-sheet-390.png`     | 390×844  | Phone sheet: the card as on desktop, with the close × and the grabber at 44 px.                                                                                                                                                         |
| `ours-panel-390.png`            | 390×844  | Phone panel: tabs, a 44 px SelectField and wrapped titles.                                                                                                                                                                              |
| `ours-panel-answer-390.png`     | 390×844  | Phone expanded row.                                                                                                                                                                                                                     |
| `ours-panel-direction-390.png`  | 390×844  | Phone SelectField open, with 44 px rows.                                                                                                                                                                                                |
| `ours-panel-answered-390.png`   | 390×844  | Phone Answered tab.                                                                                                                                                                                                                     |
| `targets-390.json`              | 390×844  | Every visible button, select, link or input under 44 px, for the sheet, the panel and the open direction menu. Only the 1 px screen-reader skip links ("Jump to composer", "Dismiss") are listed.                                       |
