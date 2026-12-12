# Progressive server takeover: can a second `mao serve` take over faster? (2026-12-07)

Owner, 2026-12-07: "can we get faster: start a 2nd one that progressively takes over, with a handshake, and the old one
exits once nothing ongoing is left (all transferred)?" Asked as a neutral need (`ask-rephrased`), then a two-round
council through the official CLIs, read-only, answers verbatim below: Claude Opus 5.5 (Claude A account, `claude -p`),
GPT 6.2 Sol (`codex exec -s read-only`), DeepSeek 4.1 Flash (OpenCode Go, `briefs/flash-seat.sh`). Round 1 carried no
word of our design; round 2 showed our default. Decision rows: [plans/03-harness.md](../../plans/03-harness.md)
("Zero-downtime `mao serve` restart").

## What exists (main 74756e87, read in `apps/cli/src/serve-handoff.ts`)

1. `mao serve --takeover` boots its whole kernel first, sends SIGUSR2 to the old pid and retries the bind for 10 s.
2. The old server closes its listener (WebSockets get 1001, pages resume from their cursors through the SQLite event
   bus), finishes every run it holds a lease on (native and external CLI alike), then exits; at 15 min
   (`NOTRECODE_SERVE_DRAIN_MS`) it interrupts the rest and the successor runs `runs.recover` once the old pid is gone.
3. Native runs are journaled per activity with a lease and a fencing epoch (`plugins/runs/src/journal.ts` `claim` /
   `heartbeat` / `releaseLease`), so another process can already resume one from its last committed step.
4. External CLI turns are a child process with a pipe; the CLI resumes its own session by id on a later turn
   (`plugins/agent-runtimes/src/protocols.ts` `--resume` / `resume <id>`), but a turn killed mid-way is lost.

## References (`replicate-best`; sources recalled, not re-fetched today)

| Element                                                           | Best at it                                                                                                                                     | What we do                                                                                                        | Verdict                                                                     |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| New process fully up before the old stops accepting               | nginx binary upgrade (USR2 then QUIT the old master), HAProxy `-x` seamless reload                                                             | same order since 07:23                                                                                            | keep                                                                        |
| Listener handed over without a gap                                | HAProxy `-x` / Envoy hot restart pass the listening fd over a Unix socket (SCM_RIGHTS); systemd socket activation keeps it outside the process | close then bind (a few ms gap); Node has no generic fd passing without a native helper, `reusePort` is Linux-only | keep; `reusePort` on Linux is a later, optional row                         |
| Generations with an epoch and a hard parent-shutdown timeout      | Envoy hot restart                                                                                                                              | pid in `serve.lock`, 15 min cap                                                                                   | adapt: cap live generations at 2, check a generation number, not only a pid |
| Finish the unit in flight on old code, start the next on new code | Erlang/OTP (a process moves to new code at its next fully-qualified call)                                                                      | the whole turn finishes on the old server                                                                         | adopt at step granularity (S1)                                              |
| Pin each unit of work to a build, move it at a safe boundary      | Temporal worker versioning (pinned vs auto-upgrade, replay from history)                                                                       | runs pin their plan; recovery resumes from the journal                                                            | adopt: step-boundary handoff of native runs                                 |
| Children survive the parent's replacement                         | tmux server, containerd-shim                                                                                                                   | external CLI children belong to the server that spawned them                                                      | defer: a turn keeper, only when CLI drains measure long                     |
| Canary / percentage routing                                       | Cloudflare Workers gradual deployments                                                                                                         | one server per home                                                                                               | skip: one owner, one machine, nothing to split                              |

What moves and what stays (all three seats agree, round 1 and 2):

1. A native journaled turn can move: the old process stops at the next committed step, releases the lease, the new one
   claims at epoch + 1. What cannot move is the open model stream, an unfinished tool call and its subprocess: the
   current step finishes on the old process.
2. An external CLI child cannot move without a long-lived keeper that owns it and spools its stdout: fd passing does
   not change who the parent is, and the CLI's mid-turn state is not checkpointable.

## Council

Rounds: 2

| Seat               | Round 1                     | Round 2 (our default) |
| ------------------ | --------------------------- | --------------------- |
| Claude Opus 5.5    | no score (asked for design) | 7/10                  |
| GPT 6.2 Sol        | no score                    | 7/10                  |
| DeepSeek 4.1 Flash | no score                    | 6/10                  |

Agreed changes to our default, ranked by the seats:

1. **S2 first: the handed-off server stops its trigger supervisor, schedules, chat listener and relay connection**
   (all three: "a duplicate-side-effect bug, not an optimisation"). Built in this change (see Decision).
2. **S3 before S1: route approvals, cancels and steering to the lease holder through the shared SQLite bus** as an
   input row, never a reject (Opus, Sol): a rejected approval stalls the drain. Checked on main: approve, reject,
   cancel and pause already are signal rows any process writes and the lease holder applies
   ([plugins/runs/README.md](../../plugins/runs/README.md), "Signals are rows"), so S3 shrinks to steering and queued
   input for a turn the old server still drives (⚠ not checked: whether a steer sent to the new server reaches it).
3. **Rollback of the listener swap**: if the successor dies between the old server's release and its own bind, nobody
   listens (Opus, Flash). The successor acknowledges its bind; without it within 10 s the old server binds again.
4. **"Old is gone" by lease expiry or a generation number, not only by pid** (Opus: pids are reused).
5. **Serialize per session**: no new CLI turn on a session whose CLI turn the old server still runs (Opus).
6. Then S1 (step-boundary handoff of native turns), then S4 (2 generations; coalesce queued deploys to the newest, Sol).
7. Close WebSockets with 1012 (Service Restart) instead of 1001 (Opus, minor).

Disagreement kept: Flash scores 6 because the 15 min cap still interrupts external CLI turns (their in-turn work is lost)
and wants the keeper sooner; Opus and Sol agree to defer the keeper until a measured CLI drain blocks deploys. All seats
dropped their round-1 fd-passing (SCM_RIGHTS) and permanent front process for now.

Risks the seats named that stay open: schema migrations run by the successor while the old server still writes need
expand/contract (Opus, Sol); under systemd/launchd the unit's cgroup kill takes CLI children with it (Opus; already a
`DEFERRED` row); duplicate side effects of a resumed step need idempotency keys (all).

## Decision

1. Answer to the owner: yes for native turns, which can move to the new server at the next committed step within
   seconds (S1). External CLI turns cannot move without a keeper process; until a measured drain makes it worth it,
   they finish on the old server.
2. Built now: S2. `RuntimeShape.release` closes a background scope holding `triggers.run`, `chatBridge.serve` and
   `relay.serve`, so the handed-off server stops firing and answering the moment the successor takes the port
   (`packages/runtime/test/serve-release-background.test.ts`, failing before, passing after).
3. Next slices, in order, each small: S3 steering and queued input for a turn the old server drives; listener rollback; generation number in
   `serve.lock`; per-session serialization; S1 step-boundary handoff; S4 two generations.

## Round 1 prompt (neutral, no word of our design)

```text
Answer from knowledge only; do not run commands or edit files. Keep the answer under 450 words, numbered. Mark anything you are unsure of as (unsure).

Product need. One person runs a long-lived local server (Node, macOS or Linux, sometimes under systemd/launchd, often not) that hosts AI coding-agent sessions. A session turn is either (a) an in-process agent loop: model calls and tool calls, each step journaled in SQLite with leases and fencing epochs, so a crashed turn can be resumed by another process from the last committed step; or (b) a child process running a third-party CLI agent (Claude Code / Codex style) that streams JSON on stdout; it can resume its own session by id on a NEW turn, but killing it mid-turn loses that turn's in-progress work. Clients are browsers on WebSocket with resumable event cursors, and a CLI. Turns can last 1-30 minutes.

The person ships new builds of the server many times a day and wants zero interruption AND a fast switch: "start a second server that progressively takes over, with a handshake, and the old one exits once nothing ongoing is left, everything transferred". The port must stay the same.

Questions:
1. Which 3-5 systems solved progressive process handover best (e.g. nginx/HAProxy reload, Envoy hot restart, Erlang/OTP hot code load, systemd socket activation, Temporal worker versioning, Cloudflare Workers gradual deploys, others)? What exactly to copy from each, what to skip.
2. Can in-flight work MOVE to the new process? Separately for (a) journaled in-process loops and (b) external CLI children: fd/socket passing, reparenting, PTY handoff, a keeper/supervisor process, checkpoint-and-resume. What must stay on the old process, and why?
3. The handshake, step by step: who owns the listening socket when, how new work is routed, how ownership of each in-flight unit transfers, when the old process exits, what happens if the new one crashes during handover.
4. One idea we would not think of.
5. The top 3 risks.
```

### Round 1 — Claude Opus 5.5 (Claude A account)

OUGABOUGA

**SHOWCASE**

**1. Systems to copy**

1. **nginx / HAProxy**: the new process inherits the listening socket's file descriptor, and the old one drains. HAProxy's `-x` option fetches listen sockets from the old process over a Unix socket (SCM_RIGHTS). Copy: pass the fd and drain. Skip: `SO_REUSEPORT` handover, because it can drop connections and behaves differently on macOS (unsure).
2. **Envoy hot restart**: generations talk over a Unix domain socket (UDS) with an epoch number, a drain period and a hard parent-shutdown timeout. Copy: the epoch, the UDS handshake and the deadline. Skip: the shared-memory stats.
3. **Erlang/OTP**: old and new code run side by side, and a process moves to new code only at its next fully-qualified call. Copy: **finish the current unit on the old process, start the next turn on the new one.** Skip: real hot code loading in Node.
4. **Temporal worker versioning**: each workflow is pinned to a build or set to auto-upgrade, and resume works by replaying the journal. Copy: a `build_id` and a pin policy on each session or turn.
5. **systemd fd store / socket activation**: the manager keeps the fds alive across restarts. Use it as an optional layer only, because you often run without systemd.

**2. Can in-flight work move?**

1. **(a) Journaled loops: yes.** The old process yields at the next step boundary: it commits and releases its lease. The new process takes the lease at epoch+1. Three things can't move: a model stream that is still open (TCP/TLS state can't move), an unfinished tool side effect, and any tool subprocess. Let the current step finish on the old process.
2. **(b) CLI children: not without a keeper.** If the server dies, the child gets reparented to init or launchd. The new server then can't `waitpid` it or get its exit code. `PR_SET_CHILD_SUBREAPER` exists on Linux only. Node can pass only sockets and servers as handles, not arbitrary pipe fds (unsure). PTY handoff runs into the same problem.
3. Fix: a **tiny, rarely-updated keeper (shim)** per child, like `containerd-shim` or tmux. It owns the child, appends stdout to a file with byte offsets, and serves it over a UDS. Any server can reattach, so handover becomes trivial.
4. Without a keeper, the old process keeps the child until the turn ends. The reasons are parenthood, the pipe, and its in-memory parser state.

**3. Handshake**

1. The new process boots and checks itself. It connects to `ctl.sock` and sends `HELLO{build, schema, epoch}`.
2. The old process sends the listen fd over SCM_RIGHTS. The new one starts accepting, and the old one stops accepting but **keeps its copy of the fd**.
3. The new process sends `COMMIT` once it has been healthy for N seconds. If the control socket drops before `COMMIT`, the old process accepts again (rollback).
4. After `COMMIT`, the old process is DRAINING. New turns go to the new process. The old one closes its WebSockets with close code 1012 (Service Restart), and clients resume from their cursor on the new process.
5. Ownership: SQLite holds an `owner_epoch` for each session. The new process takes (a) turns at step boundaries and (b) turns when each turn ends. Until then it forwards events for old-owned sessions from the event log, or proxies them over the UDS.
6. The old process exits when it owns nothing, or at the deadline (30 min plus margin). If it hits the deadline, it hands children to keepers or kills them.
7. If the new process crashes after `COMMIT`, leases expire and the next process takes over. Supervise with a stable launcher so the port gets rebound.
8. Under systemd, set `KillMode=process` and update `MAINPID` (unsure about the launchd equivalent).

**4. Idea you might not think of**

1. Keep the UDS handover path and the cursor-resume path warm. Have the old process run a forced 1012 reconnect on a few clients, and replay a real journal tail through the new process read-only, before `COMMIT`. A handover protocol that only runs at deploy time decays quietly.

**5. Top risks**

1. **Version skew.** Two builds share one SQLite database and journal, so you need expand/contract migrations and versioned step formats. Otherwise a resume replays wrongly.
2. **Duplicate side effects.** Fencing protects your database, not shell commands or git pushes. A resumed step can repeat an external action, so you need idempotency keys or an intent-then-confirm journal entry.
3. **Generation pile-up and orphans.** Fast deploys stack draining processes that hold 30-minute CLI turns. A systemd cgroup kill or a plain service stop takes the children with it. Cap live generations at 2–3 and decide what happens to children explicitly.

**FEEDBACK NEEDED**

1. Is a separate keeper/shim process acceptable? It decides whether (b) can move at all.
2. Are tool side effects idempotent today?

### Round 1 — GPT 6.2 Sol (Codex)

OUGABOUGA

**SHOWCASE**

1. **Four patterns to copy.**
   1. **NGINX** validates the reload, starts new workers, and drains old ones. Skip forced shutdown deadlines for active turns.
   2. **systemd socket activation** keeps the listener outside the replaceable process. Skip a mandatory service-manager dependency.
   3. **Temporal Worker Versioning** pins workflows to compatible worker versions. Copy that rule for turns. Skip running Temporal.
   4. **tmux** keeps processes alive while clients detach and reattach. Copy that ownership model. Skip PTYs for JSON stdout.

2. **What moves.** A journaled loop can resume on the new worker at a committed step boundary. During a planned handover, outstanding model and tool calls finish on the old worker. A directly spawned CLI should finish under its original owner. Its session ID resumes a future turn. Passing FDs can preserve a socket, pipe, or PTY. TLS and parser buffers stay in process memory, and OS reparenting changes who reaps the child. Have a long-lived keeper spawn CLI children, read stdout, journal events and exit status, and relay input and cancellation.

3. **Handshake.**
   1. A stable local front end owns the public port and WebSockets throughout. Start the new worker on private IPC and check readiness and journal compatibility.
   2. Atomically switch new-turn admissions. Route approvals, input, and cancellation to each turn’s current owner.
   3. At each compatible checkpoint, pause the old loop and transfer its SQLite lease and increment its fencing epoch in one transaction. Fence commits and events by epoch. Keeper-owned CLI turns continue independently. Exit the old worker after its remaining leases, children, and pending writes clear.
   4. If the new worker crashes before cutover, the old one keeps admitting turns. After cutover, route back to the old worker or restart the last healthy build. Reclaim journaled turns after confirmed death or lease expiry. Keeper-owned children keep running. Disconnected clients replay from their cursors.

4. **Move long model calls into the keeper too.** Journal an operation ID before dispatch and spool the stream under that ID. A replacement worker can attach to the same live call mid-step, even during a slow response.

5. **Top three risks.**
   1. **Duplicate side effects.** SQLite fencing protects commits. Use downstream idempotency keys or reconcile ambiguous tool outcomes before retry.
   2. **Broken rollback.** Keep journal, schema, and event formats compatible across both builds.
   3. **Stranded CLI turns.** Pinned turns can outlast several deploys. Keep the keeper outside either worker generation’s service-manager kill scope.

### Round 1 — DeepSeek 4.1 Flash (OpenCode Go)

1. Best precedents: (1) nginx/HAProxy graceful reload: copy inherited listen fd, new workers accept, old workers drain; skip master/config complexity. (2) systemd socket activation: copy permanent fd owner/passing; skip systemd dependency. (3) Envoy hot restart: copy drain + state/stat handoff discipline; skip shared-memory machinery. (4) Erlang/OTP: copy supervised turn actors and checkpoint/state migration; skip VM hot-code loading. (5) Temporal worker versioning: copy build-version routing and old-worker drain; skip full workflow server. Cloudflare gradual deploys: copy canary routing only.

2. In-flight movement:  
   (a) Journaled loops: not live heap; checkpoint-and-resume only. Old stops at a committed step; new claims with higher fencing epoch and resumes. Old must stay until it stops committing/releases leases.  
   (b) External CLI children: do not move. SCM_RIGHTS can pass connected sockets/PTY master fds, but cannot change parentage; child remains tied to old or a keeper. Third-party mid-turn state is not checkpointable. Keep on old (drain) or under a permanent keeper that proxies stdout. Killing loses the turn. Must stay old/keeper until child exits. PTY handoff differs by OS/terminal stack (unsure on macOS edge cases).

3. Handshake: new starts and authenticates on a private control socket. Old stops accepting, sends listen fd via SCM_RIGHTS plus DB/build info, but keeps a duplicate fd open. New starts accepting and ACKs. Old marks draining; new work goes to new. Clients reconnect/continue via cursor. Journaled turn: old stops at step boundary; new acquires lease with higher epoch; old is fenced. External child: old/keeper drains it; no transfer. Old exits when no leases, no child processes, and WS drains. If new crashes before ACK, old resumes accepting with its duplicate fd; journaled turns expire/reclaim; external children unaffected. After ACK, a new crash means old should already be gone or must be quickly restartable.

4. Idea not obvious: a tiny permanent “turn keeper” owns the listener, PTY children, and event outbox; server builds are disposable control planes. Restarts then never threaten CLI children or accept continuity.

5. Top risks: fencing/split-brain causing duplicate journal commits; orphaned CLI children/PTY fd leaks/lost turns; listener handover race or new-crash-with-no-acceptor. SQLite migration/two-writer contention and long drains are close seconds.

## Round 2 prompt (our default; each seat also got its own round-1 answer)

```text
OUR DEFAULT (topic: progressive server handover).
Already built: the new server boots its whole runtime first, then asks the old pid (signal) to close its listener and retries bind for 10 s (no fd passing: Node offers SO_REUSEPORT only on Linux and no generic fd passing without a native helper). The old one closes WebSockets with 1001 (clients resume from cursors, events replay through a shared SQLite bus), then finishes EVERY turn it holds a lease on, native or CLI, and exits; at a 15-min cap it interrupts the rest and the new one resumes them from the journal once the old pid is gone.
Proposed next, in order:
S1. Step-boundary handoff for native turns: at handover the old process lets each native turn finish its current step (model call or tool call), commits, releases the lease; the new process claims it at epoch+1 and continues. Native turns move within seconds instead of minutes.
S2. Old process stops triggers, schedules and the chat listener at handover (today both run them during the drain).
S3. The old process forwards new input for a turn it still runs (approval, cancel, steer) — or the new one rejects with "finishing on the previous server".
S4. Cap live generations at 2: a third takeover waits until the oldest exits.
Deferred: a tiny long-lived "turn keeper" process that owns each external CLI child and spools its stdout, so CLI turns move too and the old server exits at once; build it only when measured CLI drains are long enough to matter. A permanent front process owning the port: rejected for now (one more process to update and supervise).

Answer: 1. What would you change in our default (ranked)? 2. What in your own round-1 answer do you now drop, and why? 3. Anything in our default that is wrong or risky? 4. Score our default /10.
```

### Round 2 — Claude Opus 5.5 (Claude A account)

OUGABOUGA

**SHOWCASE**

**1. What I would change (ranked)**

1. **Ship S2 first.** Both processes fire triggers, schedules and the chat listener during the drain. That is a duplicate-side-effect bug, not an optimization. Fence each schedule fire with a SQLite claim row of `(trigger, slot)`.
2. **Ship S3 next, as "forward".** Today, an approval or cancel that reaches the new server for a turn the old server runs can be lost or applied twice. Route it through the shared SQLite bus as an input row that the lease owner consumes. That gives you forwarding without a new RPC.
3. **Add rollback to the listener swap.** Right now the old server closes its listener before the new one has bound. If the new one fails to bind or crashes, nobody listens. The new server should acknowledge the bind, by file or signal. With no acknowledgement within 10 s, the old server listens again.
4. **Detect "old is gone" by lease expiry or epoch, not pid.** Pids get reused, so a pid check can make the new server wait forever or resume early.
5. **Serialize per session.** The new server must not start a new turn on a session whose CLI turn the old server still holds. Two CLI resumes of the same session id corrupt it.
6. Then S1, then S4.
7. On Linux, use `reusePort` so the swap has no gap. Keep close-then-bind on macOS.

**2. What I drop from round 1**

1. SCM_RIGHTS fd passing. Node needs a native helper for it, and the gap is milliseconds because the new server boots fully first.
2. Proxying events over a Unix socket. Your shared SQLite bus already covers it.
3. The `COMMIT` health hold. The rollback in 1.3 covers it for less.
4. The 30-min deadline. Your 15-min cap is fine.

**3. Wrong or risky**

1. ⚠ The new server boots first and may run SQLite migrations while the old one still writes. Migrations must be expand/contract, and journal steps need a version.
2. ⚠ Under systemd, starting the new server outside the unit, or restarting the unit, kills the cgroup, CLI children included. launchd `KeepAlive` can respawn the old server. Document which supervisor owns the swap.
3. ⚠ A signal-only handshake carries no generation number. A stale signal can kill the wrong generation. Write `{pid, generation}` to a lockfile and check it.
4. Minor: close WebSockets with 1012 (Service Restart), not 1001.
5. Deferring the keeper and rejecting a front process: I agree with both.

Score: 7/10

**FEEDBACK NEEDED**

1. Do migrations run automatically when the new server boots?
2. Who starts the new server under systemd or launchd: the unit, or a manual command?

### Round 2 — GPT 6.2 Sol (Codex)

OUGABOUGA

**SHOWCASE**

1. **Changes, ranked**
   1. **Ship S2 first.** Boot the candidate with intake disabled and check SQLite schema and event compatibility before startup writes. Serialize promotions and fence old admissions, triggers, schedules, and chat intake. Keep the old process alive until the candidate binds and passes a health check. If promotion fails, let the old process reclaim authority, rebind, and resume intake.
   2. **Ship S3 before S1.** Queue approvals, cancels, and steering in SQLite with command IDs. Let the turn’s lease holder consume them. Rejecting an approval can stall the drain. Make 15 minutes a drain alert and reserve forced termination for explicit cancellation.
   3. **Then ship S1.** Commit the checkpoint and release its lease in one transaction. Claim at epoch + 1 and fence writes and events. Recover by turn lease expiry or confirmed owner death. Use idempotency keys or reconcile ambiguous tool outcomes before retrying.
   4. **Keep S4.** Coalesce waiting deploys to the newest build. Measure how long CLI drains block deployments and use that to decide when to build the keeper.

2. **What I’d drop from round 1.** Defer the permanent front while clients can tolerate a brief reconnect gap. Defer the CLI keeper until drains regularly block deploys. Drop model-call spooling for now. It adds another live stream to supervise, and S1 already transfers work at committed boundaries.

3. **What’s risky**
   1. ⚠ Close-then-bind creates a window where connections can fail, even on a successful rollout. WebSocket 1001 forces a reconnect. Cursor replay restores events after clients reconnect.
   2. ⚠ S1 can still take minutes. Its latency depends on the current model or tool call reaching a safe checkpoint.
   3. ⚠ Killing a CLI child loses the active turn. Its session ID resumes a future turn. A keeper lets the new server attach while the same child keeps running.

4. Score: 7/10

### Round 2 — DeepSeek 4.1 Flash (OpenCode Go)

1. Ranked changes: (1) Fix the CLI cap first: never interrupt external CLI children and claim they will “resume from journal.” Their mid-turn work is not journaled. Either let the old process stay until CLI children exit, or move the keeper forward and proxy PTYs/stdout. Cap only native journaled turns. (2) Make listener handover crash-safe: old closes listener only after new ACKs “bound and serving”; if new dies before ACK, old must re-bind and resume accepting. Better: use systemd/launchd socket activation or a helper/front process where available, because no-fd-passing means an accept gap and a new-crash hole. (3) Do S1 before S2/S3: native step-boundary transfer is the main win. (4) Then S2, S3, S4. Ensure old stops claiming new native turns immediately at handover.

2. I drop SCM_RIGHTS listener passing as the default requirement. It is not practical in pure Node without a native helper or platform socket activation. Keep it as an optional fast path. I also drop the implication that external CLI children can be handed over; they must stay with old or a keeper.

3. Wrong/risky: the 15-min CLI interruption loses turns; the listener close/bind gap violates “zero interruption”; if new crashes after old closes the listener, old has no described fallback listener; shared SQLite event bus with two writers risks contention/replay races; S3 rejecting input may strand users; S4 waits can hang forever if an old CLI child never exits.

Score: 6/10
