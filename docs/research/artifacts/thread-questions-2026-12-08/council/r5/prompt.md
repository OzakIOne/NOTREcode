# Visual council seat — round 5: Questions panel and thread Questions card (maocode)

Read-only seat. Judge what you see. No edits, no builds, no tests, no commands. Open each image with the Read tool.

Round 4 scored this screen at a ~7.6 median against the same references. The bar is 8. Round 5 changes only what round 4's seats named: the accent dot now means only "new since you last looked", and a state word ("Needs you", amber) carries what waits on the person; the card header wraps instead of clipping "3 questions wait"; a linked commit reads as a muted meta line "→ 373bd54b"; the direction filter is the app's own select; phone controls were measured at ≥44 px tap areas (targets-390.json). Score the current pixels, not a diff.

| #   | File                                                                                                                          | What it is                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/pair1-a.png                   | REFERENCE A (not ours): GitHub's pull-request "Jump to conversation" panel. Cropped from GitHub docs: judge structure, not resolution.   |
| 2   | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-1280.png           | OURS S1: the Questions panel at 1280×800 — counted tabs, a direction select, rows with question, meta line (who · where · when · state). |
| 3   | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/pair2-a.png                   | REFERENCE B (not ours): Linear's activity/comments panel beside a project record.                                                        |
| 4   | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-thread-1280.png          | OURS S2: the thread's Questions card at 1280×800.                                                                                        |
| 5   | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-answer-1280.png    | OURS S3: an open row expanded — radio choices, typed answer, Answer/Skip.                                                                |
| 6   | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-answered-1280.png  | OURS S4: the Answered tab with its answer and commit meta line.                                                                          |
| 7   | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-direction-1280.png | OURS S5: the direction select opened.                                                                                                    |
| 8   | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-390.png            | OURS S6: the panel at 390×844.                                                                                                           |
| 9   | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-thread-390.png           | OURS S7: the thread at 390×844 — the context strip above the composer.                                                                   |
| 10  | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-thread-sheet-390.png     | OURS S8: the phone sheet the strip opens.                                                                                                |
| 11  | /home/astahmer/dev/agent-lead-q5/docs/research/artifacts/thread-questions-2026-12-08/council/r5/ours-panel-answer-390.png     | OURS S9: an expanded row on the phone.                                                                                                   |

For each pair (S1 vs 1, S2 vs 3): score each side /10 on layout, density, type, states and polish, then an overall per side; name the three biggest remaining gaps in ours in concrete terms; say which side you would ship and why. Score S3–S9 on their own (phone cells on 44 px targets, clipped text, a sheet that leaves the latest turn visible). Say whether a person coming back after days gets enough from the dots plus "New since <day>".

Score ours as a product screen, not a comparison of resolutions. Answer in at most 500 words, then end with exactly these lines, numbers only:

panel: N
card: N
phone: N
overall: N
