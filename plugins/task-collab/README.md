# @notrecode/task-collab

Task collaboration on the backlog: publish an item to a pool of agents, let several of them claim it and contribute,
verify the result with a command or a reviewer agent before it counts as complete, and sign a receipt for every
contribution and verification with the installation key. Closes VT6 in
[plans/14-gap-audit.md](../../plans/14-gap-audit.md#18-recommendations-from-the-vision-intent-check-2026-11-24).

A layer on [`@notrecode/backlog`](../backlog/README.md), reached through the kernel only (`backlog.get/claim/release/
comment/move/list`, plus `backlog.done` for `doneWhen: verified`); the backlog plugin gains only that one attributed
branch, never a task concept of its own.

## Operations

| Id                 | Kind     | What                                                                                                                                                                                                     |
| ------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tasks.publish`    | mutation | `{ item, pool?, verification, maxContributors?, notify? }`: the item becomes a task; the task takes the item's backlog claim (as `task:<id>`). `notify` sends each pool agent a message (`agents.send`). |
| `tasks.list`       | query    | `{ state? }`: tasks with live counts (active contributors, contributions, last verification).                                                                                                            |
| `tasks.get`        | query    | `{ task }`: contributors, contributions, verifications, each with its receipt re-verified.                                                                                                               |
| `tasks.claim`      | mutation | `{ task, leaseMinutes? }`: join as a contributor (a lease; claiming again renews). Refused `notInPool`, `blocked` or `full` (do not retry).                                                              |
| `tasks.contribute` | mutation | `{ task, summary, ref? }`: needs an active claim; returns the contribution and its signed receipt.                                                                                                       |
| `tasks.verify`     | mutation | `{ task }`: runs the verification over the contributions. Pass → `completed`, a backlog comment, the item to its review column, the claim released. Fail → stays `open` with the output.                 |
| `tasks.receipts`   | query    | `{ task }`: every receipt with `verified` re-checked.                                                                                                                                                    |
| `tasks.cancel`     | mutation | `{ task, confirm: true }`: withdraw an open task and release the item; contributions and receipts stay. Destructive.                                                                                     |

`tasks.claim` also refuses `blocked` while the task's backlog item waits on an open blocker (`backlog.ready`): the
message names those items (`b:<id>`), and the same claim works once they are done. The task's own claim on its item
(`task:<id>`) is expected and never refuses.

`doneWhen`: `review` (default) or `verified` (opt-in, people only, like backlog's `doneWhen: integrated`): a pass moves
the item straight to done, for the person who published the task (the backlog's done rule asks for a person; that person
chose this when publishing). Anyone but a person publishing with `verified` is refused `notAPerson`. The move goes through
`backlog.done`, the done rule's attributed branch: the activity names the agent that ran the verification as the actor,
the publisher as `onBehalfOf`, and the reason (`verified task b:<id>`), so the log no longer pretends the person clicked it
or forgets who did (see [the backlog README](../backlog/README.md#lifecycle)).

`verification` is `{ _tag: 'Command', command, timeoutMs? }` (through `shell.run` in the workspace; exit 0 passes) or
`{ _tag: 'Reviewer', agent, model? }` (a `Review · task b:<id>` thread with the contributions, `agent.run … wait`; the
answer must contain `VERDICT: PASS`).

One `exposeTools` declaration: agent tools `tasks_*`, MCP tools, `notre tasks publish|list|get|claim|contribute|verify|
receipts|cancel`, web palette actions, and `@default` client exposure (cancel stays local). The web panel "Tasks"
([src/ui-metadata.ts](src/ui-metadata.ts)) is an Effect UI island ([src/ui/tasks.ts](src/ui/tasks.ts)) that reads
`tasks.list` and `tasks.get`; its scenes are in [ui/scenes.ts](ui/scenes.ts).

Recorded CLI session: [plugins/task-collab/artifacts/agents-send-tasks-session.txt](../../plugins/task-collab/artifacts/agents-send-tasks-session.txt).

## Design decisions

1. **A layer, not a backlog rewrite.** Backlog claims stay exclusive (one holder per item: Paperclip's rule); the task
   holds that claim, and contributors hold their own leases on the task. So `backlog.start` cannot race the pool, and
   the board keeps its single-holder invariant. The only backlog addition is the done rule's attributed branch
   (`backlog.done`).
2. **The backlog's governance stays.** A verified task goes to the review column; a person (or an accepted review) moves
   it to done, as for any item. `doneWhen: verified` is the one attributed path: `backlog.done` records who really moved
   it and for whom, and the done rule still checks a person (`onBehalfOf`). Backlog updates after a verification are best
   effort: a failure logs a warning with the fix, the verification is recorded either way.
3. **Receipts reuse the installation identity.** The same Ed25519 key pools and federation sign with
   (`loadInstallationIdentity`, `did:key`), over the canonical JSON of the receipt body; `verified` is recomputed on
   every read, so an edited row shows as unverified.
4. **One verification at a time.** `open → verifying` is a compare-and-set; a failed or defective verification returns
   the task to `open`.

## Configuration (`plugins.builtin.task-collab.config`)

| Key               | Default | Meaning                                              |
| ----------------- | ------- | ---------------------------------------------------- |
| `leaseMinutes`    | 120     | A contributor's claim when `tasks.claim` names none. |
| `maxContributors` | 4       | Per task when `tasks.publish` names none.            |

Off by default, like the backlog it needs: `notre plugins enable backlog`, then `notre plugins enable task-collab`.

## Tests

`pnpm exec vitest run plugins/task-collab`:

1. Two agents (`agent:alpha`, `agent:beta`) claim one task (an outsider is refused `notInPool`, a third claim `full`,
   an unclaimed contribution `notClaimed`), contribute with signed receipts, the command verification fails (`exit 1`),
   then passes once the flag file exists; the task is `completed`, the item in review with its claim released and two
   comments; late contributions are refused; four receipts verify and an edited one does not (fails with the
   signature check removed).
2. `doneWhen: verified`: an agent may not choose it; alice's task, verified by an agent, ends in done with the activity
   naming `agent:alpha` as the actor, `alice` as `onBehalfOf` and `verified task b:<id>` as the reason (fails before the
   attributed branch: the move was recorded as alice with no actor and no reason); an agent still cannot mark the item
   done directly, or attribute a done to itself.
3. A reviewer agent (scripted) answers FAIL until a contribution adds the tests, then PASS; the panel is listed in
   `ui.contributions`.
4. The Tasks panel ([test/tasks-panel.effect.test.ts](test/tasks-panel.effect.test.ts)): two panels keep their own
   read, failure and opened row; a stale detail answer leaves the row opened since alone.
5. CLI: [apps/cli/test/agent-collab.test.ts](../../apps/cli/test/agent-collab.test.ts).

## Not built

1. Pools of agents as a named, reusable set (the pool is a list of agent ids per task).
2. Contributions across installations: receipts are signed by this installation; a peer's contribution would need
   `tasks.contribute` in the federation allowlist and the peer's own signature.
3. Automatic verification on the last contribution, or a trigger: verifying is an explicit call.
4. Web panel screenshots (desktop and phone) from the `tasks-*` scenes.
