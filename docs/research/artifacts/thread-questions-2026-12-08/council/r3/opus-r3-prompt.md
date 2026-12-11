# Opus seat, round 3 — prompt and images for the lead (r123-q2r3)

A visual council needs its Opus seat (helper rule 29). Start it as a DSH subagent on the Claude R route:

- provider `claude_work_9388d421aedf426ba60f5967e741c56b`, model `claude-opus-5-5`, read-only.
- Attach every image below, in this order (real files; links alone do not count).
- Save the answer verbatim as `seat-opus-r3.md` here, then record it:

```sh
bash /Users/astahmer/dev/maocode-threads/lead-tools/briefs/council-round.sh add \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/round-r3.json \
  claude-opus-5-5 claude \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/seat-opus-r3.md \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/pair1-a.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/ours-panel-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/pair2-a.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/ours-thread-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/ours-panel-answer-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/ours-panel-answered-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/ours-panel-direction-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/ours-panel-390.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/ours-thread-390.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/ours-thread-sheet-390.png \
```

Then `bash /Users/astahmer/dev/maocode-threads/lead-tools/briefs/council-round.sh median /Users/astahmer/dev/maocode-threads/agent-web-ux-r123-q2r3/docs/research/artifacts/thread-questions-2026-12-08/council/r3/round-r3.json`
prints the median (Flash ×2 and Sol are already recorded).

## Images, in order

1. `pair1-a.png` — REFERENCE A (GitHub), not ours
2. `ours-panel-1280.png` — OURS S1, the panel
3. `pair2-a.png` — REFERENCE B (Linear), not ours
4. `ours-thread-1280.png` — OURS S2, the thread card
5. `ours-panel-answer-1280.png` — OURS S3, the expanded row
6. `ours-panel-answered-1280.png` — OURS S4, the Answered tab
7. `ours-panel-direction-1280.png` — OURS S5, "You asked"
8. `ours-panel-390.png` — OURS S6, the phone panel
9. `ours-thread-390.png` — OURS S7, the phone strip
10. `ours-thread-sheet-390.png` — OURS S8, the phone sheet (first stop, 60%)

## Seat prompt (send verbatim)

# Visual council seat — round 3: Questions panel and thread Questions card (maocode, r123-q2r3)

Read-only seat. Judge what you see. No edits, no builds, no tests.

Round 2 scored this screen at a ~6.5 median (Opus 6.3, Sol ~6.9, Flash 6.4–7.4) against the same references. The bar is 8. This is the same fixture and flow after the round-2 changes, so score the current pixels, not a diff.

The images are attached in this exact order. Use the numbers.

| #   | File                            | What it is                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `pair1-a.png`                   | REFERENCE A (not ours): GitHub's pull-request "Jump to conversation" panel — unresolved review conversations, resolved ones folded to a counted row, a status pill. Cropped from GitHub docs, so judge structure, not resolution.                                                                                                                                          |
| 2   | `ours-panel-1280.png`           | OURS S1: the Questions panel at 1280×800, light. Tabs (Open / Answered / History) and a direction dropdown; a 720 px list lane with 48 px rows, the state in a fixed 110 px column, an "Open (4)" section header (chevron left, count beside the label) matching the "Answered (1)" / "History (1)" sections below it, and a "New since Mon" marker at the header's right. |
| 3   | `pair2-a.png`                   | REFERENCE B (not ours): Linear's activity/comments panel beside a project record. A screenshot of the real Linear UI.                                                                                                                                                                                                                                                      |
| 4   | `ours-thread-1280.png`          | OURS S2: the same thread at 1280×800 — the thread's Questions card. "3 questions wait" is its one accent; an age on every row; the person's own ask says "You asked" and the agent's questions carry no label; the answered row sits under a thin "Latest answer" rule with a quiet commit link (underlined on hover); "New since today" rides the title.                  |
| 5   | `ours-panel-answer-1280.png`    | OURS S3: an open row expanded — two choices above the typed-answer box, "Choose an option or type an answer" beside a disabled Answer, Skip on the same right-aligned line.                                                                                                                                                                                                |
| 6   | `ours-panel-answered-1280.png`  | OURS S4: the Answered tab — the answered row expanded, its answer, `commit 373bd54b` as a link, and the folded Open (4) / History (1) sections.                                                                                                                                                                                                                            |
| 7   | `ours-panel-direction-1280.png` | OURS S5: the same list with the direction filter on "You asked" — one ask row.                                                                                                                                                                                                                                                                                             |
| 8   | `ours-panel-390.png`            | OURS S6: the panel at 390×844, light.                                                                                                                                                                                                                                                                                                                                      |
| 9   | `ours-thread-390.png`           | OURS S7: the thread at 390×844 — the one-line context strip above the composer.                                                                                                                                                                                                                                                                                            |
| 10  | `ours-thread-sheet-390.png`     | OURS S8: the phone sheet the strip opens, first stop at 60% of the viewport with a drag handle; the Questions card and its rows.                                                                                                                                                                                                                                           |

For each pair (S1 vs image 1, S2 vs image 3), in this order:

1. Score each side /10 on layout, density, type, states and polish. One number per criterion per side, then the pair's overall score for each side.
2. Name the three biggest remaining gaps in ours, in concrete terms (row height, type scale, spacing, hierarchy, how settled items fold, how an answer is confirmed). Say if the round-2 treatment over-corrected anywhere.
3. Say which side you would ship, and why.
4. Note anything neither side does that a person coming back to a thread after days needs, and whether the "New since" markers give that person enough.

The fixture is one thread with four questions and one ask: two open questions (one with two choices), one answered (its reply "Behind a flag for one release." appears once, as a single chat message — a round-2 capture had it twice because the fixture sent it twice, not because the app repeated it), one withdrawn, and one workstream ask from the person. Score S3–S8 on their own, with no reference pair; score the phone cells on 44 px targets, whether any text is clipped, and a sheet that leaves the latest turn visible. The 11th capture (`ours-thread-sheet-tall-390.png`) shows the sheet's second stop, if it is attached.

Score ours as a product screen, not as a comparison of resolutions: the reference cells are cropped from their docs and differ in size.
