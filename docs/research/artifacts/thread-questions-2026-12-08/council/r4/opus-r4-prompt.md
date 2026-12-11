# Opus seat, round 4 — prompt and images for the lead (r130-q2r4)

A visual council needs its Opus seat (helper rule 29). Start it as a DSH subagent on the Claude R route:

- provider `claude_work_9388d421aedf426ba60f5967e741c56b`, model `claude-opus-5-5`, read-only.
- Attach every image below, in this order (real files; links alone do not count).
- Save the answer verbatim as `seat-opus-r4.md` here, then record it:

```sh
bash /Users/astahmer/dev/maocode-threads/lead-tools/briefs/council-round.sh add \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/round-r4.json \
  claude-opus-5-5 claude \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/seat-opus-r4.md \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/pair1-a.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/ours-panel-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/pair2-a.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/ours-thread-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/ours-panel-answer-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/ours-panel-answered-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/ours-panel-direction-1280.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/ours-panel-390.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/ours-thread-390.png \
  /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/ours-thread-sheet-390.png \
```

Then `bash /Users/astahmer/dev/maocode-threads/lead-tools/briefs/council-round.sh median /Users/astahmer/dev/maocode-threads/agent-web-ux-r130-q2r4/docs/research/artifacts/thread-questions-2026-12-08/council/r4/round-r4.json`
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

# Visual council seat — round 4: Questions panel and thread Questions card (maocode, r130-q2r4)

Read-only seat. Judge what you see. No edits, no builds, no tests.

Round 3 scored this screen at a ~7.3 median (Opus 7.2 on the panel, 7.6 on the card) against the same references. The bar is 8. This round changes only what round 3's seats named: choices as radio rows, a per-row "new since" dot, one state word in both places, the state beside the title, and a sheet that keeps the latest turn visible. Score the current pixels, not a diff.

The images are attached in this exact order. Use the numbers.

| #   | File                            | What it is                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `pair1-a.png`                   | REFERENCE A (not ours): GitHub's pull-request "Jump to conversation" panel — unresolved review conversations, resolved ones folded to a counted row, a status pill. Cropped from GitHub docs, so judge structure, not resolution.                                                                                                                                                                                        |
| 2   | `ours-panel-1280.png`           | OURS S1: the Questions panel at 1280×800, light. Counted tabs (Open (4) / Answered (1) / History (1)) as the one control, a direction dropdown, one 720 px lane with 48 px rows. Each row: a 6 px accent dot when it changed since this device last looked, the question, then one meta line (who · where · when · state) so the state sits beside the title, and a "New since Mon" line above the list.                 |
| 3   | `pair2-a.png`                   | REFERENCE B (not ours): Linear's activity/comments panel beside a project record. A screenshot of the real Linear UI.                                                                                                                                                                                                                                                                                                    |
| 4   | `ours-thread-1280.png`          | OURS S2: the same thread at 1280×800 — the thread's Questions card. "3 questions wait" is its one accent; an age on every row; a per-row dot on what changed since this viewer last read; the person's own ask says "You asked" and reads "You asked · Open", the same word the panel uses; the answered row sits under a thin "Latest answer" rule with a quiet commit link; "New since today" is muted, not link blue. |
| 5   | `ours-panel-answer-1280.png`    | OURS S3: an open row expanded — two radio rows with a ring dot and a hover fill (accent border when picked), the typed-answer box, Answer disabled until one is chosen, Skip on the same right-aligned line, no helper sentence.                                                                                                                                                                                         |
| 6   | `ours-panel-answered-1280.png`  | OURS S4: the Answered tab — the answered row expanded, its answer, `commit 373bd54b` as a quiet link (underlined on hover), no folded sections under the tabs.                                                                                                                                                                                                                                                           |
| 7   | `ours-panel-direction-1280.png` | OURS S5: the same list with the direction filter on "You asked" — one ask row, its state "Open" and its age.                                                                                                                                                                                                                                                                                                             |
| 8   | `ours-panel-390.png`            | OURS S6: the panel at 390×844, light. Counted tabs on one line, the direction dropdown below them; titles wrap instead of truncating.                                                                                                                                                                                                                                                                                    |
| 9   | `ours-thread-390.png`           | OURS S7: the thread at 390×844 — the one-line context strip above the composer.                                                                                                                                                                                                                                                                                                                                          |
| 10  | `ours-thread-sheet-390.png`     | OURS S8: the phone sheet the strip opens at its first stop; the timeline reserves the tray's height, so the newest turn ("Behind a flag for one release.") stays visible above it.                                                                                                                                                                                                                                       |

For each pair (S1 vs image 1, S2 vs image 3), in this order:

1. Score each side /10 on layout, density, type, states and polish. One number per criterion per side, then the pair's overall score for each side.
2. Name the three biggest remaining gaps in ours, in concrete terms (row height, type scale, spacing, hierarchy, how a choice reads, how new work is marked). Say if round 3's treatment over-corrected anywhere.
3. Say which side you would ship, and why.
4. Note anything neither side does that a person coming back to a thread after days needs, and whether the per-row dots plus "New since <day>" give that person enough.

The fixture is one thread with four questions and one ask: three open questions (one with two choices), one answered (its reply "Behind a flag for one release." appears once, as a single chat message), one withdrawn, and one workstream ask from the person. Score S3–S8 on their own, with no reference pair; score the phone cells on 44 px targets, whether any text is clipped, and a sheet that leaves the latest turn visible. The 11th capture (`ours-thread-sheet-tall-390.png`) shows the sheet's second stop, if it is attached.

Score ours as a product screen, not as a comparison of resolutions: the reference cells are cropped from their docs and differ in size.
