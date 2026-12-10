# A long-lived Claude runtime that never loses a message (2026-12-11)

Owner goal: maocode is an excellent daily driver with a flawless Claude implementation. Planner: d3-runtime for the
web-ux lead. Read-only research on `main@origin` (`8a6ee224`); every `file:line` below was read for this plan. Status
tags: `PREFERRED` until the Sol council and the owner confirm.

## 0. The six failures, with their measured causes

| # | Owner report | Cause in today's code |
| - | ------------ | --------------------- |
| F1 | Sending while a claude-code turn runs fails ("reads its prompt only when it starts…") and the message is lost; the error never clears | The web composer sends `agent.steer {mode:'now'}` (`apps/web/src/web/shell/thread/thread-view-part.ts:1153-1162`); the runtime refuses `now` for every CLI (`plugins/agent-runtimes/src/plugin.ts:459-465`). `sentFrom` clears the draft *before* the command answers (`thread-view-part.ts:1143`) and `SteerFailed` only sets `error` (`:1555-1556`): text gone, error stays until the next success. |
| F1b | (found) Queued messages on a Claude thread never send | The queue follower and `send` read only `kind: 'agent.turn'` runs (`plugins/agent-loop/src/queue.ts:81,114`); external runs are `agent.external.<id>` (`packages/agent-runtime-contracts/src/contracts.ts:13`). It also fires only on `completed` (`queue.ts:110`): a failed turn strands the queue. `next-step` on an external run is an in-memory `forkIn` follow-up (`plugin.ts:474-484`) lost on any restart. |
| F2 | Turn ended, final message never reached the thread; next run fails `lostDispatch`; Retry loops | The keeper spawns the CLI first (`keeper/keeper-main.ts:41-53`), binds its socket later (`:164`) and writes its record last (`:172-185`). `KeeperClient.start` polls the record for 10 s (`keeper/client.ts:85-94`), then fails; the keeper still runs the CLI unattached until `attachTimeoutMs` = 60 s (`turn.ts:183`, `keeper-main.ts:188-197`). The intent was written before the start (`turn.ts:1072-1085`), so every Retry of that run hits `lostDispatch` (`external-receipt.ts:112-117`) forever. |
| F3 | Background subagents die when `claude -p` exits | One process per turn: the keeper writes the whole stdin and closes it (`keeper-main.ts:52-53`); `turnEnds` waits for `task_notification`s (`protocols.ts:462-471`) but the process ends with the turn. |
| F4 | Meter reads "0 turns 5 steps" | `usage.thread` counts `runs.list {kind:'agent.turn'}` (`plugins/observability/src/usage-plugin.ts:209`, also `:226`, `:265`); steps come from usage rows, which external turns do record. |
| F5 | Subagent with a claude model fails "codex cannot run claude-code/claude-opus-5-5" | Delegation inherits `agent` from the coordinator's turn and `model` from the task independently (`plugins/delegation/src/plugin.ts:277,290`); `externalTurnBody` then refuses the mismatch at run time (`turn.ts:204-210`, `protocols.ts:363-368`). |
| F6 | Remote threads stuck "Working/Thinking"; "wait for the green dot" while green | ⚠ unverified. Remote turns stream through `fleet.exec` (`remote-process.ts`), no keeper, no liveness line. The quoted error text is not in the tree (grep: only `apps/web/src/web/kernel-client.ts:20`). Needs `traces-first` on a captured case before a fix. |

Premise correction: Codex's app-server is long-lived *per call*, not per thread in practice — `runCodexAppServerTurn`
scopes `codexAppServerThread` to one turn (`protocol-codex-app-server.ts:509-542`). The pool below serves both.

## 1. How the references drive Claude

| Concern | dshfiles `ai-accounts/src/claude-cli.ts` | t3code `orchestration-v2` (Agent SDK) | opencode `core/src/plugin/provider/claude-agent` | pi `packages/agent` |
| ------- | ---------------------------------------- | -------------------------------------- | ------------------------------------------------- | ------------------- |
| Process lifetime | One `claude -p` stream-json per conversation key (`:299-343`); idle reap 30 min (`:40,260-264`); max 6, LRU, only *settled* ones evicted (`:42,320-325`) | One SDK `query()` per provider session, prompt is an Effect `Queue` → AsyncIterable (`Adapters/ClaudeAdapterV2.ts:1844-1849`); idle release 2 min (resumable) / 30 min (not) (`ProviderSessionManager.ts:96-99`) | One `query()` per session, prompt a `ReadableStream` (`claude/session.ts:20-26`); idle 5 min, 10 s handover on server stop (`claude/sessions.ts:25-26,112-118,153-159`) | No CLI: calls the Messages API with an extracted OAuth token (`packages/ai/src/api/anthropic-messages.ts:1178,1279`) — **rejected**, golden rule 7 |
| Steering mid-turn | None: DSH steps are model calls; new user text waits for the next step | Steer = a user message with `priority:"next"` on the live stdin (`:15766`; "now" cancels in-flight tool calls, so unused); delivery confirmed by the CLI echoing the message `uuid` (`:10538-10551`), an unconfirmed steer at Stop becomes a visible notice (`:10769-10800`). Follow-up mode `queue`/`steer`, default steer (`packages/contracts/src/settings.ts:550`); dispatch `steer_active`/`restart_active`/`queue_after_active`/`start_immediately` (`orchestrationV2.ts:3792-3800`) | None while a turn runs; next request reuses the process | `steer()` / `followUp()` queues, one-at-a-time (`agent.ts:255-256,308-316`); a prompt while busy throws naming them (`:385`); steering read between tool batches (`:506`), follow-ups at the end (`:513`) |
| Tool ownership | DSH owns the loop: `--tools ''`, `--strict-mcp-config`, DSH tools over a held MCP bridge, `--no-session-persistence`, `--setting-sources ''` (`:490-513`) | Claude Code owns tools and subagents; `canUseTool` for asks | OpenCode owns the loop: `tools: []`, `settingSources: []`, `dontAsk`, `allowedTools: ["mcp__opencode__*"]` (`claude/query-options.ts:94-102`) | pi owns the loop |
| Interrupt | Abort kills the process; next step replays the transcript into a new one (`:627-632`) | `query.interrupt()` (`:2338`), Stop waits 10 s then offers Force stop (`:409-412`) | `interrupt()` then waits for the drain before the next turn (`claude/session.ts:69-75`) | abort signal |
| Subagents / background | DSH's own subagent tool | Background tasks tracked; idle release *deferred* while background work runs, pinned up to 4 h, never when the work dies with the process (`ProviderSessionManager.ts:1886-1930`); a model change that would kill background work is refused (`ClaudeAdapterV2.ts:969-974`); wake turns answer late task notifications (`:400-402`) | n/a (no Claude tools) | n/a |
| Crash recovery | Process exit → step fails; next step spawns and replays the transcript (`:583-589,346-359` divergence check by fingerprint) | Launch gated on fd 4 until the server recorded the process; a watcher kills the group on server death (`:428-438`); `--resume`, "No conversation found" → new session with history (`:426,941`) | Session record fingerprints; `fresh`/`changed` → fork or rebuild (`sync/decide.ts`) | n/a |

Take: t3code's **live stdin + priority-next steer + uuid echo + background pin**; dshfiles' **max 6 / settled-only
eviction / per-account profile**; opencode's **interrupt-then-drain** and **handover window**; pi's **one queue with
explicit modes**. Reject: pi's token use (rule 7); dshfiles/opencode's "no built-in tools" for the `claude-code`
runtime — that runtime *is* Claude Code, its subagents and background tasks are the feature (a dshfiles-style "Claude CLI
as a model provider for the native loop" stays a separate `CANDIDATE`, not this plan).

## 2. Target design

### D1 Process model — one live `claude` per thread (PREFERRED)

1. A **thread session** = one `claude -p --input-format stream-json --output-format stream-json --verbose
   --replay-user-messages [--resume <session>]` per (thread, account, launch signature). The signature hashes what the
   CLI fixes at spawn (model when no live `set_model`, permission mode, MCP gateway, effort, profile dir). A change of
   signature restarts the process at the next turn boundary — refused while background tasks run (t3code `:969`).
2. It runs **under a keeper** (`keeper-main.ts`), now per thread session instead of per run, so a server restart or
   hand-over keeps it. The keeper is titled `mao keeper claude <thread> for <home>` (rule 13).
3. **Turns are seq ranges** on the keeper's numbered stdout: a turn starts at the `user` echo of its message uuid and
   ends at a `result` with no background task outstanding (existing `turnEnds`, `protocols.ts:462-471`). Each turn is
   still one `agent.external.claude-code` run with its own receipt; the receipt stores `{sessionKeeper, fromSeq, toSeq}`.
4. **Idle reap**: `agentRuntimes.claude.idleMs` default 10 min (dshfiles 30, t3code 2, opencode 5: 10 is the middle;
   config). Deferred while a background task is outstanding, capped by `backgroundPinMs` default 4 h (t3code). Reap =
   close stdin, wait for exit (opencode drain), keeper exits.
5. **Max concurrency**: `maxLiveSessions` default 6 (dshfiles, ~150 MB each). Over the cap the least recently used
   *settled* session is reaped; a running one never is; the 7th start waits in `queued` with a visible reason.
6. Codex's app-server joins the same pool in a later plan (one `SessionPool` service, rule 15), not in these slices.

### D2 Durable inbound queue — nothing typed is ever lost (PREFERRED)

1. **Journal before dispatch.** A person's send is `messages.send` first (the thread row is the journal), then one
   `inbound` row `{id(uuid), threadId, messageSeq, mode, state, runId?, error?}` in the queue plugin's table
   (`queue.ts`'s `message_queue` grows these columns; pre-release, reshape in place). Only then is anything written to
   a CLI. The uuid is the stream-json message `uuid`, so the CLI's echo acknowledges *that* row.
2. **Modes** (one vocabulary on every channel, `agent.send {threadId, text, mode}`):
   1. `next-step` (default while a turn runs, t3code's default): written to the live stdin with `priority:"next"`;
      state `written` → `read` on the uuid echo → `answered` at the turn's result.
   2. `now`: `control_request {subtype:"interrupt"}`, wait for the drain (opencode), then write it. Never refused.
   3. `queue`: held until the thread's current turn settles in **any** terminal state, then sent as the next turn.
   4. No live process (reaped, crashed, remote): `next-step`/`now` fall back to `queue` semantics and start a run; the
      row says so (`delivered: 'new-run'`).
3. **UI**: the composer clears the draft only when `agent.send` returns the row id; on failure the text goes back into
   the draft (if the person typed nothing since) with the error and a Retry. The queued chip reuses `SteerEntry`
   (`thread-view-part.ts:95`, states `queued|delivered|applied`) fed from `agent.queue.list`, which now lists every
   unanswered row; an error clears on the next state change of that row.
4. **One queue for every runtime** (rule 15): the follower in `queue.ts` keys on the `agent.` kind prefix, not
   `agent.turn`, and on every terminal state; a row whose turn failed stays visible with Send now / Remove.

### D3 Keeper attach-before-spawn (DECIDED by the F2 root cause)

1. The keeper binds, writes its record, and spawns the CLI **only after the first authenticated `Hello`** (t3code's
   fd-4 gate, same idea). `KeeperClient.start` that times out kills the keeper pid it launched: no CLI ever ran.
2. The `Welcome` frame carries `childPid` only once spawned; the server records `external-spawned` (D4) on it.
3. New client frame `Write {text}` forwards stdin lines (steers, permission answers, interrupts); `KeeperSpec.stdin`
   goes away. This also lifts the "asks never run under a keeper" exclusion (`turn.ts:757,772`).
4. On boot the server attaches every keeper record of its home (sweep), so lines printed while no server listened are
   applied once (acks already make replay idempotent, `client.ts:129-138`).

### D4 Retry that starts fresh when the CLI never spoke (DECIDED)

1. The fence becomes two-phase: `external-intent` (before the keeper start, as today) and `external-spawned {nonce,
   childPid}` (at `Welcome` with a pid). A drive that finds an intent **without** spawned evidence dispatches again with a
   new nonce: attach-before-spawn proves no CLI ran. `lostDispatch` stays only for intent+spawned+no receipt.
2. On a live session a turn's "spoke" evidence is the uuid echo: a steer row still `written` (no echo) at a crash is
   re-sent; one `read` is not (t3code's unconfirmed-steer notice instead).
3. Retry on a `lostDispatch` failure starts a **new run** with `freshSession: true` (the hint's own advice,
   `external-receipt.ts:55-56`) instead of re-driving the dead run.

### D5 Background-task survival (PREFERRED)

The process outlives the turn (D1), so tasks keep running. A `task_notification` that arrives after the turn settled
opens a **wake run** (`agent.external.claude-code`, trigger `background`) that posts the CLI's next output to the thread
(t3code wake turns). The thread shows "1 background task" while the pin holds; Stop on the thread interrupts it.

### D6 Turn-end delivery guarantee (DECIDED)

A turn settles only after every assistant message of its seq range is committed to the thread (`messages.send`
answered) and acknowledged to the keeper. A server that dies first leaves the lines un-acked; the boot sweep (D3.4)
replays them. Test: kill the server between the result line and its commit, restart, the message appears exactly once.

### D7 Routing — a model id picks its runtime (DECIDED)

`agent.run` and `delegation.delegate` resolve the runtime from the model's namespace (`claude-code/…` → `claude-code`)
when `agent` is absent or inherited; an explicit `agent` that cannot run an explicit `model` is refused at the call (an
`admit` contribution), before a thread or run exists. Delegation stops inheriting the coordinator's agent when the task
names a model (`delegation/src/plugin.ts:277,290`).

### D8 Meter (DECIDED)

A turn is any run whose kind starts with `agent.` on the thread. `runs.list` takes `kindPrefix` (⚠ unknown whether a
prefix filter exists; slice S3 adds it if not) and `usage-plugin.ts:209,226,265` use it.

### D9 Remote (OPEN)

Remote turns keep `fleet.exec` per turn in this plan. Add one liveness rule: a running turn with no line for
`stallMs` (default 60 s) shows "No output for 1 min" with Stop/Retry. F6's quoted error needs a captured trace first.

## 3. Slices (≤ 1 day each, each lands alone, failing test first)

Fake CLI: extend `plugins/agent-runtimes/test/fixtures/fake-cli.mjs` (already the fake `claude` on PATH for
`apps/cli/test/repl-external-agent.system.test.ts:28-48`). Every system test spawns it once per file and shares it.

| # | Slice | Files | Failing-first test (fails today because…) |
| - | ----- | ----- | ------------------------------------------ |
| S0 | Fake live Claude + protocol capture | `test/fixtures/fake-cli.mjs` (`FAKE_CLAUDE_LIVE=1`: keep reading stdin, answer each `user` line, echo `uuid` under `--replay-user-messages`, honour `priority`, answer `control_request interrupt`, `FAKE_CLI_TASK=<gate>` emits `task_started` then `task_notification` after the gate file, `FAKE_CLI_SPAWNS=<file>` appends one line per start); `test/fixtures/claude-live.jsonl` recorded once from a real `claude` 2.x on the owner's Mac | `protocols.test.ts` "decodes a recorded live session: echo, steer, interrupt, background task" — fails: fixture absent. ⚠ `--replay-user-messages`, `priority` and `interrupt` are taken from the Agent SDK's use; this capture proves them. |
| S1 | Keeper attach-before-spawn | `keeper/keeper-main.ts`, `keeper/client.ts` | new `test/keeper.system.test.ts`: "a keeper nobody attaches never starts its CLI" (no line in `FAKE_CLI_SPAWNS` after `attachTimeoutMs`) and "a start that times out kills its keeper" — fail: the CLI starts at `keeper-main.ts:41`. |
| S2 | Two-phase dispatch fence + fresh Retry | `external-receipt.ts`, `turn.ts:1071-1086`, web Retry in `apps/web/src/web/shell-actions.ts:1696` | `test/external-receipt-recovery.system.test.ts`: "intent without spawned evidence dispatches again" (fails: `lostDispatch`); "intent with spawned and no receipt still refuses"; "Retry on lostDispatch starts a new run with freshSession". |
| S3 | Meter counts external turns | `plugins/observability/src/usage-plugin.ts`, `plugins/runs` (`kindPrefix` if missing) | `plugins/observability/test/usage-thread.test.ts` "an agent.external run counts as a turn" — fails: 0. |
| S4 | Model picks its runtime | `plugins/agent-runtimes/src/plugin.ts` (admit on `agent.run`), `plugins/delegation/src/plugin.ts:277-297` | `thread-model.system.test.ts` "agent.run with model claude-code/x and no agent runs claude-code"; `plugins/delegation/test/…` "a codex coordinator delegating model claude-code/x starts a claude-code child" — fails: "codex cannot run". |
| S5 | Composer never drops a draft | `apps/web/src/web/shell/thread/thread-view-part.ts:1139-1175,1555` | `apps/web/test/thread-view-steer.test.ts` (pure update): "a refused steer puts the text back and its error clears on the next send"; "an external run's busy send uses next-step, never now" — fail: draft `''`. |
| S6 | One durable queue for every runtime | `plugins/agent-loop/src/queue.ts`, `queue-contracts.ts` (`agent.send`, mode, row state), `agent-runtimes/src/plugin.ts:449-489` | `plugins/agent-loop/test/queue.test.ts`: "a queued message on an external thread sends when its turn completes" (fails: kind filter), "…stays listed after the turn failed"; `agent-runtimes/test/external.system.test.ts` "a next-step steer survives a server restart" (fails: in-memory fork). Delete the `forkIn` follow-up. |
| S7 | Keeper stdin `Write` frames | `keeper/wire.ts`, `keeper-main.ts`, `client.ts`, `process.ts:345-394`, `turn.ts:750-773` | `keeper.system.test.ts` "a line written after Welcome reaches the CLI" and "a permission ask is answered under a keeper" — fail: no frame; asks excluded. |
| S8 | Thread session pool | new `agent-runtimes/src/claude-session.ts` (`SessionPool` service: key, signature, idle, cap, LRU-settled), `turn.ts` path for `claude-code`, config Schema (`idleMs`, `maxLiveSessions`, `backgroundPinMs`) | new `test/claude-live.system.test.ts`: "two turns on one thread start one claude" (`FAKE_CLI_SPAWNS` has 1 line; fails: 2); "an idle session is reaped and the next turn resumes with --resume" (TestClock or `idleMs: 0`); "the 7th session evicts the LRU settled one, never a running one". |
| S9 | Real steering | `claude-session.ts`, `plugin.ts` steer contribution for claude-code | `claude-live.system.test.ts` "a next-step steer is read by the running turn: one run, the uuid echoed" (fails: `delivered: 'new-run'`); "now interrupts and then answers the steer" (fails: `SteerUnsupported`). |
| S10 | Background survival + wake runs | `claude-session.ts`, `turn.ts` turn-end, threads status | `claude-live.system.test.ts` "a task finishing after the result posts its output in a wake run" and "idle reap waits for an outstanding task" — fail: process gone. |
| S11 | Delivery guarantee + boot sweep | `turn.ts` settle, `agent-runtimes/src/plugin.ts` boot, `apps/cli/test/serve-takeover.system.test.ts` pattern | "a server killed after the result line posts the final message once after restart" — fails: lines never applied. |
| S12 | Remote stall line (after a `traces-first` capture of F6) | `remote-process.ts`, `work-status.ts` | `remote.system.test.ts` "a remote turn with no output for stallMs reports a stall" — fails: stays Working. |

Order: S1 → S2 (stop F2 today), S3, S4, S5 in parallel (disjoint files), then S6 → S7 → S8 → S9 → S10 → S11; S12
after its capture. S0 lands first or with S1. Chunks for executors: {S1,S2,S7} keeper owner; {S3}; {S4}; {S5} web;
{S6}; {S8–S11} one Claude-tier executor in sequence (same new file). S5 and S9 change UX: Claude review before dispatch.

Delete as each slice lands (no shims, pre-release): `KeeperSpec.stdin` and the one-shot stdin write (`keeper-main.ts:52-53`,
S7); the asks-under-keeper exclusions (`turn.ts:757,772`, S7); the `SteerUnsupported` branch and the `forkIn`
follow-up for claude-code (`plugin.ts:459-484`, S6/S9 — kept only for CLIs with no live stdin); the `turnRunKind`-only
filter (`queue.ts:81,114`, S6); `keeperAttachTimeoutMs` as a CLI-kill timer (`turn.ts:183`, S1: an unattached keeper
has no CLI to kill); `claudeStdin` as a per-spawn prompt (`protocols.ts:411-421` becomes the session writer, S8).

## 4. Risks

1. **Undocumented CLI surface.** `--replay-user-messages`, `priority`, `control_request interrupt` are what the Agent
   SDK uses, not a public contract. Mitigation: S0's recorded capture, a `mao doctor` line naming the tested `claude`
   version, and a fallback to D2.2.4 (queue semantics) when the echo never comes within `echoMs`.
2. **Durable-run model vs a process spanning runs.** A receipt per run with a seq range keeps replay exact; a crash
   mid-turn leaves one run whose range is open — it settles from the keeper's lines on re-attach, or fails once with
   the fresh-session Retry. No second CLI (rule 14).
3. **Memory and quota.** ~150 MB per live process (dshfiles `:41-42`, ⚠ not measured here): cap 6, measure in S8 on
   the M4. dshfiles labels `CLAUDE_CODE_ENTRYPOINT` because the default `sdk-cli` label drains the 5-hour window faster
   (`claude-cli.ts:488`, ⚠ unverified claim); maocode sets none today — measure, then decide (separate slice).
4. **Session file races.** A person running `claude --resume <id>` in a terminal while the live process holds it
   (t3code checks for missed messages, `ClaudeAdapterV2.ts:1578`): detect on the next turn and restart with resume.
5. **Account switch mid-thread** = new profile dir = new process; refused while background tasks run, like a model
   change (t3code `:969-974`).
6. **Keeper per thread outliving its owner** (rule 13): idle reap + `backgroundPinMs` cap + owner pid in the record +
   the existing `leftovers` sweep; a test asserts no keeper survives `mao serve` stop after the handover window.
7. **F6 is unverified**: S12 must not start before a trace shows the cause.
