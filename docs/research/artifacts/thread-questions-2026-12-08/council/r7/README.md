# Questions UI round 7 captures (l-questions-ui-r7)

Captured 2026-12-09 on cachyos from the `l-questions-ui-r7` working copy, which sits on r6 plus the strip-prefix fix.
All shots come from one scratch instance (`verify-maocode`, scripted model, no tokens), light theme,
`reducedMotion: reduce`, with the pointer parked off the rows. `.tmp/q5/seed7.sh` builds the fixture and
`.tmp/q5/capture.mjs` drives Playwright; neither is checked in.

## Fixture

One thread, "Questions check": one person turn and one scripted reply. Every question is asked by the agent `coder`.

The scratch database was edited before the shots so the ages differ. The viewer's last read (`threads.seen`) was set to
70 minutes before the shots, shown as `12:44`.

| Question                                   | Asked                               | State                |
| ------------------------------------------ | ----------------------------------- | -------------------- |
| Which mockup should the settings card use? | 3 days ago (`Dec 6`)                | Open                 |
| Rename the package to @maocode/app?        | 5 hours ago (`5h`)                  | Open                 |
| Keep the old API for one release?          | 2 days ago (`Dec 7`)                | Answered (see below) |
| Drop the legacy exporter?                  | 9 days ago                          | Withdrawn            |
| Ship the composer behind a flag?           | 40 minutes ago, after the last read | Open                 |

"Keep the old API…" was answered after the last read. The person answered in the panel, typing "No: keep it one more
release.", and it was linked to commit `373bd54b9e21c7a0`. Because the reader answered, it reads `You answered`.

The card and the panel count new from the same read, so both dot the same two rows. There is no workstream ask row.

## Files

| File                            | Viewport | What it shows                                                                                                                                                                                                                                           |
| ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pair1-a.png`, `pair2-a.png`    | —        | Reference pairs (GitHub, Linear), unchanged.                                                                                                                                                                                                            |
| `ours-thread-1280.png`          | 1280×800 | The card has a hairline box. Header: `Questions · 3 wait · 2 new`. Rows are one line with an ellipsis, and the age column is straight. Each row's second line names the asker (`coder`). `commit 373bd54b` is in the link colour. The divider is solid. |
| `ours-panel-1280.png`           | 1280×800 | The title is page-title weight. The group header reads `Needs you (3) · 1 new since 12:44`, then one `Earlier` rule. Row text starts on the header's text edge, with the dot in the gutter. Rows read `coder · 5h`, `coder · Dec 6`.                    |
| `ours-panel-answer-1280.png`    | 1280×800 | The open row: stronger radio rings on the title's text edge, a quiet disabled Answer, and Skip.                                                                                                                                                         |
| `ours-panel-direction-1280.png` | 1280×800 | The direction select, open.                                                                                                                                                                                                                             |
| `ours-panel-answered-1280.png`  | 1280×800 | Answered tab: `1 new since 12:44` and the dotted row. The answer, `You answered · now` and `commit 373bd54b` start on the question's text edge.                                                                                                         |
| `ours-thread-390.png`           | 390×844  | The phone strip: `Questions · 3 wait · 2 new`.                                                                                                                                                                                                          |
| `ours-thread-sheet-390.png`     | 390×844  | The sheet's first stop. The latest turn stays visible, the list fades where it scrolls on, and `Open in Questions` is pinned in the sheet's footer.                                                                                                     |
| `ours-panel-390.png`            | 390×844  | The phone panel: tabs and the select share one row.                                                                                                                                                                                                     |
| `ours-panel-answer-390.png`     | 390×844  | The open row on a phone: 44 px radio rows, no textarea grip.                                                                                                                                                                                            |
| `ours-panel-direction-390.png`  | 390×844  | The phone select, open.                                                                                                                                                                                                                                 |
| `ours-panel-answered-390.png`   | 390×844  | The Answered tab on a phone.                                                                                                                                                                                                                            |
| `targets-390.json`              | 390×844  | Visible controls under 44 px: only the 1 px screen-reader skip links.                                                                                                                                                                                   |

## Not done

The optional "Mark all read" was skipped. The panel's "new" marker is this device's last look (`localStorage`), or the
viewer's `threads.seen` when the panel is opened on one thread. No operation resets either.
