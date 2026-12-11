[0m

> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-1280.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/pair1-a.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/pair2-a.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-thread-1280.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-answer-1280.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-direction-1280.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-answered-1280.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-390.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-thread-390.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-thread-sheet-390.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-answer-390.png
> build · deepseek-v4.1-flash
> OUGABOUGA. Judging pixels, not diff.

**Pair 1 — S1 vs GitHub "Jump to conversation"**

- GitHub A: layout 8, density 9, type 7, states 9 (unresolved/outdated/resolved, right-edge pill), polish 8 → **8**
- Ours S1: layout 6, density 5, type 7, states 7, polish 7 → **6.5**

1. Groups exist there ("Unresolved (2)", resolved collapsed); ours is a flat list with no grouping.
2. Search box floats alone on its own toolbar row, 500 px from the tabs.
3. "Questions" appears three times (tab, page title, sidebar) and the content column hugs the left of a 1280 page at ~55 % empty.
4. Row status is inline text where all values are identical — GitHub puts a differentiator pill at the row's right edge.
   Ship: ours (a popover cannot host inline answering), but only after adopting GitHub's grouped headers with counts and a right-aligned per-row status. As pixels alone, A wins.

**Pair 2 — S2 vs Linear panel**

- Linear B: 9 / 9 / 9 / 9 / 10 → **9**
- Ours S2: 7 / 7 / 7 / 7 / 7 → **7**

1. Three identical "Needs you" lines, so the state word cannot rank anything; Linear differentiates by author, avatar and time.
2. No surface: the card has no border or fill, so "Questions" and "Latest answer" float inside the Context rail instead of reading as a card.
3. Question text has the same weight as its meta and "Needs you" orphans onto a third line — the ask should dominate, meta collapse to one quiet line.
   Ship: Linear. Its containment, identity and inline entity card are exactly what ours lacks; ours only wins on the quiet "→ 373bd54b" line.

**On their own**

- S3 expanded 7.5 — correct radio-first flow, disabled Answer; expanded block has no left rule tying it to its row.
- S4 answered 7 — no resolved affordance (no check, no muted stamp), and two different "→" arrows on adjacent lines (quote vs commit) read as the same symbol.
- S5 select 7 — "Asked you" / "You asked" are one glance apart; "Everyone" names an audience, not a direction.
- S6 phone panel 8 — controls stack cleanly, ≥44 px holds, no clipped text.
- S7 phone strip 8.5 — one line, above the composer, latest turn untouched. Best of set.
- S8 sheet 8 — leaves the turn visible (good); but "Needs you" repeats three times and eats the sheet's height.
- S9 phone answer 7.5 — targets fine; same missing row tie, Skip should be left of a primary-colored Answer.

**Returning after days?** No. Dots plus "New since Mon/today" say _something_ is new, never _how many_ or _what_ — an answer that landed while away looks like an open question until you switch tabs, and every open row screams "Needs you" equally. It needs "3 new · 1 answered" and a per-row changed marker.

panel: 6.5
card: 7
phone: 8
overall: 7.4
