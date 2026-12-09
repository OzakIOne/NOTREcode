Read-only: use the Read tool on the image files below and nothing else; no commands, no edits. Answer in at most 450
words.

You are a visual design council seat judging a work-tracking screen: a page listing ~190 work items grouped by stage
(queued, in progress, built, landed, closed), with filters, a board view and an item detail. It lives in a docked panel of
a desktop web app and must work on a 390 px phone.

Round 7 scored this screen at a 7.5 median; your seat put 1-b at 7.5, 2-b at 7.5, 3-b at 7.5 and the phone at 7.5, said
ship, and named three fixes: the item sheet was thin with a Plan row that repeated the header, the 143 queued rows had an
empty right column, and board cards varied in height beside mostly empty lanes. This revision makes exactly those three:

1. The item sheet drops its Plan row (the page header names that plan above the list), puts the item's own words in its
   header — "Copy id", and "Open in thread" when the item has one — adds its age when a date is known, and fills the body
   with a short Related block: up to three other rows of the same plan (or file), each one a way to open it.
2. List rows show an age whenever any date is known (a commit, what the person owes, a missed handoff). A queued row with
   no date at all shows its place in its plan (`#12 in plan`) in the right column instead of an empty column; no date is
   ever invented.
3. Board cards are one height (two lines reserved for the title, one for the foot). A lane with no item collapses to a
   narrow header strip that keeps its glyph, its name and its count (see the closed lane at the board's right).

Judge whether those three are fixed, and name what still holds the screen back.

The images come in pairs. In each pair one side is a product with a mature tracker and the other is this candidate; they
show different data, so judge the design craft for the same job, not the content or the brand. Dark/light and window
chrome differences do not count.

1. Pair 1 — the grouped list: `1-a.png` and `1-b.png`.
2. Pair 2 — an item opened: `2-a.png`, `2-b.png` (an item, with its note and Related block) and `2-c.png` (an ask, with
   its actions).
3. Pair 3 — the board by stage: `3-a.png` and `3-b.png`.
4. Phone (no pair): `4-phone-list.png`, `4-phone-peek.png`, `4-phone-peek-ask.png` and `4-phone-board.png`.

For each pair, score each side /10 on layout, density, type, states and polish together (one number per side), name the
two or three things the weaker side should copy from the stronger, and say which side you would ship. Score the phone
group /10 on its own and name what to fix.

End with exactly these lines, numbers only:

```
1-a: N
1-b: N
2-a: N
2-b: N
3-a: N
3-b: N
phone: N
```

The images (absolute paths):

1. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/1-a.png
2. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/1-b.png
3. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/2-a.png
4. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/2-b.png
5. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/2-c.png
6. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/3-a.png
7. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/3-b.png
8. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/4-phone-list.png
9. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/4-phone-peek.png
10. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/4-phone-peek-ask.png
11. /Users/astahmer/dev/maocode-threads/agent-web-ux-r131-workux8/docs/research/artifacts/workstream-panel-2026-12-08/council/round-8/4-phone-board.png
