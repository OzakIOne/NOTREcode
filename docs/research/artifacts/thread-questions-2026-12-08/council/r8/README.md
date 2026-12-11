# Questions UI round 8 captures (l-questions-ui-r8)

Captured 2026-12-09 on cachyos from the `l-questions-ui-r8` working copy, stacked on r7. One scratch instance
(`verify-maocode`, scripted model, no tokens), light theme, `reducedMotion: reduce`, pointer parked off the rows.
`.tmp/q5/seed7.sh` builds the fixture and `.tmp/q5/capture.mjs` drives Playwright; neither is checked in. Memory was
tight, and the browser page crashed once during the first read, so the steps after that read were run by hand in the
script's own order.

## Fixture

Two threads, and the scratch database was edited so the ages differ.

"Questions check" (one person turn, one scripted reply), every question asked by `coder`:

| Question                                   | Asked                               | State                |
| ------------------------------------------ | ----------------------------------- | -------------------- |
| Which mockup should the settings card use? | 3 days ago                          | Open                 |
| Rename the package to @maocode/app?        | 5 hours ago                         | Open                 |
| Keep the old API for one release?          | 2 days ago                          | Answered (see below) |
| Drop the legacy exporter?                  | 9 days ago                          | Withdrawn            |
| Ship the composer behind a flag?           | 40 minutes ago, after the last read | Open                 |

"Keep the old API…" was answered by the person in the panel ("No: keep it one more release.") and linked to commit
`373bd54b9e21c7a0`. The viewer's last read of this thread (`threads.seen`) was set to 70 minutes before the shots.

"Release notes" has one question, asked by `writer`: "Publish the changelog on Friday?", 26 hours ago.

Each browser last opened the Questions panel two days earlier (device marker). So the panel across threads counts new
"since Mon 14:21", and a panel opened on one thread counts from that thread's last read.

## Files

| File                            | Viewport | What it shows                                                                                                                                                                                                                                                                                        |
| ------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pair1-a.png`, `pair2-a.png`    | —        | Reference pairs (GitHub, Linear), unchanged.                                                                                                                                                                                                                                                         |
| `ours-panel-1280.png`           | 1280×800 | **S1**, the panel across threads, opened from the palette. Header: `◆ Needs you 4 · 3 new since Mon 14:21`. Rows read who · where · when (`coder · Questions check · 5h`, `writer · Release notes · Dec 8`). The new dot sits inside the row's 16 px mark column. One `Earlier` rule.                |
| `ours-panel-thread-1280.png`    | 1280×800 | Extra: the same panel opened on "Questions check" from its card, so "where" is dropped. It counts from the thread's last read.                                                                                                                                                                       |
| `ours-thread-1280.png`          | 1280×800 | The card. Header: `Questions · 3 wait · 2 new`. One line per row, age in a narrow right column, no asker (every asker is `coder`). The dot only on the new open row. `Latest answer` has a check glyph, the answer in body colour and `commit 373bd54b` as a link. `Open in Questions` has no caret. |
| `ours-panel-answer-1280.png`    | 1280×800 | The open row: the box on the rows' edges, radios on the text edge, a quiet disabled Answer.                                                                                                                                                                                                          |
| `ours-panel-direction-1280.png` | 1280×800 | The direction select, open.                                                                                                                                                                                                                                                                          |
| `ours-panel-answered-1280.png`  | 1280×800 | Answered tab with its own header, `● Answered 1 · 1 new since Mon 14:21`. The answer, `You answered · now` and the commit in the link colour.                                                                                                                                                        |
| `ours-thread-390.png`           | 390×844  | The phone strip: `Questions · 3 wait · 2 new`.                                                                                                                                                                                                                                                       |
| `ours-thread-sheet-390.png`     | 390×844  | The sheet, titled "Questions" (one card) and with no inner card box. The list ends above the pinned `Open in Questions` footer and fades where it scrolls on. The latest turn stays visible.                                                                                                         |
| `ours-panel-390.png`            | 390×844  | The phone panel, opened on the thread from the sheet.                                                                                                                                                                                                                                                |
| `ours-panel-answer-390.png`     | 390×844  | The phone's open row: the box keeps the 16 px margin, with 44 px radio rows.                                                                                                                                                                                                                         |
| `ours-panel-direction-390.png`  | 390×844  | The phone select, open.                                                                                                                                                                                                                                                                              |
| `ours-panel-answered-390.png`   | 390×844  | The Answered tab on a phone.                                                                                                                                                                                                                                                                         |
| `targets-390.json`              | 390×844  | Visible controls under 44 px: only the 1 px screen-reader skip links.                                                                                                                                                                                                                                |
