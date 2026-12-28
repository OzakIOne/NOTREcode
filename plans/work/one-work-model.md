---
work: plan
id: wkm7x4hr
workstream: rcjhw814
short: Work
audience: internal
---

# One place to find work
Show each task once, even when someone else takes it.  
Make **Ready** and **Shared** filters on that list.  
Keep the board, feed and changelog as views.  
A plan groups tasks and can run them in order.  
A thread’s temporary checklist stays in the thread.  
A goal tells an agent when to keep going.  
Show who took a task and where they handed it in.  
A hand-in still needs review. Landing proves the change reached main.  
Keep private notes private when sharing a task.

## Where the screens split today

Source audit of main `e4ba541b` for `y1pcpqts`. Paths below start at `plugins/<plugin>/src/`. Command index below. SQLite is local except for crew.

| What people meet | What it reads and writes |
| --- | --- |
| **Workstreams** · Open Workstreams, Open in Workstreams, Linked work, Workstream banner and terminal, Ask chip. List / Board / Changelog, All / Items / Asks, Needs you. | `workstream` · `ui-metadata.ts:7–154`, `ui/work.ts:2080,3632,3686`, `board.ts:80`. `page.workstream.open`. People and agents edit Markdown ^ids, checkboxes and ask decisions. SQLite holds thread links, history and caches. Evidence derives Queued / In progress / Built / Landed / Closed. |
| **Ready work** · New item, Open the board. **Board** · Board / List / Feed. Backlog search and terminal, Backlog item header, Add to backlog, New backlog item. | `backlog` · `ui-metadata.ts:17–233`, `ui/board.ts:3350`, `settings.ts:8–14`, `store.ts:17–54`. page.backlog.add/compose. People, agents and tracker sync change SQLite items, links, claims, comments, activity, receipts and source cursors. Inbox / Todo / Doing / Review / Done / Dropped are configurable. Done can disagree with landing. |
| **Tasks** panel and terminal · published backlog items and contributions. **Crew** · separate service. | `task-collab` · `ui/tasks.ts:186–188`, `contracts.ts:21–27`, `store.ts:12–54`. SQLite adds a publication, contributor leases, submissions, checks and receipts to a claimed backlog item. Open / verifying / completed / cancelled. Completed can still mean Review on Board. `apps/work-service/src/store.ts:17–35` separately copies approved title/text and done IDs, holds members, invitations, tokens and numbered claims (taken / handed-in / ended, expiry and PR). Two publishers could accept the same work. |
| **Plan** pinned step, Plan progress, timeline card vs **Plans** panel vs plan file. **Goal** composer row and **Goals** terminal. | `agent-plan/contracts.ts:13–36` · todos.write/get records pending / in_progress / completed in agent_plan_writes. `plans/ui/plans.ts:246–253`, `contracts.ts:174–181,374` · A run copies steps from todos or explicit input. SQLite keeps plans and run history (Queued / Running / Needs approval / Waiting / Paused / Done / Failed / Cancelled). `goals/contracts.ts:31,127`, `store.ts:16–61` · Thread loops keep budgets, rounds, verdicts, events and optional node. Active / paused / blocked / complete. Completion alone never proves landing. |

## Shortest path

1. **One entry.** WH1/2/31 require one board. “Work” is a proposed rename reversing the later Workstreams label (ui-metadata.ts:7). Read file and backlog rows together, keyed by project, source and ID. Link only explicit matches. Move saved Board and Ready work panels, filters, search and creation to Work. Keep tracker IDs, columns, links and history. Retire the duplicate Board and Ready destinations once their actions work there.
2. **One claim.** Replace Tasks with Shared and one task sheet. Keep existing leases with their publisher until settled. Reject a second publication, flag conflicting records for review, show source and last refresh. Crew receives only approved text. Route claims and hand-ins there, retain receipts, derive file completion from landed trailers and reopen on revert. No automatic upload. The service exists, but main has no `workstream/src/shared*.ts` client despite the thread work recorded in [Backends](workstream-backends.md#work-shared-with-contributors-decided-2026-12-26-a-service-of-our-own).
3. **One plan detail.** Replace the Plans destination with runs under the plan, including unlinked runs. Call scratch Plan “Checklist”. Keep Goal controls and existing run IDs. [Slices 5–6](work-hierarchy.md#7-slices-failing-first-tests) still need backlog nodes, todo item links and starting from a work file. Goal.node already exists. Preserve old step snapshots and link future runs by ID.

**Council** · Is the decided model still right with crew? Yes. Astra 8/10 and DeepSeek Flash 7/10 both flagged competing claims. One active publisher is proposed. Keep the existing split if claim ownership cannot be enforced. [Task decision, line 164](../09-decisions.md) · [Sharing rules](workstream-backends.md#work-shared-with-contributors-decided-2026-12-26-a-service-of-our-own).

- [ ] Opus review of the same crew question for y1pcpqts waits for tonight’s account reset. Resume with the saved prompt in `.tmp/one-work/2026-12-27/`. ^pr7f6x3k

<details>
<summary>Commands by plugin, including internal operations (contracts.ts)</summary>

- **workstream** · recap, changelog, check, link, start, unlink, thread, backends, sync, backend.pull, backend.write, asks.stale, asks.close, items.move, asks.merge, asks.subject, asks.capture, asks.export, asks.get, asks.watch, board, asks.list, asks.decide, asks.built, history, restore, syncAfterLanding, proposals, intake
- **backlog** · list, get, ready, split, create, update, move, capture, suggestTitle, titling, triage, reorder, done, comment, remove, claim, release, start, startSelection, reconcile, tracker.fetch, tracker.push, sync, sources, watch, dispatchOrder, import
- **tasks** · publish, list, get, claim, contribute, verify, receipts, cancel
- **plans** · previewOrders, start, fromTodos, get, list, pause, resume, cancel, extend, approve, reject, watch
- **todos** · write, get
- **goals** · create, get, list, update, pause, resume, complete, block, extend, watch, continue, progress, brief, sweep
- **crew** · publish, publishDone, take, extend, handIn, giveBack, invite, remove (work-service/src/store.ts).
- **Page** · page.panel.open targets backlog.ready, backlog.board, task-collab.tasks, plans or workstream.work. page.workstream.open, page.backlog.add and page.backlog.compose are shortcuts. Goal actions include Pause, Resume and Complete.

</details>
