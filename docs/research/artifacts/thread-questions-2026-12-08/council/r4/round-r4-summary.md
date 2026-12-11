# Council round 4 — Questions panel / thread card (r130-q2r4)

Seats: `gpt-6.2-sol` (codex exec, read-only), `opencode-go-alex` (Flash), `opencode-go-mathias` (Flash), all given the
same 10 images as pixels. The Opus seat is added by the lead (`r4/opus-r4-prompt.md` has its exact prompt and image
list); until it is recorded, `council-round.sh median` refuses the round, as in rounds 2 and 3.

Round 3's per-capture median was ~7.2. Round 4's is ~7.6, with the phone sheet the closest cell to the bar.

## Per-capture scores (ours)

| Capture                                   | Sol | Flash alex | Flash mathias | Median | Round 3 | Δ    |
| ----------------------------------------- | --- | ---------- | ------------- | ------ | ------- | ---- |
| S1 panel vs GitHub "Jump to conversation" | 7.6 | 7.4        | 7.6           | 7.6    | 7.2     | +0.4 |
| S2 thread card vs Linear activity panel   | 7.7 | 7.3        | 7.4           | 7.4    | 7.1     | +0.3 |
| S3 expanded open row                      | 7.8 | 7.2        | 7.6           | 7.6    | 7.5     | +0.1 |
| S4 Answered tab                           | 7.6 | 7.3        | 7.7           | 7.6    | 7.4     | +0.2 |
| S5 direction filter ("You asked")         | 7.7 | 7.1        | 7.7           | 7.7    | 7.2     | +0.5 |
| S6 phone panel (390)                      | 7.8 | 6.9        | 7.5           | 7.5    | 7.2     | +0.3 |
| S7 phone thread strip (390)               | 8.0 | 7.2        | 7.6           | 7.6    | 7.6     | 0.0  |
| S8 phone sheet (390)                      | 8.0 | 7.1        | 7.8           | 7.8    | 7.0     | +0.8 |

References: GitHub 8.3–8.4 and Linear 8.6–9.1 as scored by these seats.

## What round 4 confirms landed

1. **The phone sheet no longer hides the latest turn.** All three seats call it out: "the latest bubble and timestamp stay
   visible" (Sol), "clearly leaves `Behind a flag for one release.` visible above it" (Mathias). S8 is the round's best
   cell at 7.8.
2. **Choices read as choices.** Radio rows and a disabled Answer are understood; Sol 7.8 on S3. Both Flash seats note they
   cannot credit the selected/hover state because the capture shows none.
3. **Freshness is per row now.** The dots and the muted day text are seen as new work, not as decoration; the tall stop
   still covers the conversation by design.
4. **Phone titles no longer truncate.** All three seats: no clipped question text at 390.

## Remaining gaps all seats name (round-5 candidates)

1. **New-work semantics are not reliable enough** (all three, and the clearest verdict): the same bright dot marks a
   question waiting on you and your own ask, and `New since <day>` still floats above the list. Sol calls round 3's
   over-correction "four equally bright dots give your own ask the same urgency"; Mathias calls the muted date "almost
   invisible". A distinct treatment for "needs you" versus "changed" would answer the days-later returner.
2. **The card header clips** (Sol): `3 questions wait` truncates in the 320 px pane because `New since today` shares the
   line. Mathias: the muted date became too quiet; the card lost its return target.
3. **Phone targets read under 44 px** (both Flash): tabs, search and the direction dropdown measure ~38 px, and the sheet's
   close and footer controls are small. Sol measures ≥ 44 px on the same captures; this needs a measurement on the real
   DOM rather than a judgement from stills.
4. **The answered result is too quiet** (Sol, Mathias, and Alex): the answer and commit link read as metadata; the result
   could carry more weight without a second accent.
5. **Counted tabs read as totals** (Mathias on S5): scoped counts `Open (1)` are coherent but easy to misread; Sol notes
   the same on the direction filter.
