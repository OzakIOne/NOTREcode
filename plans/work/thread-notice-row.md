---
work: plan
id: k7m3xq9t
workstream: rcjhw814
short: Noticerow
audience: internal
---
# A notice from another thread reads like one

- [x] A person sees one quiet row for a notice from another thread (state, the thread's title as a link, what happened, age), opens the quoted answer as formatted text and stops the notices from the row's menu; several in a row from one thread fold into one with a count (ask gq557mcs). Built 2026-12-27, not landed: the owner looks at the pictures first. Proof: `plugins/thread-notify/test/thread-notice.system.test.ts` (fleet run ea112a14e6113229) and `notice-data.test.ts`, which pins the agent's whole text ^n4w8rc2p state:built owner:agent
- [x] Agent mail carries the sender, reply id and body boundaries in the agent-mail extension. The timeline reads them even if the agent instructions change. Proof on 31 December 2026 in timeline.test.ts, folded-page.test.ts, mail-text.test.ts and the posted-mail and exchange cases in agent-mail.test.ts ^h6t2bv5d state:built owner:agent

## Cause

A notice already carries a typed part next to its text, but no view is declared for that part, so the timeline falls back
to the text written for the agent.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| What the agent reads | Unchanged, letter for letter, pinned by a test on the whole text | The safety words belong to the agent |
| Kinds | One kind, `thread-notify.notice`, with the variants Turn, Question and Goal; the three old kinds go | The timeline groups only consecutive parts of one kind |
| The quoted answer | Travels with the notice as Markdown, cut at the same limit as the agent's text (320 characters by default, `previewChars`), marked when cut, with Open thread for the rest | A notice shows no more of another thread than today (orchestrator, 2026-12-27) |
| Reasons, questions, choices, goals | Cut at the limits the agent's text already uses | Same reason |
| Same piece as subagent results | Same row pattern, grouping and icons; subagent results stay as they are | They already draw typed rows, not raw text |
| Stop these notices | Runs the existing `page.threadnotify.unsubscribe` command | One command for the card and the row |
| Older messages | Keep their look | The ask allows it |
| Agent mail (DECIDED) | Count the header and footer from opposite ends of the text | Folding leaves both intact and the extension never carries a second copy of hidden lines |

## Slices

| Slice | What | State |
| --- | --- | --- |
| 1 | Typed payload, storage and exact-text test | Built |
| 2 | The row, its slot and scene tests | Built |
| 3 | Feature entry, README, pictures at 1280 and 390, before and after | Built |

**Resume here:** the three slices are one revision by thread 46d049c0. The orchestrator looks at it, then the owner; after their yes it goes to the landing queue.
