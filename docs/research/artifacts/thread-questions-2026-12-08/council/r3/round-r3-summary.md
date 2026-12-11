# Council round 3 — Questions panel / thread card (r123-q2r3)

Seats, all given the same 10 images (pixels, not descriptions): `gpt-6.2-sol` (codex exec, read-only),
`opencode-go-alex` (Flash), `opencode-go-mathias` (Flash). The Opus seat is added by the lead
(`r3/opus-r3-prompt.md` has its exact prompt and image list); until it is recorded, `council-round.sh median` refuses the
round, as it did in round 2.

Round 2 median was ~6.5. Round 3's per-capture median is ~7.2.

## Per-capture scores (ours)

| Capture                                   | Sol | Flash alex | Flash mathias | Median | Round 2 | Δ    |
| ----------------------------------------- | --- | ---------- | ------------- | ------ | ------- | ---- |
| S1 panel vs GitHub "Jump to conversation" | 7.2 | 7.2        | 7.3           | 7.2    | 6.4     | +0.8 |
| S2 thread card vs Linear activity panel   | 7.1 | 7.1        | 7.5           | 7.1    | 6.8     | +0.3 |
| S3 expanded open row                      | 7.2 | 7.5        | 7.6           | 7.5    | 7.0     | +0.5 |
| S4 Answered tab                           | 7.3 | 7.6        | 7.4           | 7.4    | 6.9     | +0.5 |
| S5 direction filter ("You asked")         | 7.2 | 7.2        | 7.2           | 7.2    | 7.0     | +0.2 |
| S6 phone panel (390)                      | 7.2 | 6.4        | 7.2           | 7.2    | 7.2     | 0.0  |
| S7 phone thread strip (390)               | 7.8 | 7.0        | 7.6           | 7.6    | 7.4     | +0.2 |
| S8 phone sheet (390)                      | 7.0 | 6.5        | 7.3           | 7.0    | 6.4     | +0.6 |

References, for the two pairs only: GitHub 8.3–8.5 and Linear 8.5–8.7 as scored by these seats.

## What round 3 confirms landed

1. The 720 px lane with 48 px rows and the fixed 110 px state column is in place, and the toolbar now starts on the same
   lane as the list (Sol had flagged the 311 vs 431 px offset in the first pass; the seats' final images have them aligned).
2. `Open (4)` / `Answered (1)` / `History (1)` read as one family of sections: chevron left, count beside the label.
   Mathias: "the section header at last reads like the fold"; Sol still calls the tabs and the sections a duplicate control.
3. The card: only the person's own ask says "You asked"; every row has an age; the answered row sits under a
   "Latest answer" rule; the commit link is quiet until hover; `New today` rides the title without squeezing the count.
4. The sheet's first stop is 60% of the viewport (measured 506 of 844), with a 44 px drag handle to 92% and a 44 px close.
   The direction dropdown is 16 px text in a 44 px control; choice cards are 40 px (44 on a phone).
5. The duplicate reply is gone: the fixture sends "Behind a flag for one release." once, and the capture shows one chat
   message. Answering a question still posts nothing; `questions-answer-authority` now asserts it.

## Remaining gaps all seats name (round-4 candidates)

1. **The sheet still covers the latest turn** (all three, S8 7.0). At 60% it exposes history, not the reply just posted;
   a docked tray that resizes the timeline, or a sheet that scrolls the conversation to keep the newest bubble above it,
   would pass the check.
2. **The choice rows do not read as choices** (all three, S3). They look like outlined fields; a radio/check affordance
   and a fuller disabled Answer would explain the one-of-two decision.
3. **The state column is detached from the prompt** (Sol, Mathias): 110 px held at the lane's right edge is a long eye
   travel. The round-2 ask was a fixed column; a status within the row's text block would close it.
4. **Freshness is only at section level** (Sol, both Flash). `New since Mon` / `New today` says a day, not which rows;
   a per-row new dot or a real `new since` divider would answer the returning-person question.
5. **Tabs and section headers describe the same three groups** (Sol). One set of state controls with a stable section
   order would stop `Open` from moving under `Answered` in the Answered tab.
6. **Phone titles truncate** (S6 7.2/6.4): "Which mockup…", "Show the last answer…". Two-line rows or a narrower state
   column would show them whole.

The Opus seat is not recorded yet; `council-round.sh median` prints `NO MEDIAN` until it is. Scores above are the
per-capture medians of the three recorded seats.
