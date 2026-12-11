# Council round 2 — Questions panel / thread card (r116-q2fix)

Seats, all given the same 10 images (pixels, not descriptions): `gpt-6.2-sol` (codex exec, read-only),
`opencode-go-alex` (Flash), `opencode-go-mathias` (Flash). The Opus seat is added by the lead
(`r2/opus-r2-prompt.md` has its exact prompt and image list). Round 1 median was ~6.3.

## Per-capture scores (ours)

| Capture                                   | Sol | Flash alex | Flash mathias | Median | Round 1 |
| ----------------------------------------- | --- | ---------- | ------------- | ------ | ------- |
| S1 panel vs GitHub "Jump to conversation" | 6.9 | 6.4        | 6.4           | 6.4    | 6.4     |
| S2 thread card vs Linear activity panel   | 7.1 | 6.8        | 6.6           | 6.8    | 6.0     |
| S3 expanded open row                      | 7.0 | 7.7        | 6.3           | 7.0    | 6.0     |
| S4 Answered tab                           | 6.9 | 6.9        | 6.6           | 6.9    | 6.5     |
| S5 direction filter ("You asked")         | 7.2 | 7.0        | 6.2           | 7.0    | 6.5*    |
| S6 phone panel (390)                      | 7.6 | 7.2        | 6.5           | 7.2    | 6.5     |
| S7 phone thread strip (390)               | 7.7 | 7.4        | 6.9           | 7.4    | 7.0     |
| S8 phone sheet (390)                      | 6.4 | 6.9        | 5.9           | 6.4    | 6.5     |

\* Round 1 had no direction-filter capture; the closest phone-panel cell was 6.5. References, for the two pairs only:
GitHub 8.0–8.7, Linear 8.5–9.1 as scored by these seats.

## `council-round.sh median` (round-r2.json)

```
✓ opencode-go-mathias (opencode): no score
✓ opencode-go-alex (opencode): no score
✓ gpt-6.2-sol (codex): 2/10
✗ no Claude Opus seat answered: every visual council has one (helper rule 29)
NO MEDIAN: the round does not count
```

The round refuses until the Opus seat is recorded. `scoreOf` takes a seat's last `n/10` (Sol's phone-sheet visibility
cell here), so read the per-capture table above, not those three numbers.

## What round 2 confirms is fixed (all three seats, or two plus no dissent)

1. One status row at 390: Open / Answered / History tabs plus one direction dropdown fit one row; no chip wraps.
2. Rows: two lines, question then who asked · thread · relative time, a state at the right, no eyebrow and no dot.
3. Answered and History no longer take list space: they fold to counted lines at the end (GitHub's resolved pattern).
4. Expanded row: choices above the box, one right-aligned Answer (disabled until a choice, with its reason) and Skip;
   "Open in thread" is gone.
5. Thread card: one quiet card, the count as its only accent, no amber banner and no left rule, real plurals
   ("3 questions wait"), text wraps on word boundaries, and the commit is a real link.
6. The fixture shows both directions: the "You asked" row appears in Open and the direction filter demonstrates it.

## Remaining gaps all seats name (round-3 candidates, none in the round-1 fix list)

1. **The list lane and the row rhythm.** The panel spans ~950 px, so a question and its state read a pane apart; rows
   measure ~59–68 px, and the trailing empty canvas is large. Cap the list/rows near 880 px, aim 48–52 px, and bring a
   compact state token (or one identity mark) nearer the content.
2. **The folds read as footer links.** `Answered 2 >` and `History 1 >` push the count to the far right and look like
   muted navigation. Put each count beside its label, as a group header you can open; consider the count on the Open
   tab too, since only the settled tabs show one.
3. **The card under-defines its rows.** Every row repeats "Asked you"; the answered row reads as metadata and its blue
   commit link has more pull than the answer. Give the settled row a distinct "Answered" line with the answer, and keep
   the commit secondary; give the card a quiet boundary if it must read as a card next to Where and Work.
4. **The phone sheet still covers the conversation** (~80dvh) and some controls sit under 44 px (tabs/select ~39–42 px;
   sheet close ~38 px). A shorter sheet or an inline expansion would keep the latest turn visible.
5. **No since-last-looked baseline.** All seats note that a person returning after days cannot tell what changed: add a
   last-seen marker (or "new since" divider) beside the count.

S1 stayed at its round-1 median (6.4) and S8 dipped 0.1: the round-1 fixes raised density, states and confirmation
(S2 +0.8, S3 +1.0, S6 +0.7) but the quiet treatment over-corrected on scanning and card definition.
