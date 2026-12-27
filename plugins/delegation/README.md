# @notrecode/delegation

Coordinator and subagents on the [trigger primitive](../triggers/README.md). A coordinator agent calls `agent.delegate`
with a list of tasks; each task becomes a child thread with its own agent turn, started in the background. The
coordinator's turn **ends** (no busy waiting, no polling); one `run` trigger watches the children's runs and, when they
finish, posts their results to the coordinator thread and runs the coordinator again. Orca's "the coordinator starts
workers and ends its turn; the runtime wakes it when a worker reports" (OR2), DSH's subagent completion notices.

## Operations

| Id                   | Kind     | What                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent.delegate`     | mutation | `{ threadId?, tasks: [{ task, title?, agent?, model?, account? }] (1–8), workspace?: shared \| isolated, wake?: all \| each }` → `{ children: [{ threadId, runId, agent, title, depth }], triggerId, note }`. Returns at once. A child runs as `account`, else as the accounts its agent names, on that agent's harness.                 |
| `agent.children`     | query    | `{ threadId?, limit?, live? }` → each child: `current` (working, waiting, finished, failed), `waitingOn`, `lastStepAt`, `unreadMail`, run state, `reported`, latest result (its last agent message), depth, trigger. `live: true`: only those working or waiting, the longest without a step first.                                      |
| `delegation.report`  | mutation | Internal (the trigger's action): `{ parentThreadId, runIds }` posts one `Subagent results` message (text per child + `Extension delegation.results`), disables the trigger once every child reported, runs the coordinator.                                                                                                              |
| `delegation.settled` | stream   | `{ threadId, after }` → `Delegated { children }` when the thread has subagents, then one `Woken { runId }` per coordinator turn their reports wake (pulled one at a time), ending once the tree is quiet (no run working, every ended child reported or 30 s overdue). `notre -p` follows it so a headless turn waits for its subagents. |

`agent.delegate` and `agent.children` are exposed tools and in the default agent's allowlist (agent-loop
`optionalDefaultTools`); a configured agent lists them in `tools`.

## How a delegation runs

1. The coordinator thread is the caller's thread (`threadId` defaults to the invocation's thread scope). The child agent
   and model default to the caller's own turn (an agent's tool call carries its run id as correlation id).
2. Per task: `threads.create` (same project; `workspace: 'isolated'` also calls `workspaces.create` for a JJ workspace),
   `messages.send` (the task, authored by the coordinator agent), and a run id chosen up front (recorded with the row).
3. One trigger, **created before any child starts**: `source: { type: 'run', config: { runIds, all: true } }` for
   `wake: 'all'` (one batched event once every child is completed, failed or cancelled), or per child for `wake: 'each'`;
   action `Invoke delegation.report`. Then each child starts with `agent.run { runId }` (forked), so a child that finishes
   at once is already watched and its report can disable the trigger. A start that fails disables the trigger; an
   `agent.run` implementation that ignores `runId` gets its own id recorded and the trigger updated.
4. The report posts as the trigger (participant `trigger:<id>`, kind `automation`), so the coordinator reads it as
   input; `agent.run` on a thread with an active turn joins it, so a fast child never starts a second coordinator turn.

Bounds: `maxDepth` (2: a coordinator's children are depth 1, theirs 2), `maxTasksPerCall` (8 tasks in one call),
`maxChildren` (8 children working or queued per thread, so a full call fits) and `maxUncollected` (32 results of ended
children that a thread never collected); each refuses with `DelegationRefused`, names the limit it hit and both numbers,
and carries a hint. A child that waits for a person, a timer or a landing takes no place, and neither does one that ended
with its result still uncollected: a coordinator can only collect results once its own turn ends, so counting those made it
wait for a report it could not cause (26 held a place while about 5 had a running turn). The pile is counted only in the
second limit, and only over children whose run ended — a working child fills none. Both counts are read from the journal
by state and by the rows' own run ids, never as a page of the batch's newest runs: a child woken many times would push a
sibling's run past any page, and a row left out of one read as a child asked for a moment ago, holding a place for ever. A
count that cannot be read refuses the call and says so: read as "nothing works" it would overfill the batch, read as
"everything works" it would refuse work the thread can do. Two delegations from one coordinator run one after the other,
so neither passes a limit the other was about to fill.
The numbers come from [the delegation-limits evals](../../verification/evals/delegation-limits/README.md); the
`coordinator` preset (agent-presets) is the role that delegates instead of editing.

## The batch is staggered on the previous child's response (`stagger`, on by default)

`stagger: { enabled, maxWaitMs }`. The first child of a batch starts at once; each next sibling starts as soon as the
**previous one's first model response arrived** — the provider has just cached the batch's shared prefix, so the sibling
reads that entry warm instead of paying it cold. Byte-identical prompts only get a hit from a request that ran a few
seconds earlier, which is what this is. `maxWaitMs` (default 3000) bounds the wait, so an answer slower than the window,
or a first call that fails, never holds the batch; a sibling whose previous child is a singleton never waits. The wait is
interruptible — a cancelled `agent.delegate` stops it and disables the wake trigger, so no run is left half-started.
`enabled: false` starts every child at once.

The response is read from a `models.invoke` observer bound by operation id (`packages/fanout/src/stagger.ts`), so delegation carries no
dependency on the models plugin and a kernel without it simply never staggers. Set it with
`plugins.builtin.delegation.config.stagger` (`{ enabled, maxWaitMs }`), or `delegationPlugin({ stagger })`. Runtime
built-in `delegation` (`plugins.builtin.delegation.config`). The supervisor (`triggers.run`) must run for the wake: `notre serve` or
`notre triggers run`.

## A child whose program is spent goes on elsewhere (`goesOnWith`, empty by default)

When no account of a child's agent CLI has room, the limit sweep (every minute) looks for the first with room inside its
plan: another account of the same program, then the entries of `goesOnWith` (`<program>/<model>`, such as
`claude-code/claude-opus-5-6`). It moves the thread there with `threads.handoff` in mode `continue`: same thread, project
and workspace, a new session that reads the thread's messages as text (not the old program's tool results). The turn that
waited for the reset ends once the new one runs. Moves of one sweep go one after another, spaced like a batch (`stagger`).

- An account or model a person picked stays; one an agent named in `agent.delegate` may move. Who picked it unknown: stays.
- A reset less than 15 minutes away is waited for. A child moves once per stop and does not move back after the reset.
- A server that handed its port to a next one sweeps no more, and a move it was refused on its way out is given back: the
  next server makes it. Any other refusal is reported once, with who refused, why and the next step.
- The coordinator reads one message for all children of a sweep: moved, failed to move and why, or waiting until when, with
  the full command that moves it (`notre threads handoff …`, and the `threads.handoff` input for an agent).

The rule is `src/spent-children.ts`, the reads and moves `src/spent-sweep.ts`.

## A settled child reaches its coordinator's context (`injectSettled`, off by default)

With `injectSettled` on, every child run that reached `completed`, `failed` or `cancelled` becomes one
`agent.context.inject` entry of kind `child-settled` on the coordinator's next model step: key = the child run id, text =
`apples — completed: apples: 3` (title, state, one line of the child's own answer, at most 300 characters), source
`delegation/child-settled`. The agent loop posts it as a system reminder **after** the cached prompt prefix, once: the
next step of the same turn reads an unchanged snapshot and adds no bytes. So a coordinator woken by `delegation.report`
sees what settled without calling `agent.children`, and a child that never answers costs one status line. The
contribution is built with `contributeEach` by operation id (`agent.context.inject` belongs to the agent-loop plugin,
which delegation does not depend on) and only appends: no entry of another plugin is removed or changed.

**Off by default**, because it writes new bytes into every prompt where `delegation.report` already carries the same
results; turn it on with `delegationPlugin({ injectSettled: true })`, and measure the prompt-cache effect before making it
the default ([plugins/agent-loop/README.md](../agent-loop/README.md)).

## Tests

`pnpm exec vitest run plugins/delegation`: a scripted coordinator delegates two scripted workers, its first turn
completes without waiting, the batched trigger fires once (`all 2 runs finished (2 completed)`), the coordinator is
woken and its summary contains both results; `agent.children` reports both as reported with their answers; fan-out is
refused past `maxChildren`; with an `around` on `agent.run` that runs each child to completion inside `agent.delegate`,
each child starts with its trigger already in place (fails when the trigger is created after the starts) and the
coordinator is still woken with both results. `test/delegate-limits.test.ts`: a child whose turn works holds a place and
one that waits for a person holds none, a child that ended with its result uncollected holds none either and fills the
pile instead, a working child fills no pile, a thousand later runs in a child's thread do not make its settled run hold
one, a count that cannot be read refuses the call and starts nothing, and two delegations at once never both pass a limit.
`test/lock.test.ts`: two calls for one coordinator run one after the other while two coordinators never wait for each
other, an interrupted waiter leaves no permit behind, and no entry stays behind once nobody holds the key. `test/spawn-cache.test.ts`: the real serialized `models.invoke` requests are
diffed part by part (`test/shared-prefix.ts`), so a child repeats every byte of the coordinator's system prompt and tool
schemas (its lineage is a later `<thread-lineage>` user turn, outside the prefix) while a deliberately different agent is
reported as a real difference and the child's tools are checked to be a subset of the coordinator's (matching never
widened it). `test/stagger.test.ts`, on a virtual clock (`TestClock`): a provider that answers 500 ms in makes three children start at
0, 500 ms and 1 000 ms; a provider slower than the window releases the next sibling at `maxWaitMs` (3 s by default); with
`stagger.enabled: false` every child starts at once; a singleton never waits even with a long window; and a parent
cancelled inside the wait starts no further sibling while the child that did start stays recorded.
`test/child-settled.test.ts`: one coordinator delegates one child and is woken; with `injectSettled` on, the first
coordinator request after the child settled carries `<system-reminder>` naming `child-settled (<run id>)` with
`apples — completed: apples: 3`, the system prompt and every earlier message are byte-identical (the entry lands outside
the cached prefix), the entry is at most 300 characters, and the thread holds exactly one such reminder however many
steps follow; with the plugin's defaults (the setting off) no request names the child at all.

## Open

1. A child that needs approval parks in `waitingApproval`; the batch waits for it (the inbox shows the approval). A
   `waitingApproval` wake per child is possible with `wake: 'each'` and a custom trigger, not offered by default.
2. A child's later runs are reported only when they fail or are cancelled (`Subagent ended again`); a later run that
   completes after the first report is not reported.
3. Remote delegation (a child on another installation or worker) is not wired: `agent.run` is local.
4. `injectSettled` is a plugin option only: the settings registry key `delegation.injectSettled` needs the field in the
   entry's `DelegationConfig` (`plugins/delegation/src/builtin.ts`), which decides what
   `plugins.builtin.delegation.config` accepts. Until then it is set where the plugin is constructed.
