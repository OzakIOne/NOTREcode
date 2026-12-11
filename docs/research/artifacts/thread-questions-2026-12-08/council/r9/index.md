# Questions UI round 9 captures (l-questions-ui-r9)

Captured 2026-12-09 on cachyos from the `l-questions-ui-r9` working copy, stacked on r8. One scratch instance
(`verify-maocode`, scripted model, no tokens), light theme, `reducedMotion: reduce`, pointer parked off the rows.
`.tmp/q5/seed9.sh` builds the fixture and `.tmp/q5/capture9.mjs` drives Playwright; neither is checked in. The run went
through in one pass.

## Fixture

The round-8 fixture, with one change: the device marker is gone (every row counts from its own thread's last read).

1. "Questions check", every question asked by `coder`: "Which mockup…" 3 days ago, open; "Rename the package…" 5 hours
   ago, open; "Keep the old API…" 2 days ago, answered in the panel and linked to commit `373bd54b9e21c7a0`; "Drop the
   legacy exporter?" 9 days ago, withdrawn; "Ship the composer behind a flag?" 40 minutes ago, after the last read. The
   viewer last read this thread 70 minutes before the shots.
2. "Release notes": "Publish the changelog on Friday?", asked by `writer` 26 hours ago. The viewer last read this
   thread 20 hours ago, so the question is old there.

## Files

| File                            | Viewport | What it shows                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pair1-a.png`, `pair2-a.png`    | —        | Reference pairs (GitHub, Linear), copied from r8.                                                                                                                                                                                                                                                                                                 |
| `ours-panel-1280.png`           | 1280×800 | The panel across threads. `◆ Needs you 4 · 1 new`, the one dot on "Ship the composer…" as on the card. Rows lead with the asker's initial (dashed: an agent), a bold author, and end with their state: `coder · Questions check · waiting 40m`. No chevrons. `Earlier 3` is a header like the group's. A people glyph leads the direction select. |
| `ours-panel-thread-1280.png`    | 1280×800 | "Open in Questions" from the card beside an open unscoped Questions tab (retaken after the fix): only Questions check's rows, no "where", `· 1 new since Today 16:57`.                                                                                                                                                                            |
| `ours-thread-1280.png`          | 1280×800 | The card: `Questions · 3 waiting on you · 1 new`, one dot, the same row as the panel. Narrow right age column. `Latest answer` on three lines: the question muted, the answer, then `now · commit 373bd54b`. `Open in Questions` is a quiet text button.                                                                                          |
| `ours-panel-answer-1280.png`    | 1280×800 | The open row: Answer disabled as a faded filled primary, distinct from Skip.                                                                                                                                                                                                                                                                      |
| `ours-panel-direction-1280.png` | 1280×800 | The direction select, open.                                                                                                                                                                                                                                                                                                                       |
| `ours-panel-answered-1280.png`  | 1280×800 | Answered tab: the check glyph in its header, `answered now` on the meta line, the same time the card's latest answer shows.                                                                                                                                                                                                                       |
| `ours-thread-390.png`           | 390×844  | The phone strip.                                                                                                                                                                                                                                                                                                                                  |
| `ours-thread-sheet-390.png`     | 390×844  | The sheet with one card (retaken): the close button in the grabber's row, the card right under it, `9m · commit 373bd54b` tight under the answer.                                                                                                                                                                                                 |
| `ours-thread-sheet-end-390.png` | 390×844  | The sheet scrolled to its end: the last row ends above the pinned `Open in Questions` footer.                                                                                                                                                                                                                                                     |
| `sheet-fit-390.json`            | 390×844  | The capture's assertion: last row bottom 715.2 ≤ footer top 771 (the script throws otherwise).                                                                                                                                                                                                                                                    |
| `ours-panel-390.png`            | 390×844  | The phone panel on the thread: `· 1 new since Today 16:21`, filtered, no "where".                                                                                                                                                                                                                                                                 |
| `ours-panel-answer-390.png`     | 390×844  | The phone's open row.                                                                                                                                                                                                                                                                                                                             |
| `ours-panel-direction-390.png`  | 390×844  | The phone select, open.                                                                                                                                                                                                                                                                                                                           |
| `ours-panel-answered-390.png`   | 390×844  | The Answered tab on a phone.                                                                                                                                                                                                                                                                                                                      |
| `targets-390.json`              | 390×844  | Visible controls under 44 px: only the 1 px screen-reader skip links.                                                                                                                                                                                                                                                                             |

## Seen, fixed after the round

1. Desktop "Open in Questions" next to an open unscoped Questions tab was not scoped: the island's command layers were built once and shared, so the second panel read the first one's params. Now built per instance.
2. The one-card sheet's empty band above the first row: gone.
3. The gap before `now · commit 373bd54b` on the sheet: the line sits tight under the answer.
