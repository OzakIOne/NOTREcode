## Pair 1 — S1 vs REFERENCE A

- `S1`: layout 6, density 5, type 7, states 6, polish 6 → **ours 6/10; REFERENCE A 9/10**.
- Gaps to copy: (1) OPEN rows — reference packs avatar, author, “13 days ago”, a two-line excerpt and a file path into an ~80 px row; ours is a 14 px one-line question with the whole right half empty. (2) Group headers — reference folds “Resolved conversations (2)” to a single 44 px chevron row; ours prints ANSWERED and HISTORY fully expanded with 90 px dead space beneath. (3) Status — reference puts an amber “Outdated” pill at row right; ours relies on a 6 px dot and the word “Withdrawn” alone in HISTORY.
- Ship: reference A. It answers “what is this, who said it, where, is it stale” in one glance; ours answers only “what”.

## Pair 2 — S2 vs REFERENCE B

- `S2`: layout 6, density 6, type 6, states 6, polish 6 → **ours 6/10; REFERENCE B 9/10**.
- Gaps to copy: (1) Context rail rows — Linear leads each block with a 20 px avatar, name and “1 min ago”; our rows show only “Asked you” and no time, so four questions look anonymous. (2) Truncation/hierarchy — answered row dies at `…one more release.” …`; wrap to two lines and demote the quote to a tinted sub-block instead of a third dash line. (3) Affordance — Linear’s nested card gets property chips and a hover action row; our rail rows are inert text with no inline Answer or hover state.
- Ship: reference B. Ours reads as a status list, not a conversation.

## S3 — expanded open row

- **6/10**. Gaps: (1) “Answer” and “Skip” are visually identical white buttons — Answer must be filled primary, Skip a ghost/link; (2) “Open in thread” orphans onto a third row, left-aligned under Skip — move it to the row’s top-right meta line or drop it, it is the third copy of that control; (3) the ~56 px textarea has no helper line (“posts as a reply to this thread”) and no focused border state shown between questions.

## S4 — phone panel

- **6.5/10**. Text is not clipped and rows clear 44 px, but chips are ~32 px tall. Gaps: (1) filter chips wrap to three rows (~130 px of chrome) — collapse to one scrollable segmented row or a Filters sheet; (2) “All”/“Both”/“Open” and “Asked you”/“You asked” overlap — cut to four; (3) the density line “2 need you · 1 answered · 4 in all” collides with the tab header — move it under the title with 8 px separation.

## S5 — phone thread strip

- **6.5/10**. Gaps: (1) “2 question(s) wait for your answer” — fix pluralisation and add a preview (“Which mockup…?”); (2) the strip has no dismiss and no visible chevron affordance explained; (3) it sits flush on the composer top radius with 8 px clearance — increase to 12–16 px and add an amber left icon so it reads as an alert, not a toolbar.

## S6 — phone sheet

- **7/10**. Gaps: (1) no drag handle and the thread behind is not dimmed, so height reads as accidental; (2) the answered row truncates mid-commit (`commit 94…`) — clamp to two lines; (3) “Open in Questions” split button is narrow and its chevron menu is never shown — make it full-width, plain, no split.

## Confusing

- “Open in Questions” appears three times (rail, expanded row, sheet) with an unexplained split-button chevron.
- “Asked you · needs you” contradicts “2 question(s) wait for your answer” — who owes whom?
- Counts stated three ways: “OPEN 2 / ANSWERED 1 / HISTORY 1”, “2 need you · 1 answered · 4 in all”, “Questions · 1 answered of 4”.
- Filters “All” vs “Both”, “Asked you” vs “You asked” — indistinguishable.
- HISTORY row “Ship the new composer on Friday?” / “Withdrawn” — no actor or timestamp.
