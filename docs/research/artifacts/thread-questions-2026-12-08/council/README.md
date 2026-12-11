# Questions: visual-council captures (r111-questions2)

Taken 2026-12-08 from one scratch instance (`verify-maocode`, scripted model, no tokens), one fixture:
a thread titled "Questions check" with one person message, one scripted reply, and four questions — two open
("Which mockup should the settings card use?", "Rename the package to @maocode/app?"), one answered with a typed answer
("No: keep it one more release.") linked to `commit 940b0ff3`, one withdrawn ("Ship the new composer on Friday?").

| File                         | What                                                                     | Viewport | Scheme | Seed           | Actions                                              | Expect                               | Commit             | Instance |
| ---------------------------- | ------------------------------------------------------------------------ | -------- | ------ | -------------- | ---------------------------------------------------- | ------------------------------------ | ------------------ | -------- |
| `ours-panel-1280.png`        | the Questions panel, grouped Open/Answered/History                       | 1280×800 | light  | `.tmp/seed.sh` | open the thread, press "Open in Questions"           | `2 need you`                         | `df10cd6d` + fixes | scratch  |
| `ours-panel-answer-1280.png` | an open row expanded: choices, typed answer, Answer/Skip, Open in thread | 1280×800 | light  | same           | + press the row's question                           | `Skip`                               | same               | same     |
| `ours-thread-1280.png`       | the thread's Questions context card at rank 340                          | 1280×800 | light  | same           | open the thread                                      | `2 question(s) wait for your answer` | same               | same     |
| `ours-panel-390.png`         | the same panel on a phone                                                | 390×844  | light  | same           | open the thread, the strip line, "Open in Questions" | panel heading                        | same               | same     |
| `ours-thread-390.png`        | the phone strip with the Questions line                                  | 390×844  | light  | same           | open the thread                                      | the wait line                        | same               | same     |
| `ours-thread-sheet-390.png`  | the phone sheet: the card, rows, "Open in Questions"                     | 390×844  | light  | same           | press the strip line                                 | Questions card                       | same               | same     |

Pairs (ours and a real reference screenshot of the same screen):

1. `pair1-a.png` GitHub's pull request "Jump to conversation" panel (unresolved conversations, resolved conversations
   folded) — https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/commenting-on-a-pull-request
   `pair1-b.png` our Questions panel at 1280.
2. `pair2-a.png` Linear's project comment/activity panel beside a record (real Linear UI from
   https://linear.app/changelog, 2026-09-03 priority inbox shot) — `pair2-b.png` our thread Questions card at 1280.

Ours is `b` in pair 1 and `b` in pair 2; the reference cells are cropped from product documentation, so the council is told
to judge structure and density, not resolution. Phone cells have no reference pair and are scored on their own.

The prompt sent to each seat is `prompt.md`. Artifacts are kept here so the lead can run the council with them.
