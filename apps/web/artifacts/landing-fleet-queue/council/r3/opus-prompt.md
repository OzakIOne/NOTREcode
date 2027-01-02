# Opus seat prompt — Fleet landing queue panel, round 3 (for the lead)

Run this as a read-only DSH subagent on the Claude route (`claude-work-a`, model
`claude-opus-5-5`). Attach the images below as real pictures (they are local files, not links). The seat answers only;
it edits nothing. Send its answer back verbatim under `council/r3/out-opus.md`.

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
`Queued` are waiting, and `Recent` holds four settled verdicts (two pushed, two refused). A refused row's first failing
check is one line on the row and the whole failing test when the row is opened.

**Round 2 scores and the fixes round 3 made.** Round 2: Opus 8/7/7/6 (panel 7), Flash lena 8, Flash ada 8, Sol 7 →
median 7.5; Opus said do not ship. Round 3 answers your three notes and the two Flash notes:

1. **Phone horizontal overflow (your blocking note).** The `Recent` card no longer shifts left, `Refused ›` keeps the
   card's own right inset and no line forces the width: the row text cell and the check cell take `min-width: 0` and
   border-box, every chip truncates with an ellipsis, and the check line moved into the row head so it sits 4 px under
   the metadata line. A live probe measures `document.scrollWidth` = `innerWidth` = 390 and the list's `scrollWidth` =
   `clientWidth` = 364 at 390 px, closed and opened.
2. **Verdict weight and glyph.** Refused is a red x-circle (never the clock), pushed a green check, and every label keeps
   one weight; only the sha is muted mono.
3. **Metadata line.** One `·` between the timestamp chip and the lane chip, the timestamp never wraps inside itself
   (chips wrap only between them), and the first-red line is 4 px under the metadata. On a phone the lane chip shows
   `lane n` only and the host name is hidden, so a row keeps two lines instead of three; a desktop shows `lane n · host`.

**What round 2 asked for** (judge whether the fixes hold up in the pixels):

1. No horizontal overflow at 390, no card shift, no blank gap under a refused row.
2. Refused = red x-circle, pushed = green check, one label weight, sha muted mono only.
3. `·` between timestamp and lane, nowrap chips, 4 px to the first-red line.
4. A dense row list (as dense as GitHub's merge queue), one right-hand verdict column, the header count at 22, Refresh
   44 px on a phone, an inline first-red line that opens whole.

**Answer with:**

1. One score from 1 to 10 for the panel as a product surface (below 8 is not ready). No range.
2. The three things that work best, briefly.
3. Up to three problems that still block an 8, ranked by impact. For each: where on the screen it is, what is wrong,
   and what a good version does instead. Be concrete about what you can see (alignment, density, weight, truncation,
   wrapping, contrast, phone behaviour). Polish only — no rewrite, no new features.
4. Which round-2 items do not hold up in these screenshots, if any, and why.
5. Anything that looks broken: overlap, clipped text, horizontal overflow, a control with no accessible name, a row
   that reads twice.

Judge the pixels, not the intent. Say "not visible" instead of guessing.
