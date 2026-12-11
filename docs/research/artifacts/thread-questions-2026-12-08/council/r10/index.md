# Questions UI round 10 captures (l-questions-ui-r10)

Captured 2026-12-09 on cachyos from the `l-questions-ui-r10` working copy, stacked on r9. One scratch instance
(`verify-maocode`, scripted model, no tokens), light theme, `reducedMotion: reduce`, pointer parked off the rows.
`.tmp/q5/seed-r10.sh` builds the fixture and `.tmp/q5/capture-r10.mjs` drives Playwright (both are round 9's scripts
with the output paths changed); neither is checked in. The run went through in one pass.

## Fixture

The round-9 fixture, unchanged.

1. "Questions check", every question asked by `coder`: "Which mockup…" 3 days ago, open; "Rename the package…" 5 hours
   ago, open; "Keep the old API…" 2 days ago, answered in the panel and linked to commit `373bd54b9e21c7a0`; "Drop the
   legacy exporter?" 9 days ago, withdrawn; "Ship the composer behind a flag?" 40 minutes ago, after the last read. The
   viewer last read this thread 70 minutes before the shots.
2. "Release notes": "Publish the changelog on Friday?", asked by `writer` 26 hours ago. The viewer last read this
   thread 20 hours ago, so the question is old there.

## Files

| File                            | Viewport | What it shows                                                                                                                                                                                                                                                                               |
| ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pair1-a.png`, `pair2-a.png`    | —        | Reference pairs (GitHub, Linear), copied from r9.                                                                                                                                                                                                                                           |
| `ours-panel-1280.png`           | 1280×800 | The panel across threads. `◆ Needs you 4 · 1 new since Today 18:06`, the one dot on "Ship the composer…". Rows lead with a filled identity tile (`C` coder, `W` writer, square-cornered: agents), then `coder · Questions check · waiting 40m`. `Earlier 3` starts on the tiles' left edge. |
| `ours-panel-thread-1280.png`    | 1280×800 | "Open in Questions" from the card beside an open unscoped Questions tab: the tab reads `Questions · Questions check`, a `Questions check ×` chip sits beside the title, only that thread's rows, no "where".                                                                                |
| `ours-thread-1280.png`          | 1280×800 | The card: `Questions · 3 waiting on you · 1 new since Today 18:06`, rows with the same tiles. `Latest answer`: the question muted, the answer strongest, the `Y` round tile (a person), then `You · now · commit 373bd54b`.                                                                 |
| `ours-panel-answer-1280.png`    | 1280×800 | The open row: Answer disabled as a muted fill, distinct from Skip.                                                                                                                                                                                                                          |
| `ours-panel-direction-1280.png` | 1280×800 | The direction select, open.                                                                                                                                                                                                                                                                 |
| `ours-panel-answered-1280.png`  | 1280×800 | Answered tab: the answer under a quote rule, one line `You answered · now · commit 373bd54b`, no duplicate time in the head.                                                                                                                                                                |
| `ours-thread-390.png`           | 390×844  | The phone strip.                                                                                                                                                                                                                                                                            |
| `ours-thread-sheet-390.png`     | 390×844  | The sheet with one card: close in the grabber's row, no fold chevron, the tiles, `You · now · commit 373bd54b` under the answer.                                                                                                                                                            |
| `ours-thread-sheet-end-390.png` | 390×844  | The sheet scrolled to its end: the last row ends above the pinned `Open in Questions` footer.                                                                                                                                                                                               |
| `sheet-fit-390.json`            | 390×844  | The capture's assertion: last row bottom 715.2 ≤ footer top 771 (the script throws otherwise).                                                                                                                                                                                              |
| `ours-panel-390.png`            | 390×844  | The phone panel on the thread, filtered, no "where".                                                                                                                                                                                                                                        |
| `ours-panel-answer-390.png`     | 390×844  | The phone's open row.                                                                                                                                                                                                                                                                       |
| `ours-panel-direction-390.png`  | 390×844  | The phone select, open.                                                                                                                                                                                                                                                                     |
| `ours-panel-answered-390.png`   | 390×844  | The Answered tab on a phone.                                                                                                                                                                                                                                                                |
| `targets-390.json`              | 390×844  | Visible controls under 44 px: only the 1 px screen-reader skip links.                                                                                                                                                                                                                       |
