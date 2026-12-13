# Swarm ↔ work items: outside read (2026-12-08)

Question for the [swarm plan](../plans/work/swarm.md): should a swarm of parallel agents be part of the workstream, or
stay an execution shape attached to a work item? Round 1 asked two fresh Flash seats an **ask-rephrased** description
of the need (no product names, no repository context) and did a light replicate-best over five products. The seats'
answers are kept verbatim below, before our verdicts, so a later critique cannot rewrite them.

## The neutral description sent

> A team runs a small fleet (3–15) of cheap AI coding agents on one task whose steps are genuinely parallel: one agent
> plans the task into subtasks, each agent works in its own copy of the repository and may only change the files it was
> assigned, then the results are merged and a final integration agent joins them. Wall time is the longest branch.
> The team also keeps a work list — items with title, description, status, owner, comments, links to code — read and
> updated by agents as well as people, some teams syncing it with GitHub issues or Linear.
> What the team cannot do: see how a running fleet relates to its work items. Nobody can tell which item a given agent
> serves, which agents and attempts belong to one item, what each produced, or whether the item is actually done and
> verified rather than merely attempted. Items show a status somebody typed; runs live in another view with thread ids;
> an agent asked "what is left on this item?" has to guess.
>
> Constraints: the item is the unit a person cares about and a run is an implementation detail (retried, replaced);
> several agents may serve one item and one agent may touch several items; "done" must be checkable, and only a person
> closes what was asked to review; progress must be readable at a glance on a phone by someone who did not start the
> fleet; agents need cheap structured queries ("what should I work on?", "what happened to my runs?"); the list can be
> synced with an external tracker with its own opinions.

## Seat answers (verbatim)

Two seats, both DeepSeek 4.1 Flash through OpenCode Go: `opencode-go-mathias` and `opencode-go-alex` (brief 18), text
only (`flash-seat.sh <prompt> <out> <alias>`), saved as `.tmp/seats/seat-*.out` in the thread workspace.

### mathias

**1. Best products to adapt**

- **GitHub Copilot coding agent on Issues/Projects.** Closest to "work item → agent run → proof." Assigning an issue
  creates a visible agent session; work happens on a branch/PR; CI checks and review provide checkable "done." It gets
  right: explicit attachment, artifact isolation, and verification as a gate. It misses: several agents per item, batch
  work across items, and item-level rollup.
- **Linear with agent delegation/integrations.** Best work-item UX: title/description/status/owner/comments/links, compact
  mobile views, relations, and external-sync thinking. It gets right: item-first navigation and a comment/event stream
  where an agent can appear as a participant. It misses: run graph, attempts, artifacts, and proof.
- **OpenAI Codex cloud.** Best fleet/run view: parallel task cards, environments, logs, diffs, retry/cancel, and per-run
  state. It gets right: making background execution legible and cheap to inspect. It misses: the work item as the durable
  unit.
- **Devin.** Best "what the agent did" session narrative: plan, steps, artifacts, PR. It gets right: a readable timeline
  for one complex attempt. It misses: portfolio rollup and strict human-owned closure.

**2. What to copy / skip**

**GitHub:** Copy the assignment event, branch/PR artifact, CI/review gate, and vocabulary like _agent working → ready
for review → checks failed/passed → merged_. Copy the link from run to item. Skip the one-agent-per-issue assumption and
PR-only artifacts; some items need multiple runs and non-code proof.

**Linear:** Copy item-first navigation, comments/event timeline, labels/relations, mobile summary cards, and a sync
mapping layer. Copy "agent is a participant," not "agent owns status." Skip free-typed status as truth and any agent
auto-close.

**Codex:** Copy parallel run cards, explicit states (_queued/running/waiting/blocked/cancelled/failed_), logs/diff
access, retry/new-attempt, and model/cost metadata. Skip prompt-as-primary-task; the item must remain primary.

**Devin:** Copy the plan/steps/artifact timeline and "what changed, what was checked" summary. Skip chat transcript as
the main record and autonomy claims.

**Data model to adapt:** `WorkItem` has status, owner, comments, links, verification/acceptance/proof contract. `AgentRun` has id,
state, model, branch/snapshot, assigned paths, artifacts, checks, cost. `RunItemLink` is explicit many-to-many.
`Attempt` belongs to a run. Never use a thread id as the attachment; attach by item id plus declared file scope.

**3. Usual way good software makes this legible**

1. **File the item** with acceptance criteria and required proof.
2. **Fan out explicitly:** the item gets a plan graph; child subtasks map to runs, with assigned paths and a lease/claim.
3. **Record events, not claims:** assignment, start, file changes, test results, blockers, cancellation, retry.
4. **Roll up derived status:** open → planned → in progress (e.g., 3/8 runs) → blocked → needs review → verified → closed.
   Only a person closes a review item.
5. **Show proof at the item level:** PR/diff, checks, review, screenshots/logs, and which runs produced them.
6. **Sync by mapping:** external tracker statuses/comments map to internal states, but evidence and verification remain
   internal truth.
7. **Give agents structured queries:** "ready items for me," "my runs," "what blocked this item," returning ids and
   summaries — not the whole list.
8. **Mobile glance:** item card shows phase, progress, blockers, proof state; tap for run cards.

**4. One idea we would not think of**

**A pre-registered proof ledger per item.** Before fan-out, the item gets a machine-readable "proof contract": required
checks, files/areas, reviewer, and acceptable artifacts. Each agent run emits a signed receipt linking commit, changed
paths, checks, and item id. The product then shows a proof ledger with missing, stale, or conflicting receipts. "Done" is
not a status someone typed; it is the contract satisfied plus human closure. This also makes external sync reconcile by
evidence rather than by copying status.

### alex

**1) Best reference products**

- **GitHub: Issues + Projects + Copilot coding agent / PR checks.** Best at the proof layer: an issue links to a draft
  PR, commits, required checks, and review. Parallel work already looks like branches/PRs/jobs. What it misses: a
  readable item-level fleet view; status is still mostly typed.
- **Linear: issue hierarchy + lightweight statuses + emerging agent delegation/session UX.** Best at human scanning:
  project → issue → sub-issue, owner, compact status, activity, mobile. It makes fan-out feel like work decomposition,
  not thread reconciliation. What it misses: native verification evidence.
- **Devin: sessions attached to tickets.** Best at showing a run as an implementation detail: plan, progress,
  terminal/browser artifacts, PR, "needs input." What it misses: the work list as system of record.

**2) What to copy / skip**

**GitHub**

- Copy: issue/PR link as a first-class relation; draft PR as "running"; required checks and reviewer signoff as
  evidence; commit trailers/metadata naming item and run; a checks panel that is scannable.
- Skip: manual issue status as truth; PR list as the fleet view; assignee as the only ownership model. They collapse
  under many agents.

**Linear**

- Copy: item → sub-item hierarchy for fan-out; small status vocabulary; owner/delegate badge; activity timeline; mobile
  summary that answers "what is happening on this item?" in one screen.
- Skip: mandatory cycles/roadmaps; arbitrary custom statuses; making the tracker's typed status authoritative when an
  external tracker can disagree.

**Devin**

- Copy: run/session timeline; retries as attempts under one logical run; artifacts attached to the run; explicit "needs
  input/blocked"; plan vs. actual progress.
- Skip: chat transcript as the primary UI; agent-declared "done." Show evidence, not narration.

**3) Usual way good software makes this legible**

1. **Intake:** a stable item with title, description, acceptance criteria, external ID, owner, and a small status set.
2. **Fan-out:** the item creates child units/runs with explicit scope: files allowed, base commit, expected artifact,
   evidence required. A run can serve several items; use a run↔item join with roles, not a single parent field.
3. **Execution:** each run has queued/running/needs input/blocked/succeeded/failed/cancelled, plus attempt number,
   agent/model, lease, and timestamps.
4. **Aggregation:** the item view is a derived rollup: active runs, attempts, blockers, artifacts, and latest activity.
   It must answer "what is left?" without opening threads.
5. **Verification:** checks, test results, diff/PR, screenshots, reviewer signoff. New commits invalidate stale evidence.
6. **Close:** item state is derived from evidence, but "done" is a human action when review was requested. External
   trackers sync through a mapping table; agents may propose transitions, not freely rewrite external status.
7. **Agent API:** list ready items, claim/lease a run, report status, attach evidence, ask a question, complete with
   proof. Cheap and structured.

**4) One idea we would not think of**

Make **"done" a system-generated receipt**, not a status: a small evidence bundle attached to the item — item ID,
base/head commit, diff hash, check results, reviewer, timestamp. Agents can only attach evidence to acceptance clauses;
they cannot close. People close by signing the receipt. External trackers receive a link to the receipt, not a contested
status. This turns "actually done and verified" into an artifact the product can check, and makes external sync mostly a
link problem.

## What the five products do (replicate-best, light)

| Product                                                                                                                                     | How a session/fleet attaches to the item                                                                                                                                                                                 | Take                                                               | Skip                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| [GitHub Issues/Projects + Copilot coding agent](https://blog.github.com/changelog/2026-03-26-agent-activity-in-github-issues-and-projects/) | Assigning a coding agent to an issue puts its session under the assignee with `queued · working · waiting for review · completed`; Projects can show agent sessions in table and board; several sessions per item        | session states, many sessions per item, item row as the fleet view | PR-only artifacts, one-session assumption, typed status as truth |
| [Linear agent sessions](https://linear.app/developers/agent-best-practices)                                                                 | The issue is the unit; delegation creates a session on it; move to `started` when work begins; agent states (working, waiting on input, error, finished) and an activity timeline; delegated work is listed in My Issues | item-first, delegate badge, started-on-begin, activity, mobile     | agent owns status, free-text truth, auto-close                   |
| [Devin × Linear](https://linear.app/integrations/devin)                                                                                     | Assign, @mention or label an issue; Devin comments a plan with confidence; its session and PRs are auto-linked; several issues at once                                                                                   | auto-link, plan-first comment, many-items-per-session              | chat transcript as the record                                    |
| [Factory delegations](https://docs.factory.com/delegations/linear)                                                                          | Assign Factory or @mention it on a Linear issue; a Droid session runs under the org Agent Profile, posts progress to the issue, moves backlog → started, attaches the PR, anyone can stop it                             | per-issue session, profile, started move, stop                     | one droid per issue as the only fan-out                          |
| [Cursor background agents](https://linear.app/changelog/2025-08-21-cursor-agent)                                                            | Assign an issue to Cursor or launch from Linear/GitHub; session states surface in the item list                                                                                                                          | launch and states in the item surface                              | a separate agent console as the source of truth                  |

Both seats converged, independently: **the item is the unit, the run is an implementation detail attached many-to-many
with a role, the item view is a derived rollup that answers "what is left?", evidence not claims, a person closes, and
sync maps states or carries a link.** Both also proposed, independently, a per-item proof contract with signed
receipts — recorded in the plan as `CANDIDATE`, not part of the swarm's first slices.

## Verdicts for the plan

1. `ADOPT` the item-first attachment: one item, N attempt-linked threads, a derived rollup on the item.
2. `ADOPT` the session-state vocabulary on the item row (`queued · working · waiting · completed · failed`) rather than a
   typed status standing as truth.
3. `ADOPT` one review gate for the landing, accepted by a person, never one gate per task and never an agent close.
4. `ADAPT` the proof receipt as a `CANDIDATE`: the swarm already produces claim checks and usage receipts; a single
   per-item receipt is a later row, not a prerequisite.
5. `REJECT` making the swarm a workstream node kind, a second board, or a live two-way mirror between the two systems.
