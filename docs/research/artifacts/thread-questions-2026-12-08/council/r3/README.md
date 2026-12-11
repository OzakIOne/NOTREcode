# Questions: visual-council captures, round 3 (r123-q2r3)

One scratch instance (`verify-maocode`, scripted model, no tokens; home in a temp dir, evidence in `.tmp/evidence-r123`),
captured 2026-12-09 02:03 from this workspace's working copy on top of `7ff28de9` (queued l-r116-q2fix), then stopped.
The fixture (one thread, "Questions check"): two person messages, one scripted reply, four questions — two open (one with
two choices), one answered with a typed answer and a commit link (`373bd54b` in the fixture repository), one withdrawn —
and one open ask from the fixture work file (`plans/work/asks.md`, a scratch jj repository at `.tmp/fixture-project`)
linked to the thread, so the list shows both directions ("Asked you" and "You asked").

The answer to "Keep the old API for one release?" is taken _after_ the first thread read
(`capture-r3.mjs` runs `questions answer` / `questions link` between the first open and the reload), so the thread card
has something to count as new: it shows `New today` beside its title. The list's own marker is device-local: each browser
context starts as a person who last opened the panel two days ago
(`localStorage['maocode.questions.seen'] = now − 2 days`), so the panel's section header shows `New since Mon`.

The reply "Behind a flag for one release." appears once, as one chat message: the round-2 captures had it twice because
the round-2 fixture sent it twice with two `mao threads send` calls (`.tmp/evidence-r116/cli.txt` in the r116 workspace,
seq 4 at 11:41:35 and seq 5 at 11:42:01). Answering a question never posts a message; `plugins/agent-loop/test/questions-answer-authority.test.ts`
now pins that. The r3 fixture sends it once and the seed asserts `behind-a-flag sends 1`.

| File                             | What                                                                                                                                                           | Viewport | Scheme | Actions                                         | Expect                                                                 | Commit       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------ | ----------------------------------------------- | ---------------------------------------------------------------------- | ------------ |
| `ours-panel-1280.png`            | Questions panel, Open tab: 720 px list lane, 48 px rows, fixed 110 px state column, `Open (4)` section header + folds                                          | 1280×800 | light  | open the thread, press "Open in Questions"      | `Open (4)`, `New since Mon`                                            | working copy |
| `ours-panel-answer-1280.png`     | an open row expanded: two choices, typed box, disabled Answer + reason, Skip                                                                                   | 1280×800 | light  | press the "behind a flag" row                   | "Choose an option or type an answer"                                   | same         |
| `ours-panel-answered-1280.png`   | Answered tab: the expanded row, its answer, `commit 373bd54b`, folded Open/History sections                                                                    | 1280×800 | light  | press Answered, the row                         | `commit 373bd54b`                                                      | same         |
| `ours-panel-direction-1280.png`  | direction filter on "You asked"                                                                                                                                | 1280×800 | light  | pick "You asked"                                | one ask row                                                            | same         |
| `ours-thread-1280.png`           | the thread's Questions card: `3 questions wait`, an age per row, one "You asked" row, the answered row under "Latest answer", a quiet commit link, `New today` | 1280×800 | light  | open the thread                                 | `3 questions wait`                                                     | same         |
| `ours-panel-390.png`             | the panel on a phone                                                                                                                                           | 390×844  | light  | open the thread, the strip, "Open in Questions" | tabs + direction one row, 48 px rows                                   | same         |
| `ours-panel-answer-390.png`      | the expanded row on a phone: 44 px Answer/Skip, 40 px choices                                                                                                  | 390×844  | light  | press the row                                   | full question in place                                                 | same         |
| `ours-panel-answered-390.png`    | the Answered tab on a phone                                                                                                                                    | 390×844  | light  | press Answered, the row                         | commit link                                                            | same         |
| `ours-panel-direction-390.png`   | "You asked" on a phone                                                                                                                                         | 390×844  | light  | pick "You asked"                                | one ask row                                                            | same         |
| `ours-thread-390.png`            | the phone strip above the composer                                                                                                                             | 390×844  | light  | open the thread                                 | `3 questions wait`                                                     | same         |
| `ours-thread-sheet-390.png`      | the phone sheet at its first stop (60% of the viewport) with the drag handle                                                                                   | 390×844  | light  | press the strip                                 | the Questions card and its rows, the conversation above still readable | same         |
| `ours-thread-sheet-tall-390.png` | the sheet's second stop after pressing the grabber                                                                                                             | 390×844  | light  | press the grabber                               | Where and Work below the card                                          | same         |

References are the council's GitHub pair (`pair1-a.png`) and Linear pair (`pair2-a.png`), copied here for a self-contained
round. The prompt sent to each seat is `prompt.md`; `opus-r3-prompt.md` has the Opus seat's images, order and prompt.

## Round-2 changes this round tests

1. List rhythm: one 720 px lane, 48 px rows, the state in a fixed 110 px column, an `Open (4)` section header with the count
   beside the label and the same shape for the folded `Answered (1)` / `History (1)` sections, so the folds read as sections.
2. The card as a triage summary: only the person's own ask says "You asked", an age on every row, the answered row under a
   thin "Latest answer" rule, a quiet commit link (underlined on hover), and `New {day}` on the card and in the panel.
3. Phone sheet: first stop at 60% with a drag handle to 92%, 44 px close/grabber/toggles, a 16 px direction dropdown in a
   44 px control, 40 px choice cards (44 on a phone).
