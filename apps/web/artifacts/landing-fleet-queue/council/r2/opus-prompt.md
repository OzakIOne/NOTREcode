# Opus seat prompt — Fleet landing queue panel, round 2 (for the lead)

Run this as a read-only DSH subagent on the Claude route (`claude-work-a`, model
`claude-opus-5-5`). Attach the images below as real pictures (they are local files, not links). The seat answers only;
it edits nothing. Send its answer back verbatim under `council/r2/out-opus.md`.

---

You are a visual design reviewer. Judge the attached screenshots of one panel in a coding-agent web app and score it.
Answer only; do not edit any file.

**The screen.** A coding-agent harness (notrecode) has a web panel, **Fleet landing queue**. It reads a team lead's landing
queue from two plain files and shows what runs now, what waits its turn, and what the last attempts did. It is one panel
inside an app shell, not a whole page.

**The images** (all under
`<workspace>/apps/web/artifacts/landing-fleet-queue/`):

1. `landing-fleet-queue-1280.png` — desktop 1280×800, top of the panel.
2. `landing-fleet-queue-390.png` — phone 390×844, same state.
3. `landing-fleet-queue-refused-1280.png` — desktop, the same panel scrolled to its verdicts with one refusal opened.
4. `landing-fleet-queue-refused-390.png` — phone, same.
5. `reference-github-merge-queue-view.png` — GitHub's own merge queue view, the density and layout reference.

`l-r124-*` are landing branches; `l-r124-alpha` and `l-r124-beta` are running on lanes 1 and 2, the 20 lines under
`Queued` are waiting, and `Recent` holds four settled verdicts (two pushed, two refused).

**What round 1 asked for** (judge whether it holds up in the pixels):

1. A refused row shows its first failing check inline (gate and first red, one line, truncated; the full text when the
   row is opened), not a bare "Why" button over blank space.
2. Every row carries its lane and host when it has one, and exactly one right-hand verdict column (`Landing`,
   `Queued #n`, `Pushed <sha>`, `Refused`) with clear weight. Order: running lanes, then queued in order, then recent
   verdicts — a refusal never sits above `Queued #2`.
3. All helper copy removed (intro paragraph, "The lane gating this batch…", "Popped top first…"). Rows as dense as
   GitHub's merge queue. Refresh beside the title, 44 px on a phone. A correct header count.
4. A realistic fixture: ~20 queued lines, both lanes running, pushed and refused verdicts in history, one expanded
   refusal.

**Answer with:**

1. One score from 1 to 10 for the panel as a product surface (below 8 is not ready). No range.
2. The three things that work best, briefly.
3. Up to three problems that still block an 8, ranked by impact. For each: where on the screen it is, what is wrong,
   and what a good version does instead. Be concrete about what you can see (alignment, density, weight, truncation,
   wrapping, contrast, phone behaviour). Polish only — no rewrite, no new features.
4. Which round-1 items do not hold up in these screenshots, if any, and why.
5. Anything that looks broken: overlap, clipped text, horizontal overflow, a control with no accessible name, a row
   that reads twice.

Judge the pixels, not the intent. Say "not visible" instead of guessing.
