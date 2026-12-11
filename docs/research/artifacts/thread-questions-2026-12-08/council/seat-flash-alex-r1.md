## Pair 1 — S1 vs REFERENCE A

- `S1` — layout 7, density 5, type 6, states 7, polish 6. Overall **ours 6.5 / reference 9**.
- Gaps: (1) **Row rhythm, OPEN/ANSWERED list** — reference packs title 13 px semibold + 12 px muted meta + 12 px snippet into ~78 px; ours floats a 13 px title ~18 px above a same-weight "Asked you · needs you" eyebrow, giving ~55 px of visual air per row for half the info. Tighten to 44 px two-line rows. (2) **Status cell** — reference right-aligns state as a bordered pill ("Outdated") so the column scans; ours buries state in amber dot + "needs you" inline text. Put one state pill per row, far right. (3) **Settled folds** — reference collapses answered work to one chevron row "Resolved conversations (2)"; ours expands ANSWERED and HISTORY into full rows with a quoted answer and "Withdrawn". Collapse both into counted, collapsed groups; keep list space for open items only.
- Ship: **ours** — the four-question lifecycle and inline answer are the actual job; the reference would ship because it is denser. Keep ours' model, take the reference's row metrics.

## Pair 2 — S2 vs REFERENCE B

- `S2` — layout 7, density 6, type 6.5, states 6.5, polish 6.5. Overall **ours 6.5 / reference 9**.
- Gaps: (1) **Amber callout, Context rail top** — 290 px rail can't afford a full-width alert that repeats "2 need you" already in the tab and header; replace with a single 12 px count line. (2) **Question tree rows** — Linear nests the artifact in a bordered card with property chips and an action row; ours is a bare hairline tree with no per-row Answer/Skip, so the rail can only navigate, never resolve. (3) **Answered-row truncation** — `commit 94…` cuts mid-token; wrap to a second line or reduce to a chip, as Linear does with its chip row.
- Ship: **ours**, because it answers a question Linear never asks; but the rail must be able to _act_, not just point.

## S3 — expanded open row

- **6.5/10.** Gaps: **"Open in thread" button** sits alone under Answer/Skip forming a three-button stack — make it a right-aligned text link on the question's meta line. **Answer vs Skip** — Answer reads disabled, Skip reads primary; invert or fill Answer. **Form block** — the textarea spans full width with no indent, so it reads as belonging to both OPEN rows; indent to the question text and dim the sibling.

## S4 — phone panel

- **6.5/10.** 44 px: filter chips ~32 px and the tab's "×" ~20 px — fail. No clipped text except the tab count overlapping. Gaps: **filter chips** — three wrapped rows (All/Open, Answered/History/Both, Asked you); make one 44 px scroll row plus an overflow sheet. **"All" / "Both"** — unresolved duplication, worse at this width. **Summary line** — "2 need you · 1 answered · 4 in all" is 11 px grey and clipped by the tab strip.

## S5 — phone thread strip

- **7/10.** Gaps: **strip ⇄ composer gap** — zero, so the amber border nearly touches the input's focus ring. **Chevron** — ~13 px, unlabeled, under 44 px. **Content** — names no question; show the next question's title plus "Answer", not just a count.

## S6 — phone sheet

- **6.5/10.** Gaps: **duplicated callout** — "2 question(s) wait for your answer" appears in the strip _and_ the sheet body; drop one. **Answered row** — permanently truncated "commit 94…" with no expand affordance. **No answer action** — the sheet only offers "Open in Questions", so it can't do the thing it was opened for.

## Confusing

- Chips "All" vs "Both" — differing by nothing I can see.
- "Asked you" is both a filter chip and a per-row eyebrow, next to "You asked" — direction vs ownership is unreadable.
- Same object is called "Questions check" (tab and breadcrumb), "Questions che…" (thread list), "Questions" (panel) and "Open in Questions".
- "Scratch reply 1: the scripted model answered without spending a token." / "Answered on mac-1.home · scripted/default" — I cannot tell whether a human or the agent answered.
- "2 question(s) wait for your answer" — the parenthetical plural is unpolished and appears three times on one screen.
