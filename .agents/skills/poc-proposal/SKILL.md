---
name: poc-proposal
description: Turn research into a few proofs of concept the owner can judge — pick a mix of safe and creative ideas, build each as an off-by-default plugin with a core test and desktop and phone screenshots, write the verdict and every dropped attempt, get a second lead's call, then land, iterate or drop. Use when asked to explore, try ideas, make PoCs or "be creative", or when a research pass ends with ideas nobody has built.
---

# PoC proposal

Learned from the 2026-12-05 round (catch-up, row actions, inspect, price tag): two were kept, one was redesigned,
and one was put on hold until it could be proven accurate. The owner judged them from screenshots and the dropped
list, not from the code.

## 1. Pick

1. Start from written research (`research/*`), not from a blank page. Each idea names where it was seen and
   what nobody does yet.
2. Pick 4: 2 safe and high-value, 2 creative. Skip anything already built or queued; check the plans first.
3. Each one must fit one helper in a few hours, as a plugin or a contribution with a visible UI.

## 2. Build (one helper per PoC, own workspace)

1. A plugin on the public API, off by default unless it is harmless and spends nothing. Golden rules still apply:
   operations on every channel, typed page commands, phone 390 px, works when other plugins are off.
2. At least one test that proves the core behaviour, written first.
3. Screenshots at 1280 and 390 px under `apps/web/artifacts/poc-<date>/<slug>/`, looked at, not just taken.
4. `research/poc-<slug>.md`: what it does, screenshots, what worked, what did not, every attempt tried and
   dropped (one line each, with why), open questions, and a verdict: keep, iterate or drop.
5. Honest scope: say what the PoC does not do. A data source it only approximates is named as such.

## 3. Judge

1. Send the verdicts to the other lead with your default per PoC. Fold their guards into follow-up revisions.
2. Show the owner the screenshots inline plus the dropped lists. Ask keep, iterate or drop per PoC.
3. Accuracy-dependent ideas (a cost estimate, a prediction) are kept only with a measured error against real
   numbers. "Usually close" is not enough.
4. UI the owner dislikes but whose idea he likes: research how the best tools solve the same need (for an
   inspector: Chrome and Firefox devtools, React DevTools, Figma Dev Mode) and redesign before landing.

## 4. Land

1. A kept PoC is hardened before it is turned on: happy path, unhappy paths and edge cases each get a test
   (empty, huge, deleted, concurrent panels, phone, reconnect).
2. Then promote it: on by default if it spends nothing, its VISION line ✓, its doc verdict "landed".
3. A dropped PoC is deleted, and its doc keeps the reason.
