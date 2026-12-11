# Agents as players of a thread: subagents, swarm workers, and the multiplayer surface (2026-12-08)

Owner ask (2026-12-08, through the web-ux lead), verbatim: "Could (should?) subagents, or a swarm's agents, be
players of the parent thread, reusing the multiplayer features, so they could comment etc.? Not sure it's worth it."

Status: `DECIDED` 2026-12-08 (Opus council seat, folded in §2): build C1 only; C2 and C3 are `DEFERRED` rows in
[plans/31](../../plans/31-deferred.md). Design only, nothing built. Verified against main `190c0f28` on 2026-12-08.
Related: the swarm plan (`85ede846bdc2`, retired; the fan-out this would show),
[multiplayer UX](../../plans/work/multiplayer.md), [delegation](../../plugins/delegation/README.md),
[participants](../../plugins/participants/README.md), [presence](../../plugins/presence/README.md),
[comments](../../plugins/comments/README.md), [agent-mail](../../plugins/agent-mail/README.md).

**Answer in one line.** No full players. Children stay nested runs that speak in their own thread, and the parent gets
one cheap multiplayer surface now: their presence in its watcher stack (`S`, no tokens, C1). The other two — an
`@mention` that steers a live child, and milestone comments — stay deferred until a measured need (§2, §7). The lead
stays the only voice in the main timeline, and no agent ever approves, denies or sends as a person.

A council seat scored the first draft 6/10 and 8/10 once the C1 source and the per-child permission rule were fixed
(§2). Its findings are the amendments below.

## 0. What exists today (verified at main `190c0f28`)

| Piece                         | What it does today                                                                                                                                                                                                                                                          | Where                                                                                                                                                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A delegated child             | Its **own thread** with its own turn: `threads.create` + `messages.send` + `agent.run`, in the background; the coordinator ends its turn and is woken by one report message "Subagent results" posted by the trigger participant                                            | [delegation README:3-27](../../plugins/delegation/README.md), `delegation.report` in `plugins/delegation/src/contracts.ts:100`                                                                                                 |
| How the parent shows children | A folded dock row per still-working child (fold, spinner, task title, model, elapsed, "↗" to its thread; open: its tool calls, its last message, Open beside, Stop subagent behind a person's dialog) and one quiet "Subagent run completed" notice per child that reported | `plugins/delegation/src/ui/subagent-rows.ts:26-40`, `plugins/delegation/src/ui/results-notice.ts:14-22`                                                                                                                        |
| Inline child runs             | `runChild` children of one run (same thread, `parentRunId`), listed by `runs.children`; the durable saga machinery, not a UI voice                                                                                                                                          | `plugins/runs/src/children.ts:14-27`, `plugins/runs/src/contracts.ts:539`                                                                                                                                                      |
| Caps                          | 8 tasks per call, 8 unreported children per thread, depth 2; the planned swarm raises the fan-out to 15 with its own loop                                                                                                                                                   | `plugins/delegation/src/plugin.ts:169-171`, the swarm plan §0 D3                                                                                                                                                               |
| Participant identity          | Every id has a profile: `agent:<preset>`, `run:<id>`, `trigger:<id>`, `human`, `device`, `peer`, `service`; one resolved name/kind/colour/avatar for every renderer                                                                                                         | [participants README](../../plugins/participants/README.md)                                                                                                                                                                    |
| Agent naming inside a thread  | Presence names the agent, not the run ("its agent", D47), shows what it does ("waiting for approval") and where it runs; a subagent is meant to read as its parent's agent                                                                                                  | `plugins/presence/ui/watching.js:14-40`, [VISION 33](../../VISION.md) (`○`, missing: follow and mention bound to the agent rather than its run)                                                                                |
| Presence scope                | **Per thread.** A run of _this_ thread appears (`source: 'run'`); a child's run lives in the child's thread, so the parent's watcher stack shows the lead and no children (C1 folds them in, §4)                                                                            | [presence README](../../plugins/presence/README.md) §Participants                                                                                                                                                              |
| Mentions                      | A message or comment `@name` creates a `mentioned` inbox row for the mentioned participant, **human or agent**, never the author; waking an agent on it is a **trigger**, not the default                                                                                   | [inbox README:62, :351](../../plugins/inbox/README.md), `plugins/inbox/src/mentions.ts:1-40`, `plugins/triggers/README.md:47`                                                                                                  |
| Comments                      | People's discussions anchored on a message, one level deep, resolve/reopen, mentions to the inbox. Stored in the comments plugin's own table, **never in the thread's messages, so no agent context reads them**                                                            | [comments README:3-8](../../plugins/comments/README.md), `plugins/comments/src/plugin.ts:12-17`                                                                                                                                |
| Agents messaging              | `agents.send { to: agent:<id> \| thread:<id> \| run:<id> \| human:<id>, body, wake }` posts into that thread and can wake it (`agent.steer` on a live turn, `agent.run` otherwise), with queued → delivered → read → answered                                               | [agent-mail README](../../plugins/agent-mail/README.md)                                                                                                                                                                        |
| Approval                      | `runs.approve`: "the approver is the calling participant"; the product rule is that approve, deny and send stay human-only                                                                                                                                                  | `plugins/runs/src/contracts.ts:306-315`, [AGENTS.md golden rule 12](../../AGENTS.md), [31-deferred OPEN "a lead agent answering a child's question for its person"](../../plans/31-deferred.md#child-threads-and-auto-archive) |
| Web cost of a new surface     | Entry budget 75 100 B gz with ~100 B of headroom: a new row must be a lazy island, as `subagent-rows` already is                                                                                                                                                            | `apps/web/src/bundle-size.ts:908`, `:712`                                                                                                                                                                                      |

Two facts follow, and they bound the whole question:

1. **The plumbing for "agents as participants" already exists.** Agents are participants with profiles, presence and a
   mention route today. What does _not_ exist is a child **speaking in the parent's conversation**: a child posts only in
   its own thread, except for the single trigger-authored report.
2. **Speech and wake are already separate.** A message posted into a thread does not wake anyone; a wake is an explicit
   `agent.run`/`agent.steer` (or a trigger). That separation is the room this decision needs — the phrase "they could
   comment" mixes the two.

## 1. Outside read, rephrased (round 1)

Neutral description sent (no repo names, no maocode words; reproduced verbatim in Appendix A), two fresh DeepSeek 4.1
Flash seats on different accounts (`lead-tools/briefs/flash-seat.sh`): mathias and alex. Both answer "no" to full
players, and both land on a scoped middle. Answers recorded verbatim, including the truncation:

### Seat 1 — opencode-go-mathias (verbatim, 1 449 chars, output cut mid-answer at the token cap)

```text
**Recommendation:** do **not** make helpers full participants. Use a **nested-by-default, participant-lite** model: helpers are scoped sub-runs of the lead, with aggregated status and an inspectable run log, but they do **not** get top-level chat messages, independent unread state, ambient presence, or unrestricted @mentions. The lead remains the only conversational voice. Helpers can be @mentioned only as a scoped, budgeted, one-shot command, and their output is folded into the lead’s report unless the user explicitly expands it.

## 1. Products to adapt, and why

| Product / pattern | Why it is close | Best UX lesson |
|---|---|---|
| **GitHub Copilot coding agent / GitHub “Agent HQ” style agent tasks** | Async coding agents with status, artifacts, PR/review flow, and multiple agents working under one task. | Human approval and artifact-based handoff are the right boundary. |
| **OpenAI Codex cloud** | Parallel background tasks with queued/working/blocked/done states, logs, isolated workspaces, and PR handoff. | A compact task/status list scales better than a chat room full of agents. |
| **Devin in Slack** | Agent is @mentionable in a thread, has status while working, and can reply concisely in context. | @mention as explicit invocation and thread-scoped context are good; per-agent bot identity is not. |
| **Claude Code subagents** | Lead delegates to short-lived, narrow helpers; helpers do not pollute the main transcript,
```

### Seat 2 — opencode-go-alex (verbatim, 7 319 chars)

```text
**Short answer:** don’t make helpers equal participants in the main conversation. Make them **first-class but scoped workers**: named, status-bearing, expandable into nested subthreads, with @mentions allowed as explicit “wake” actions. The lead agent remains the only default voice in the main thread; helpers post only in their own scope or as structured escalation/approval cards, and their output rolls up through the lead.

This gets trust and debuggability without turning a 15-helper run into a noisy, token-burning group chat.

## 1. Closest existing products to adapt, and why

No product does exactly this, but these four are the best UX donors:

1. **Slack** — best model for threads, @mentions, presence/status, bots, and notification preferences.
   Why: people already understand “main thread + side threads + mention to wake + mute/follow.”

2. **GitHub pull requests / Actions checks / review threads** — best model for nested work, status checks, artifact-linked comments, and human approval gates.
   Why: work is tied to diffs/commands/results, not free chat; logs collapse; approvals are explicit.

3. **Linear** — best model for multiple concurrent workstreams and a “what needs me?” inbox.
   Why: sub-issues, status, assignee, activity log, snooze, and triage are exactly the multi-conversation problem.

4. **Claude Code subagents / Codex / Cursor background-agent UIs** — best model for short-lived nested agent runs.
   Why: the lead spawns helpers, helpers produce summaries/tool traces, the main transcript stays clean, and the UI can collapse/expand runs.

## 2. What to copy and what to skip

### Slack
**Copy**
- Threads as scoped side conversations: main conversation stays lead-only; helpers get nested threads.
- @mention as an explicit wake/interrupt signal, not ordinary text.
- Presence/status as ambient state: running, blocked, needs approval, done, failed.
- Follow/mute/subscribe per thread; notify only on mentions, blockers, approvals, failures.
- Message cards/unfurls for structured events instead of free-form helper chatter.

**Skip**
- Helpers as full bot members posting freely in the main channel.
- Typing indicators and always-on “presence” that imply a human-like participant.
- Every message waking a bot; that is the token-cost trap.
- Channel-per-helper sprawl.

### GitHub
**Copy**
- Per-helper status/checks: started, running, failed, passed, needs review.
- Collapsed logs/traces; expand only when needed.
- Artifact-linked comments: comment on a diff, file, command, test result, or plan, not just the chat.
- Human-only approval gates for risky actions: edits, commands, merges, deletes, external calls.
- Notification rules: notify on “review requested,” “mention,” “failed check,” not every update.

**Skip**
- Full PR/branch ceremony for every helper. Most helpers are minutes-long tasks, not reviewable pull requests.
- Email-style firehose notifications.
- Treating every helper as a formal reviewer.

### Linear
**Copy**
- Conversation as the top-level work item; helpers as sub-items/tasks with status and owner.
- A global “needs you” inbox across conversations: approvals, blocked questions, failures, mentions.
- Snooze, priority, unread/needs-attention badges, and activity log.
- Lead owns helpers; helper is not an independent assignee who can demand human attention.

**Skip**
- Heavy issue-tracker fields and manual grooming.
- Too many statuses. Keep it to running / blocked / needs approval / done / failed.
- Making humans manage a mini project board just to talk to an agent.

### Claude Code / Codex / Cursor background-agent UIs
**Copy**
- Nested run tree: lead run → helper runs → tool calls/artifacts.
- Helper name, role, status, duration, token/usage, and stop/pause controls.
- Lead summarizes helper results into the main thread.
- Approval prompts tied to the exact command/edit/diff.
- Collapsible raw trace for debugging.

**Skip**
- Raw terminal/tool output as the conversation.
- One flat transcript where lead and all helpers are equal authors.
- Helper-to-helper free chat. Route coordination through the lead or structured artifacts.

## 3. The usual way to make this good, step by step

1. **Define the social model.**
   Lead = only default main-thread voice. Helpers = scoped workers with names/roles/status. Humans = approvers. No helper can approve or deny anything.

2. **Model helpers as runs/subthreads, not participants.**
   Each helper has: name, role, parent lead run, status, scope, transcript, artifacts, cost, expiry. Done helpers collapse into a summary. Active/blocked helpers surface.

3. **Separate display events from wake events.**
   Status changes, progress, and logs are cheap UI events. Only explicit mentions, approvals, blockers, and checkpoints should wake an agent. Batch and debounce. Show token/usage impact for pokes.

4. **Make main-thread messages lead-only by default.**
   Helpers can post in their own subthread or emit structured cards: question, blocker, artifact, approval request. The lead rolls up summaries. This prevents helper spam and avoids waking other helpers.

5. **Design @mentions carefully.**
   In a helper subthread, @helper is an explicit wake. In the main thread, @helper should expand/route to that helper’s context, not silently wake it; if the helper is idle, show “wake helper” with cost. Disable helper-to-helper mentions or route them through the lead.

6. **Build a human approval system.**
   Approval cards include action, command/diff, risk, requester, scope, expiry. Only humans approve/deny. Lead may triage/escalate, but never accept on the human’s behalf. Put approvals in a global inbox, not buried in a thread.

7. **Add a “needs you” inbox and per-conversation badges.**
   Categories: approval needed, blocked question, failed run, mention, done. Sort by blocked/age. Phone: bottom sheet or inbox tab. Desktop: side panel. Same information architecture on both.

8. **Use progressive disclosure for scale.**
   Show active + blocked helpers first; group by role/status; collapse done helpers; “12 more” for the rest. No hover-only UI. No separate helper window required. Helper presence should be a status chip/tray, not a participant list.

9. **Set lifecycle and guardrails.**
   Helpers auto-expire; subthreads archive after done; summaries persist. Rate-limit wakes, cap active helpers, show budgets, and allow stop/pause. Test with 5–15 helpers and measure main-thread message count, token spend, time-to-approval, and missed approvals.

## 4. One idea you probably wouldn’t think of

**Make helper coordination artifact-based, not chat-based: a shared blackboard plus “paid pokes.”**

Helpers don’t chat with each other or post freely. They write typed objects to a shared blackboard: questions, plans, diffs, test results, blockers, handoffs. The lead and humans subscribe to artifact changes. Presence is shown as a resource/status meter, not messages. @mention becomes a **paid page** with a visible wake budget: if the helper is idle, the mention queues or asks for confirmation and shows the token cost.

This directly solves the three hard constraints: helpers are numerous and short-lived, the main thread stays quiet, and waking an agent becomes an explicit, budgeted action rather than a side effect of conversation.
```

### What the two answers agree on (and what I take)

| Point                                                                      | Both seats                                                                                                                                 | What I keep                                                                                                 |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Helpers as equal participants in the main conversation                     | No                                                                                                                                         | No full players (drops option B)                                                                            |
| Lead as the only default voice in the parent timeline                      | Yes                                                                                                                                        | Yes: the dock rows and the report notice stay the parent's child surface                                    |
| Named, status-bearing children                                             | Yes                                                                                                                                        | Yes: presence in the parent's watcher stack (today's presence is per thread, so a swarm shows 0)            |
| `@mention` = explicit, priced wake                                         | Yes ("one-shot command" / "paid page")                                                                                                     | Not built: C2, deferred with its two conditions (§7)                                                        |
| Comments attached to artifacts (diff, command, test) rather than free chat | Yes                                                                                                                                        | Not built: C3, deferred; the anchor rule stays if it ever is (§7)                                           |
| Approvals human-only                                                       | Yes, both, strongly                                                                                                                        | Yes: unchanged, and no agent inbox sender                                                                   |
| Separate cheap display events from expensive wakes                         | Alex explicit, Mathias implied by "budgeted"                                                                                               | Yes: posting is free, waking is the priced action                                                           |
| Divergence                                                                 | Mathias: an @mention is a one-shot command, output folded into the lead's report. Alex: artifact blackboard, paid pokes, helper subthreads | I take Alex's anchors and Mathias's fold: a child's speech stays one line in the parent, never a transcript |

Neither seat was shown maocode, so the fact that both independently said "nested runs + mentions as explicit wakes"
is the strongest evidence in this doc for option C.

## 2. Council: the Opus seat (2026-12-08)

One Opus seat reviewed this doc read-only through the `ask-council` skill, given this file and the plugin sources above,
no product code. Its findings, near verbatim (the wording kept where it carries the decision), each re-verified against
main `190c0f28` for this revision:

1. **Decision: build C1 only (child presence in the parent).** C2 (`@mention` steers a child) and C3 (milestone comments)
   become `plans/31` `DEFERRED` rows, waiting for a measured need. C2 is also blocked until a mention binds to the agent,
   not its run.
2. **C1 source: delegation `byParent` rows + `runs.get` (state, title, model).** Do **not** use `delegation.activity`: it
   scans 20 × 500 messages per child (`plugins/delegation/src/plugin.ts:147-148`, `:596-627`).
3. **`presence.changed` must follow child runs:** fold the parent→child map into the filter at
   `plugins/presence/src/plugin.ts:312-317`.
4. **Permissions: per child, check read access as the caller.** A viewer who cannot read a child sees only an "N workers"
   count (the lead's decision).
5. **Never put `lastMessage` or any child text into presence** (presence views are agent tools, so it is an injection
   path): name, kind and state only.
6. **From 4 children up, group them into one "N workers" entry with no join/leave notices.** Children do not count
   against `maxWatchers`.
7. **If C2 is ever built:** the mention route passes `wake: false` by default (`agents.send` wakes by default,
   `plugins/agent-mail/src/contracts.ts:94`), plus a dedupe with the inbox mention row.

Score: **6/10 as written → 8/10 with items 2-4.** The source and the per-child permission rule were the two real defects
(item 1 alone would have shipped a message-scan per heartbeat and a viewer reading children they cannot open); the
grouping rule is the noise fix. §4 (C1), §5 (cost) and §6 (risks) carry the amendments; §7 records the two deferrals
with their reopen conditions.

## 3. Replicate-best: what the best products actually do

| Product                         | What it does with the worker                                                                                                                                                                                                                                                                                                                              | What to copy                                                                                    | What to skip                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Slack / Discord bots**        | A bot is a member with its own name and avatar, joins channels, posts, is mentioned; Discord bots usually answer only when addressed                                                                                                                                                                                                                      | Named identity, mentions as routing, presence/status, per-channel mute                          | Free posting in the channel; typing indicators that pretend to be a person; one channel per helper         |
| **GitHub Copilot coding agent** | Assign an issue → it works on its own branch, opens a PR, comments in the PR, asks for review; the person merges ([blog](https://blog.github.com/ai-and-ml/github-copilot/assigning-and-completing-issues-with-coding-agent-in-github-copilot/), [docs](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/kick-off-a-task)) | The worker speaks _on the artifact_ (the PR), the human owns the merge; one status per task     | Treating every helper as a reviewable PR                                                                   |
| **Devin in Slack**              | A bot in a channel thread; a session per thread; replies in Slack go to the session; tagging it in an old thread starts a new session ([release notes](https://docs.devin.ai/release-notes/overview))                                                                                                                                                     | Thread = session scope; concise in-context replies; a person can address the worker by tag      | Per-agent bot identity for every worker; a session per mention                                             |
| **Linear agents**               | Agents are first-class users (own token, assignable/mentionable scopes) _and_ work is **delegated, not assigned**: the human stays the accountable assignee ([Linear](https://linear.app/now/our-approach-to-building-the-agent-interaction-sdk))                                                                                                         | The one idea to lift: identity + mention now, accountability never; the human stays at the root | A second identity model for agents (maocode already has `agent:<id>`, chain)                               |
| **Cursor background agents**    | Started from the IDE or by mentioning `@Cursor` in Slack, then tracked in a dashboard ([changelog](https://cursor.com/changelog/1-1), [forum](https://forum.cursor.com/t/cursor-is-now-available-in-slack/106350))                                                                                                                                        | A compact list of runs with state, one open action each; mention triggers work                  | Chat as the primary status surface                                                                         |
| **Claude Code subagents**       | Hidden, own context, returns one summary; the main transcript stays clean ([docs](https://code.claude.com/docs/en/sub-agents))                                                                                                                                                                                                                            | A child's output is folded, not replayed; the parent's context is the scarce resource           | Making the summary the only visibility (maocode can do better with presence)                               |
| **AutoGen group chat**          | Agents are speakers in one conversation; a group-chat manager or a selector model picks the next speaker ([AutoGen](https://microsoft.github.io/autogen/stable//user-guide/core-user-guide/design-patterns/group-chat.html))                                                                                                                              | Explicit speaker selection (a conversation can be orchestrated, not a free-for-all)             | The flat transcript where every agent is an equal author: that is the product itself, not a coding session |
| **CrewAI**                      | Roles + a hierarchical process where a manager agent delegates and aggregates                                                                                                                                                                                                                                                                             | Aggregation through the lead; roles instead of names                                            | Agent-to-agent chat as the coordination channel                                                            |

Verdicts for maocode today: identity (`copy`, exists), presence (`adapt`, exists but per thread), mentions (`adapt`,
exists as data + trigger, not as child routing), comments (`copy` the anchor, `skip` agent free speech), approvals
(`copy` Linear's delegation rule; already stronger), parent-timeline speech (`skip`).

### What none of them do that maocode needs

1. **The person at the root of every action.** Linear's human-assignee-plus-delegate is the closest, and maocode already
   stores the chain (`onBehalfOf`, `chain`) on every message. A child that speaks must carry that chain; a child that
   speaks _as the person_ would launder accountability.
2. **A swarm of siblings on one task with declared path claims** (the swarm plan §0 D4). No reference
   product runs 15 parallel workers with a file-claim check; a "players" UI for that has no reference, which is why the
   first slice should be the cheapest one (presence), not a chat surface.
3. **People-discussion deliberately outside agent context.** Every reference lets the agent read the thread it is in;
   maocode's comments are stored apart so "no agent context reads them". Any agent comment must decide whether that
   property survives.
4. **A person's decision, never a model's.** Copilot and Devin act with their own token and their own merge; maocode's
   approve/deny stays human even when the worker is an agent.

## 4. Options

### A. Subagents stay nested runs, with a summary notice (today, hardened)

Children get one dock row, one folded report notice, their own thread, and nothing in the parent's conversation. What is
missing today is visibility, not speech: the parent's watcher stack shows the lead and zero children.

- **Cost:** nothing new. The only real change is reading the parent's `delegation.byParent` rows and one `runs.get` per
  live child into the parent's presence (S); `delegation.activity` is never on that path (§2 item 2).
- **Noise:** none; the parent timeline stays one voice.
- **Loses:** a person cannot address a running child from the parent ("skip the date formatting") without opening its
  thread; and a swarm of 15 is one row of scrollback, not a picture of who is doing what.
- **Wins when:** the run is short and the result is the product — most delegations.

### B. Every subagent is a participant that speaks in the parent thread

Reuse participants, presence, comments and mentions fully: each child posts its progress, answers mentions in the parent,
may comment, and appears in the parent's presence and needs-you inbox.

- **Cost:** the whole multiplayer surface already exists (participant profiles, `resolve` batches, comments island,
  presence chip) so the _pixels_ are cheap; the cost is policy. Each child's posts become history in the parent, every
  later lead turn re-sends them, and every mention that wakes a child spends a turn. `agents.send` shows both modes:
  post without wake (free) or post with wake (`agent.steer`, a full model turn).
- **Noise:** the failure mode. Fifteen children × three updates is a 45-message thread where the thing that needs a person
  is buried; chat-ux's own rule (needs-you first, one voice per thread) breaks.
- **Risks:** child speech in the lead's context is untrusted text produced from repo content — a prompt-injection path
  into the coordinator; a mention must bind to an agent identity, not a run id (a retry would orphan it); a person
  replying to a child's post would wait forever unless that wakes it.
- **Wins when:** the workers are long-lived and few, and the thread is genuinely a team room (maocode's team threads with
  several people and agents). That is a different product moment from a 15-way swarm.

### C. Players-lite: nested runs that are _present_ — C1 only (council pick, 2026-12-08)

Keep the lead as the only author of parent-thread messages. One slice ships; the two others are deferred (`plans/31`).

1. **C1 — presence roll-up in the parent** (`S`, no tokens, built): the parent's watcher stack lists its live children,
   grouped from 4 children up into one "N workers" entry, so a swarm reads as its workers instead of as the lead alone.
   No message, no token, no new contract. Its requirements are the council's, and they are the design:
   1. **Source:** `delegation.byParent(parentThreadId)` rows (already read by `delegation.byParent`,
      `plugins/delegation/src/plugin.ts:178`) plus one `runs.get` per live child for state, title and model, bounded in
      concurrency. Never `delegation.activity`: it reads 20 × 500 child-thread messages per child
      (`plugins/delegation/src/plugin.ts:147-148`, `:596-627`), which is the wrong price for a heartbeat.
   2. **Events:** `presence.changed` keeps only the runs whose `threadId` is the watched thread
      (`plugins/presence/src/plugin.ts:312-317`); a child's run lives in the child's thread, so without a change the
      parent's stream goes silent for a child's start, state change and end. Fold the parent→child map into that filter:
      a lifecycle step for a child run becomes a view change of its parent.
   3. **Permissions, per child:** the same read check presence already applies to the thread
      (`plugins/presence/README.md`:30, `threads.get` as the caller), asked for each child. A caller who cannot read a
      child contributes no name, kind, title or state for it — only the "N workers" count (the lead's decision).
   4. **Payload:** name, kind and state only. No `lastMessage`, task text or any other child content: presence views are
      agent tools (`plugins/presence/README.md`:14), so child text there is a prompt-injection path into every agent that
      reads presence. The child's title and model stay in its dock row (`subagent-rows`), which the parent already draws.
   5. **Grouping:** from 4 children up, one "N workers" entry, and no join/leave notices for children (they are not
      leases). Children do not count against `maxWatchers` (`plugins/presence/src/settings.ts:70`, 50 by default), which
      slices the watcher list at `plugins/presence/src/plugin.ts:542`.
2. **C2 — mention-to-steer** (`S/M`, **deferred**, [plans/31](../../plans/31-deferred.md)): `@<child>` in the parent resolves a
   live child and delivers through `agents.send`'s `run:<id>` route as an explicit, priced wake. Blocked on two things:
   a measured need, and a mention that binds to the **agent**, not to `run:<id>` (VISION 33's missing "mention bound to
   the agent rather than its run"), or a retry strands every mention. If it is ever built, its route passes `wake: false`
   by default (`agents.send` wakes by default, `plugins/agent-mail/src/contracts.ts:94`) and dedupes against the inbox
   mention row the same `@name` already writes.
3. **C3 — milestone comments** (`M`, opt-in per thread, **deferred**, [plans/31](../../plans/31-deferred.md)): one comment per
   milestone, anchored on the message, tool call or diff the child worked on, authored as its own participant, kept
   people-side. Deferred because no measured need exists, and because it is the one slice that touches the rule "no agent
   context reads comments": the one-way version (a person's reply is forwarded to the child on its next turn, the child's
   own comment stays unread by agents) preserves today's property, the two-way one needs the owner.

- **Cost:** 0 tokens; one `byParent` read plus one `runs.get` per live child while the parent header is visible.
- **Noise:** none: presence is not a message, and a group collapses the many onto one entry.
- **Wins when:** swarm runs and long delegations — the moments the owner named.

## 5. Cost, measured where possible

| Item                                   | Cost                                                                                                                                                                           | Basis                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Child speech in the parent history (B) | ~200–350 tokens per post, re-sent on every later lead turn (cheap when cached; a cache read is ~0.1× input)                                                                    | message size from existing delegation notices, `agent-loop` README §cache                           |
| A wake                                 | one model turn: the thread's prefix + history, ~5–15 k input tokens on a normal thread, plus output                                                                            | `agent.context` estimates; Flash at $0.30/1M in, $1.20/1M out, $0.006/1M cached (the swarm plan §5) |
| 15 children × 3 posts, no wakes (B)    | ~11 k tokens added once ≈ $0.003, plus attention cost                                                                                                                          | arithmetic above                                                                                    |
| 15 children × 3 posts, each waking (B) | ~45 turns × ~8 k tokens ≈ 360 k tokens ≈ $0.11, plus 45 lead turns of latency                                                                                                  | same                                                                                                |
| Presence roll-up (C1)                  | 0 tokens; one `delegation.byParent` rows read plus one `runs.get` per live child while the parent header is visible (≤ 8 children today, ≤ 15 with the swarm); no message scan | `presence` heartbeat design, `plugins/delegation/src/plugin.ts:178`                                 |
| Mention-to-steer (C2, deferred)        | 0 until used; one steer per mention                                                                                                                                            | `agents.send` route                                                                                 |
| Comments (C3, deferred)                | 0 context tokens while people-side; one lazy island; forwarding a reply costs the child's next turn                                                                            | comments store design                                                                               |
| Web entry                              | must stay lazy: 75 100 B gz budget, ~100 B of headroom today                                                                                                                   | `apps/web/src/bundle-size.ts:908`, `:712`                                                           |

**The money is not the constraint.** A person's attention is, and so is the lead's context: the same 11 k tokens that
cost $0.003 displace real work at the top of the window and travel into every child that inherits the prefix.

## 6. Risks, and the rule that does not bend

1. **Noise and attention.** A thread where 15 workers talk is a thread where the one block needing a person is invisible.
   Mitigation: lead-only timeline, presence for "who", artifact comments for "what", needs-you unchanged.
2. **Token cost.** Posting is free, waking is not. Mitigation: never wake implicitly; a mention of an idle child offers a
   priced wake; budget the wake with the thread's budget like any other turn.
3. **Lead context and prompt injection.** Any child text that enters the lead's prompt is attacker-influenced text from
   repo content, and presence is an agent tool: a `lastMessage` in a presence view would put child text straight into
   every agent that reads presence. Mitigation: child reports stay typed notices (today's `delegation.results` part),
   never user-role text; comments stay out of agent context; and C1's presence payload carries name, kind and state only
   (§4 C1.4).
4. **Permissions and identity.** A child acts with the person's rights (`members` decides the root of the `onBehalfOf`
   chain), so presence asks the thread read as the caller **per child**: a viewer who cannot read a child sees the worker
   count and nothing else (§4 C1.3). If C3 is ever built, a child must still not be able to comment on a thread it cannot
   read, and a child speaks as itself, never as the person.
5. **Approve, deny, send stay human.** `runs.approve` records the caller as the approver, so a child that can call it
   becomes an approver; the product rule forbids it. An agent must never appear as a needs-you _sender_, and the OPEN item
   "a lead agent answering a child's question for its person" stays open until a grant design exists.
6. **Identity churn.** A retry creates a new run and thread; a mention or a comment must bind to the agent (VISION 33's
   missing "mention bound to the agent rather than its run"), not to `run:<id>`, or every retry leaves a ghost author.
7. **Dead-end conversations.** An agent comment no one can answer, or a person's reply that never reaches the child, is
   worse than no comment. Forward-on-next-turn is part of slice C3, not a follow-up.
8. **Two places to read.** Every child already has its own thread; a dock row must link back to it ("Open thread"
   already sets the pattern). The grouped "N workers" presence entry hides _which_ child is blocked: the folded dock row
   still names each one, so the group never becomes the only way to see a child.

## 7. Pick, and what lands first

**C1 only** (council, 2026-12-08), built to the five requirements in §4 C1. It is what "players" means with no product
risk, and it fixes a real absence today: the parent's presence reads 0 while fifteen runs work.

Deferred as `plans/31` rows, each with its reopen condition ([plans/31](../../plans/31-deferred.md)):

1. **C2 mention-to-steer** — reopens on a measured need (people steering a child from the parent) **and** a mention that
   binds to the agent rather than `run:<id>` (VISION 33). Then: `wake: false` by default, dedupe against the inbox
   mention row.
2. **C3 milestone comments** — reopens on a measured need for the child's own words on the artifact, plus a decision on
   the "comments never enter agent context" rule (the one-way version needs no owner decision; the two-way one does).

Nothing else in the parent's conversation changes: no comment surface, no mention route, no new pipeline. The council's
suggestions for the built slice (source, per-child permission, grouping from 4, no child text in presence) live in §4 C1,
not in follow-ups.
Never, in any option: children posting freely in the main timeline; agent approvals or denials; agent senders in the
needs-you inbox; helper-to-helper chat; a second identity model next to participants.

## 8. Unverified and open

- Unverified: whether a presence roll-up satisfies the owner (he named comments, not presence); no product code exists, so
  nothing was run in the app — all costs above are arithmetic from the pricing and contracts cited, not measurements.
- Unverified: the C1 read cost per heartbeat (`byParent` + one `runs.get` per live child) was not measured; it is bounded
  by 8 children per thread today and 15 with the swarm.
- Open for the lead: whether the child presence belongs in `presence` at all, or in the swarm's own S6 panel
  (the swarm plan §4), which already draws task rows — the cheaper home if that panel lands first.
- Open for the owner, only if C3 is ever built: the two-way version (an agent reads the comments addressed in) is the rule
  change; the one-way version (`plans/31`'s row) does not.

## Appendix A — the neutral prompt sent to the two seats (verbatim)

```text
Answer from knowledge only; do not run commands or edit files.

Setting: a chat-based coding tool. One conversation is where a person talks to a lead AI agent that does the work (reads the repo, edits files, runs commands, asks for approval). The lead can spawn helper agents that work in parallel on parts of the task — a few for a normal task, up to about fifteen at once for a large one. Helpers are short-lived (minutes) and can run on cheap models.

Question: should helper agents appear as participants in the same conversation — with a name, a presence/status while they work, the ability to post or comment in the thread, and to be @mentioned — or should they stay nested background runs that only the lead reports on?

Please answer:
1. Which 2-4 existing products solve this, or something close enough to adapt, with the best UX? Why those?
2. What exactly to copy from each, and what to skip?
3. The usual way to make this kind of thing good, step by step.
4. One idea we would not think of.

Constraints that matter: people must always keep the approve/deny decisions; helpers can be numerous and short-lived; the same interface is used on a phone and a desktop; every message that wakes an agent costs model tokens; people often have several conversations running at once and need to see what needs them.
```
