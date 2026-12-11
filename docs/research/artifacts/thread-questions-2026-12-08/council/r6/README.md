# Questions UI round 6 captures (l-questions-ui-r6)

Captured 2026-12-09 on cachyos from the `l-questions-ui-r6` working copy, on top of `l-questions-ui-r5`. All captures
come from one scratch instance (`verify-maocode`, scripted model, no tokens), in the light theme with
`reducedMotion: reduce`, driven by Playwright through `.tmp/q5/capture.mjs` (not checked in). The pointer is parked
off the rows before each shot.

Fixture: the thread "Questions check" has one person turn and one scripted reply. `web-dev` asked four questions
before the first read of the thread: "Which mockup should the settings card use?", "Rename the package to
@maocode/app?", "Keep the old API for one release?" and "Drop the legacy exporter?" (withdrawn). The thread was then
opened once in each viewport, which sets the viewer's `threads.seen`. After that read, three things changed:

- "Ship the composer behind a flag?" was asked.
- "Keep the old API…" was answered "No: keep it one more release.".
- "Keep the old API…" was linked to commit `373bd54b9e21c7a0`.

The card and the pinned panel both count from that read, so both mark the same two rows as new. There is no workstream
ask row: the fixture has no asks file.

| File                            | Viewport | What it shows                                                                                                                                                                                                                                  |
| ------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pair1-a.png`, `pair2-a.png`    | —        | Reference pairs (GitHub, Linear), unchanged from round 4.                                                                                                                                                                                      |
| `ours-thread-1280.png`          | 1280×800 | The card header reads `Questions · 3 wait · 2 new` on one line. Each open row says `Needs you`. Dots mark only the two rows changed since the last read. The commit reads `commit 373bd54b`. `Open in Questions` has no caret.                 |
| `ours-panel-1280.png`           | 1280×800 | Title, search, tabs, direction select and list all share the 720 px column. The `Needs you (3)` header replaces the per-row word. The `1 new since today` and `Earlier` dividers split the group. Rows show the asker and age, with a chevron. |
| `ours-panel-answer-1280.png`    | 1280×800 | The open row has a hairline box. Radio rows are about 32 px, on the textarea's indent. The disabled Answer is quieter than Skip.                                                                                                               |
| `ours-panel-direction-1280.png` | 1280×800 | The direction SelectField is open.                                                                                                                                                                                                             |
| `ours-panel-answered-1280.png`  | 1280×800 | Answered tab: the answer, who answered and when (`web-dev answered · 1m`; the fixture answered through the CLI as `web-dev`), then `commit 373bd54b`, all on the question's text edge. No band and no dot on the open row.                     |
| `ours-thread-390.png`           | 390×844  | Phone strip: `Questions · 3 wait`.                                                                                                                                                                                                             |
| `ours-thread-sheet-390.png`     | 390×844  | The sheet at its first stop (50dvh). The latest turn's text and its meta line stay visible above it.                                                                                                                                           |
| `ours-panel-390.png`            | 390×844  | The tabs and the direction select share one row; the tabs fill the width.                                                                                                                                                                      |
| `ours-panel-answer-390.png`     | 390×844  | Expanded row on a phone: 44 px radio rows, and the textarea has no resize handle.                                                                                                                                                              |
| `ours-panel-direction-390.png`  | 390×844  | The direction SelectField open on a phone (44 px rows).                                                                                                                                                                                        |
| `ours-panel-answered-390.png`   | 390×844  | Answered tab on a phone.                                                                                                                                                                                                                       |
| `targets-390.json`              | 390×844  | Every visible control under 44 px. Only the 1 px screen-reader skip links are listed.                                                                                                                                                          |
