# Questions: visual-council captures, round 2 (r116-q2fix)

One scratch instance (`verify-maocode`, scripted model, no tokens; home in a temp dir, evidence in
`.tmp/evidence-r116`), captured 2026-12-08 23:42 from this workspace's working copy on top of `903cf3d2`, then stopped.
The fixture (one thread, "Questions check"): two person messages, one scripted reply, four questions — two open (one with
two choices), one answered with a typed answer linked to the fixture repository's commit `e4ac7464`, one withdrawn — and
one open ask from the fixture work file (`plans/work/asks.md`, a scratch jj repository at `.tmp/fixture-project`) linked
to the thread, so the list shows both directions ("Asked you" and "You asked").

| File                            | What                                                                            | Viewport       | Actions                                         | Expect                                             | Commit       |
| ------------------------------- | ------------------------------------------------------------------------------- | -------------- | ----------------------------------------------- | -------------------------------------------------- | ------------ |
| `ours-panel-1280.png`           | Questions panel, Open tab                                                       | 1280×800 light | open the thread, press "Open in Questions"      | 3 open rows incl. one "You asked"                  | working copy |
| `ours-panel-answer-1280.png`    | an open row expanded: two choices above the box, disabled Answer + reason, Skip | 1280×800       | press the "behind a flag" row                   | "Choose an option or type an answer"               | same         |
| `ours-panel-answered-1280.png`  | Answered tab: the answer and `commit e4ac7464` as a link, folded Open/History   | 1280×800       | press Answered, then the row                    | `commit e4ac7464`                                  | same         |
| `ours-panel-direction-1280.png` | direction filter on "You asked"                                                 | 1280×800       | pick "You asked"                                | one ask row                                        | same         |
| `ours-thread-1280.png`          | the thread's Questions context card                                             | 1280×800       | open the thread                                 | "3 questions wait" as the only accent, commit link | same         |
| `ours-panel-390.png`            | the panel on a phone                                                            | 390×844        | open the thread, the strip, "Open in Questions" | tabs + direction on one row                        | same         |
| `ours-panel-answer-390.png`     | the expanded row on a phone                                                     | 390×844        | press the row                                   | 44 px Answer/Skip                                  | same         |
| `ours-panel-answered-390.png`   | the Answered tab on a phone                                                     | 390×844        | press Answered, the row                         | commit link                                        | same         |
| `ours-panel-direction-390.png`  | "You asked" on a phone                                                          | 390×844        | pick "You asked"                                | one ask row                                        | same         |
| `ours-thread-390.png`           | the phone strip above the composer                                              | 390×844        | open the thread                                 | "3 questions wait"                                 | same         |
| `ours-thread-sheet-390.png`     | the phone sheet: the card, rows, commit link                                    | 390×844        | press the strip                                 | "3 questions wait"                                 | same         |

References are the round-1 cells in the parent directory (`pair1-a.png` GitHub, `pair2-a.png` Linear): the prompt pairs
them with `r2/ours-panel-1280.png` and `r2/ours-thread-1280.png`. The prompt sent to each seat is `r2/prompt.md`.
