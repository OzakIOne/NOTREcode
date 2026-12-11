# Opus seat, round 2 — prompt and images for the lead (r116-q2fix)

A visual council needs its Opus seat (helper rule 29). Start it as a DSH subagent on the Claude R route:

- provider `claude_work_9388d421aedf426ba60f5967e741c56b`, model `claude-opus-5-5`, read-only.
- Attach every image below, in this order (real files; links alone do not count).
- Save the answer verbatim as `seat-opus-r2.md` here, then record it:

```sh
bash /Users/astahmer/dev/maocode-threads/lead-tools/briefs/council-round.sh add \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/round-r2.json \
  claude-opus-5-5 claude \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/seat-opus-r2.md \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/pair1-a.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/pair2-a.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-thread-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-answer-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-answered-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-direction-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-390.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-thread-390.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-thread-sheet-390.png
```

Then `bash .../council-round.sh median .../r2/round-r2.json` prints the median (Flash ×2 and Sol are already recorded).

## Images, in order

1. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/pair1-a.png` — REFERENCE A (GitHub), not ours
2. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-1280.png` — OURS S1, the panel
3. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/pair2-a.png` — REFERENCE B (Linear), not ours
4. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-thread-1280.png` — OURS S2, the thread card
5. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-answer-1280.png` — OURS S3, the expanded row
6. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-answered-1280.png` — OURS S4, the Answered tab
7. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-direction-1280.png` — OURS S5, "You asked"
8. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-panel-390.png` — OURS S6, the phone panel
9. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-thread-390.png` — OURS S7, the phone strip
10. `/Users/astahmer/dev/maocode-threads/agent-web-ux-r116-q2fix/docs/research/artifacts/thread-questions-2026-12-08/council/r2/ours-thread-sheet-390.png` — OURS S8, the phone sheet

## Seat prompt (send verbatim)

# Visual council seat — round 2: Questions panel and thread Questions card (maocode, r116-q2fix)

Read-only seat. Judge what you see. No edits, no builds, no tests.

Round 1 scored this screen ~6.3 median (Opus 5.5, Sol 6, Flash 6.5 / 7) against the same references, and the bar is 8. This is the same fixture and flow after the round-1 fixes, so score the current pixels, not a diff.

The images are attached in this exact order. Use the numbers.

| #   | File                            | What it is                                                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `pair1-a.png`                   | REFERENCE A (not ours): GitHub's pull-request "Jump to conversation" panel — unresolved review conversations, resolved ones folded to a counted row, a status pill. Cropped from GitHub docs, so judge structure, not resolution.                                                                                                    |
| 2   | `ours-panel-1280.png`           | OURS S1: the Questions panel at 1280×800, light. Three status tabs (Open / Answered / History), one direction dropdown (Everyone / Asked you / You asked), search in the header, two-line rows (question, then who asked · thread · age) with a state at the right; the settled groups fold to counted lines at the end of the list. |
| 3   | `pair2-a.png`                   | REFERENCE B (not ours): Linear's activity/comments panel beside a project record. A screenshot of the real Linear UI.                                                                                                                                                                                                                |
| 4   | `ours-thread-1280.png`          | OURS S2: the same thread at 1280×800 — the thread's Questions context card at rank 340: one quiet card, "3 questions wait" as its only accent, three open rows and the newest answer, the commit as a link.                                                                                                                          |
| 5   | `ours-panel-answer-1280.png`    | OURS S3: an open row expanded — two choices above the typed-answer box, "Choose an option or type an answer" beside a disabled Answer, Skip on the same right-aligned line.                                                                                                                                                          |
| 6   | `ours-panel-answered-1280.png`  | OURS S4: the Answered tab — the answered row, its answer, `commit e4ac7464` as a link, and folded Open (4) / History (1) rows.                                                                                                                                                                                                       |
| 7   | `ours-panel-direction-1280.png` | OURS S5: the same list with the direction filter on "You asked" — one ask row.                                                                                                                                                                                                                                                       |
| 8   | `ours-panel-390.png`            | OURS S6: the panel at 390×844, light.                                                                                                                                                                                                                                                                                                |
| 9   | `ours-thread-390.png`           | OURS S7: the thread at 390×844 — the one-line context strip above the composer.                                                                                                                                                                                                                                                      |
| 10  | `ours-thread-sheet-390.png`     | OURS S8: the phone sheet the strip opens — the Questions card, its rows and the commit link.                                                                                                                                                                                                                                         |

For each pair (S1 vs image 1, S2 vs image 3), in this order:

1. Score each side /10 on layout, density, type, states and polish. One number per criterion per side, then the pair's overall score for each side.
2. Name the three biggest remaining gaps in ours, in concrete terms (row height, type scale, spacing, hierarchy, how settled items fold, how an answer is confirmed). Say if a round-1 fix over-corrected.
3. Say which side you would ship, and why.
4. Note anything neither side does that a person coming back to a thread after days needs.

Score S3–S8 on their own, with no reference pair, and score the phone cells on 44 px targets, no clipped text and a sheet that does not cover the conversation.

Score ours as a product screen, not as a comparison of resolutions: the reference cells are cropped from their docs and differ in size.
