# Questions: visual-council captures, round 4 (r130-q2r4)

One scratch instance (`verify-maocode`, scripted model, no tokens; home in a temp dir, evidence in `.tmp/evidence-r130`),
captured 2026-12-09 02:38 from this workspace's working copy, then stopped. The same Questions UI code was afterwards
rebuilt as one line on today's `main@origin` (`305e3e7b`), because the l-r116-q2fix → l-r123-q2r3 chain was refused on
conflicts after the questions UI it built on landed.
The fixture (one thread, "Questions check"): two person messages, one scripted reply, four questions — three open (one
with two choices), one answered with a typed answer and a commit link (`373bd54b` in the fixture repository), one
withdrawn — and one open ask from the fixture work file (`plans/work/asks.md`, a scratch jj repository at
`.tmp/fixture-project`) linked to the thread, so the list shows both directions ("Asked you" and "You asked").

The answer to "Keep the old API for one release?" is taken _after_ the first thread read (`capture-r4.mjs` runs
`questions answer` / `questions link` between the first open and the reload), so the thread card has something to count
as new: the answered row carries a dot and the card says `New since today`. The list's own marker is device-local: each
browser context starts as a person who last opened the panel two days ago
(`localStorage['maocode.questions.seen'] = now − 2 days`), so the panel says `New since Mon` and dots every row.

| File                             | What                                                                                                                                                                                                  | Viewport | Scheme | Actions                                         | Expect                                           | Commit       |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------ | ----------------------------------------------- | ------------------------------------------------ | ------------ |
| `ours-panel-1280.png`            | Questions panel, Open tab: counted tabs as the one control, one 720 px lane, 48 px rows, per-row dots, the state on each row's meta line, `New since Mon` above the list                              | 1280×800 | light  | open the thread, press "Open in Questions"      | `Open (4)`, `Needs you` beside the meta          | working copy |
| `ours-panel-answer-1280.png`     | an open row expanded: two radio rows, typed box, disabled Answer, Skip                                                                                                                                | 1280×800 | light  | press the "behind a flag" row                   | radio ring, no helper line                       | same         |
| `ours-panel-answered-1280.png`   | Answered tab: the expanded row, its answer, `commit 373bd54b` as a quiet link, no folded sections                                                                                                     | 1280×800 | light  | press Answered, the row                         | `commit 373bd54b` muted                          | same         |
| `ours-panel-direction-1280.png`  | direction filter on "You asked"                                                                                                                                                                       | 1280×800 | light  | pick "You asked"                                | one ask row, `Open`, age `now`                   | same         |
| `ours-thread-1280.png`           | the thread's Questions card: `3 questions wait`, an age per row, dots on what changed, one "You asked · Open" row, the answered row under "Latest answer", quiet commit link, muted `New since today` | 1280×800 | light  | open the thread                                 | `3 questions wait`                               | same         |
| `ours-panel-390.png`             | the panel on a phone: counted tabs on one line, the direction dropdown below, titles wrap instead of truncating                                                                                       | 390×844  | light  | open the thread, the strip, "Open in Questions" | tabs one row, no clipped title                   | same         |
| `ours-panel-answer-390.png`      | the expanded row on a phone: 44 px Answer/Skip, 44 px radio rows                                                                                                                                      | 390×844  | light  | press the row                                   | full question in place                           | same         |
| `ours-panel-answered-390.png`    | the Answered tab on a phone                                                                                                                                                                           | 390×844  | light  | press Answered, the row                         | commit link                                      | same         |
| `ours-panel-direction-390.png`   | "You asked" on a phone                                                                                                                                                                                | 390×844  | light  | pick "You asked"                                | one ask row                                      | same         |
| `ours-thread-390.png`            | the phone strip above the composer                                                                                                                                                                    | 390×844  | light  | open the thread                                 | `3 questions wait`                               | same         |
| `ours-thread-sheet-390.png`      | the phone sheet at its first stop with the drag handle; the timeline reserves the tray, so the newest turn stays above it                                                                             | 390×844  | light  | press the strip                                 | "Behind a flag for one release." above the sheet | same         |
| `ours-thread-sheet-tall-390.png` | the sheet's second stop after pressing the grabber                                                                                                                                                    | 390×844  | light  | press the grabber                               | Where and Work below the card                    | same         |

References are the council's GitHub pair (`pair1-a.png`) and Linear pair (`pair2-a.png`), copied here for a self-contained
round. The prompt sent to each seat is `prompt.md`; `opus-r4-prompt.md` has the Opus seat's images, order and prompt.

## Round-3 changes this round tests

1. **Choices read as choices:** each option is a radio row — a ring dot at the left, a hover fill, an accent border and
   filled dot once picked; Answer enables as soon as one is picked, and the "Choose an option or type an answer" helper
   line is gone.
2. **Freshness per row, one wording:** a 6 px accent dot before every row that changed since this device last opened the
   panel (and, on the card, since this viewer last read the thread), plus the same muted `New since <day>` text in both
   places — never link blue.
3. **One state word, close to the title:** an ask reads `Open` in the panel and `You asked · Open` on the card (never
   `In progress`); the panel's state moved off its 110 px right-hand column onto the row's meta line, so it sits beside the
   title; the ask row has an age; the Answered tab's commit link is quiet; phone titles wrap rather than ellipsize.
4. **One control per tab:** the counted tabs are the only status control; the folded `Open (4)` / `Answered (1)` /
   `History (1)` sections inside a tab are gone. The phone sheet is a docked tray: the timeline reserves its height, so the
   newest turn stays visible above it.
