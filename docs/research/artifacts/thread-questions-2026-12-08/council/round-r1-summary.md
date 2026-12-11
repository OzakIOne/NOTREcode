# Council round 1 — Questions panel / thread card (r111-questions2)

Seats, all given the same 8 images (pixels, not descriptions): `gpt-6.2-sol` (codex exec, read-only),
`opencode-go-alex` (Flash), `opencode-go-mathias` (Flash). The Opus seat is added by the lead.

## Per-capture scores (ours)

| Capture                                             | Sol | Flash alex | Flash mathias | Median |
| --------------------------------------------------- | --- | ---------- | ------------- | ------ |
| S1 Questions panel vs GitHub "Jump to conversation" | 6.4 | 6.5        | 6             | 6.4    |
| S2 thread Questions card vs Linear activity panel   | 6.0 | 6.5        | 6             | 6.0    |
| S3 expanded open row                                | 6   | 6.5        | 6             | 6      |
| S4 phone panel (390)                                | 6   | 6.5        | 6.5           | 6.5    |
| S5 phone thread strip                               | 7   | 7          | 6.5           | 7      |
| S6 phone sheet                                      | 6   | 6.5        | 7             | 6.5    |

References, for the two pairs only: GitHub 9 / 9 / 8.5, Linear 9 / 9 / 8.7.

## `council-round.sh median` (round-r1.json)

```
✓ opencode-go-mathias (opencode): 7/10
✓ opencode-go-alex (opencode): 6.5/10
✓ gpt-6.2-sol (codex): 6/10
✗ no Claude Opus seat answered: every visual council has one (helper rule 29)
NO MEDIAN: the round does not count
```

The round refuses until the Opus seat is recorded. Note `round.ts` `scoreOf` takes a seat's **last** `n/10` (S6 here),
so those three numbers are the sheet score, not the pair score — read the per-capture table above.
Median of the three valid seats as the checker counts them: 6.5.

## Fixes at least two seats named, with source

1. Two unlabeled filter groups read as duplicates ("All"/"Both", "Asked you"/"You asked") — 3/3 seats.
   `plugins/agent-loop/src/ui/questions.ts:568-596` (status segments then direction segments, one flat row).
2. Phone filters: 32 px targets (`:174`) in a wrapped row that takes three lines (`:171`) — 3/3.
3. ANSWERED and HISTORY are always expanded; GitHub folds resolved conversations into a counted chevron row —
   3/3. `questions.ts:537`.
4. Panel rows show no asker or time; the eyebrow + dot replaces a right-aligned status pill — 3/3.
   `questions.ts:217-244` (row min-height 44, `rowHead`), `:205` group headers.
5. Answered preview truncates mid-token (`commit 94…`) in the rail and the sheet — 3/3.
   `apps/web/src/web/views/context-column-component.ts:502`, detail template `plugins/agent-loop/src/ui-metadata.ts:41`.
6. Counts stated three ways: "OPEN 2 / ANSWERED 1 / HISTORY 1", "2 need you · 1 answered · 4 in all"
   (`questions.ts:557`), "Questions · 1 answered of 4" (`ui-metadata.ts:39`) — 3/3.
7. Copy: "2 question(s) wait for your answer" — the template never pluralizes. `ui-metadata.ts:38`. 3/3.
8. "Open in thread" orphans on its own third row and repeats the footer action — 3/3. `questions.ts:500-506`.
9. `Answer` is not visually primary: `primary` only recolors border and ink, so it matches `Skip` plus the
   disabled opacity. 2/3. `questions.ts:304` (`primary`), `:301` (`aria-disabled`).
10. Rail rows can only navigate, never answer — 2/3. `ui-metadata.ts:40-45` (`open:` command only).

## Not bugs (checked against source)

- The footer chevron is the dock-placement chooser by design: `context-column-component.ts` `actionView`
  ("one that opens a panel has a chevron with the dock's places"). The seats read it as an unexplained split
  button: discoverability, not a defect.
- Sol's "1 answered of 4 but only three rows are visible": unconfirmed. `rowsShown = 8`
  (`context-column-component.ts:523`) and a "N more" line exists (`:654`), so it is not the cap; the card query
  omits `status` (`ui-metadata.ts:36`) while the panel defaults to `all` (`questions.ts:38`) — worth a check,
  not a claim.
