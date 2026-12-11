[0m

> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/pair1-a.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/ours-panel-1280.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/pair2-a.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/ours-thread-1280.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/ours-panel-answer-1280.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/ours-panel-answered-1280.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/ours-panel-direction-1280.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/ours-panel-390.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/ours-thread-390.png
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/ours-thread-sheet-390.png
> build · deepseek-v4.1-flash
> [0m→ [0mRead docs/research/artifacts/thread-questions-2026-12-08/council/r6/ours-panel-answer-390.png
> build · deepseek-v4.1-flash
> OUGABOUGA

**Pair 1 — GitHub panel (ref) vs S1**

GitHub 8·9·7·9·7 → **8**. Actor + avatar, time, body ellipsis, file, one state chip; group header once, not per row.
Ours 7·6·7·6·7 → **7**.

1. Meta "web-dev · 1m" names a place, not an asker; no avatar, no snippet. Can't see who asks, from where.
2. Card repeats "Needs you" on all three rows; panel omits it. Same list, two grammars.
3. "Needs you (3)" holds one row: "1 new since today" splits mid-group and files two still-open rows under "Earlier". Count and placement contradict. In S4 the same divider dangles with nothing above it.
   Ship: GitHub's row anatomy on ours.

**Pair 2 — Linear (ref) vs S2**

Linear 9·8·9·8·9 → **9**. Actor first, relative time, muted system line, artifact card, composer pinned.
Ours 7·6·7·6·7 → **7**.

1. 292 px rail, no actor on any row; "Needs you ×3" is the loudest text in the card.
2. Answer quote has no answerer; "commit 373bd54b" too faint to read as provenance.
3. "Open in Questions" is a 148 px orphan chip, left-aligned under a full-width list.
   Ship: ours, only after transplanting Linear's actor/time/artifact hierarchy.

**Own screens**

1. S3 **7** — radio rows 32 px, Answer quiet-disabled reads right; Skip sits at equal weight with no stated consequence; empty textarea invites typing while Answer stays off; 30 px gaps loose.
2. S4 **7** — "who answered · when" and commit label land; "web-dev" printed twice; dangling divider; Answered vs History (both 1) unexplained; no dot here while the card dots the same answer.
3. S5 **7** — menu right-anchored, check on Everyone, 110 px wide, no keyboard hint.
4. S6 **7** — tabs 40 px (under 44), segmented row tight at 390; search burns a whole row; list rows ≥44, nothing clipped.
5. S7 **7** — strip above composer, latest turn visible: the ask is met; no new count, unlike the card.
6. S8 **7** — sheet leaves the last turn visible, good; "Needs you ×3" again; bottom action clipped at the screen edge, cut mid-control.
7. S9 **7** — radios 49 px, Answer/Skip 42 px (under 44); choices still undescribed.

**Dots + "New since <day>"**

Mechanism is right — one dot on truly new rows, real day divider. Trust fails: the divider misfiles rows and card/Answered disagree on the dot, so someone back after days reads two open questions as old. Fix grouping before adding signal.

panel: 7
card: 7
phone: 7
overall: 7
