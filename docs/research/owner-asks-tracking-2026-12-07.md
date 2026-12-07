# Owner asks: a tracked node so an answered ask cannot be forgotten (2026-12-07)

Owner ask (12-06, annotated on the lead's reply): "how do we prevent this from happening again? note every questions etc
somewhere? always put it in the workstream? (in a new questions/feedback category?). ask rephrased + replicate best + see
with council."

The failure it answers is measured, not hypothetical: of about 200 asks the owner sent between 12-05 11:00 and 12-07
11:00, `lead-tools/owner-asks-audit-2026-12-07.md` (outside the repository) found 13 still open, one
of them (the 12-06 22:30 comment-popover ask, #42033) never answered at all, and three answered asks whose commits were
finished and never queued for landing. The system that misses them is a chat reply, and a chat reply is not a record.

This note holds the two rounds of outside answers verbatim, then the design they changed. It follows the work
hierarchy's rules ([plans/work/work-hierarchy.md](../../plans/work/work-hierarchy.md)): typed markdown is the source of
truth, a checkbox is a claim and never proof, and one operation serves every channel.

## Round 1: the neutral question (no maocode screen named)

Prompt sent verbatim (`lead-tools/.tmp/r71/prompt-asks-r1.md`): "A person gives many requests and questions to a fleet of
AI agents over chat and annotations. Some of those asks get answered, but are then never built, never closed, and the
person never hears back. How do the best tools track each request until the person closes it? … Name the tools and, for
each, the exact states an ask moves through, how an ask is captured, and what reminder or check it runs."

### DeepSeek 4.1 Flash (OpenCode Go, `opencode-go-mathias`), round 1, verbatim

Best pattern: one intake queue, one owner, an explicit **waiting-on-requester** state, a timed check, and closure only by the requester.

| Tool                                        | Captured as                                                       | States                                                            | Reminder/check                                                                                |
| ------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Linear**                                  | Issue from chat/email/Slack/API; lands in **Triage** or **Inbox** | **Triage → Backlog/Todo → In Progress → Done/Canceled**           | Triage queue; due dates/SLA/automation; no native "waiting on requester" reminder             |
| **GitHub PR review threads**                | Review comment/@mention                                           | **Unresolved → Resolved** via "Resolve conversation"              | Notifications only; no owner/due/requester-pending state                                      |
| **GitHub issues**                           | Issue/@mention                                                    | **Open → Closed**; close reason **Completed/Not planned**         | Notifications; Projects can add statuses, but no default requester wait                       |
| **Front**                                   | Email/chat/API conversation                                       | **Open → Snoozed → Archived**                                     | Snooze until time; rules/SLA; no built-in Pending-on-requester                                |
| **Zendesk**                                 | Email/chat/API ticket                                             | **New → Open → Pending/On-hold → Solved → Closed**                | **Pending** = waiting on requester; SLA/triggers/automations; Solved auto-closes after N days |
| **Meeting action items, e.g. Google Tasks** | Action item with owner/due date                                   | **Needs action → Completed**                                      | Date/time reminder; no requester-close check                                                  |
| **Notion "My tasks"**                       | Database item/@mention/checkbox                                   | default **To-do → In progress → Done** (customizable)             | Assignee filter; date reminders/automations                                                   |
| **Asana "My tasks"**                        | Task/form/email                                                   | **Recently assigned/Today/Upcoming/Later**; completion = **Done** | Due dates/rules; no requester-pending state by default                                        |
| **Slack saved items**                       | Save for later on message                                         | **Saved → Done** (lightweight)                                    | `/remind` or "Remind me"; saved items do not auto-remind                                      |

**What holds up:** Zendesk's **Pending → Solved → Closed** and Front's **Snoozed** are strongest because they encode "waiting on requester" plus a timed recheck. GitHub **Resolve conversation** is excellent for annotation threads because closure is explicit and visible. Linear **Triage/Inbox** works for internal high-volume asks only with an owner and due-date/SLA discipline.

**Where it fails:** Slack saved items and personal Notion/Asana "My tasks" are not shared request ledgers; they lack requester identity, waiting states, and escalation. Linear/GitHub issues lack native "waiting on requester" and rely on notification hygiene. Zendesk/Front are too heavy for tiny asks unless rules auto-route; agents can mark Solved/Archived without the person hearing back. Meeting action-item trackers fail because action items often lack the original requester and closure signal. For high volume, use Zendesk/Front for external requests, Linear Triage for internal, and GitHub resolved threads for PR annotations; do not use Slack saved items as system of record.

### GPT 6.2 Sol (Codex CLI), round 1, verbatim

1. ⚠ **Linear.** Create an issue from a chat message or form. `Triage` can accept, decline, mark duplicate, or snooze. Typical issue flow is `Backlog → Todo → In Progress → Done`, with `Canceled` as an exit. Personal `Inbox` shows assignments and subscribed updates. Snoozed notifications resurface. Shared triage scales when filing is quick. Creating an issue for every nit adds friction.
2. ⚠ **GitHub PR review threads.** An inline diff comment starts `Unresolved`. `Resolve conversation` makes it `Resolved`. `Unresolve conversation` reopens it. An optional branch rule blocks merge while threads remain unresolved. Good for code annotations. The PR author can clear the thread before the reviewer checks.
3. ⚠ **GitHub Issues.** File an issue or create one from a comment. `Open → Closed`, with reopening available. `Fixes #123` closes it on merge to the default branch. Good for durable build requests. Merge can close the issue before the requester sees the change.
4. ⚠ **Front.** Incoming messages create assignable conversations. `Open → Snoozed → Open` on a timer. `Open → Archived` when handled, with a new reply normally reopening it. Rules can flag missed reply targets. Good for high-volume intake. An agent can archive before the requester confirms.
5. ⚠ **Zendesk.** Email, form, or chat creates a ticket. `New → Open`, with `Pending` for a requester reply and `On-hold` for a third party, then `Solved → Closed`. Automations can nudge pending tickets. The default closes tickets after four days in `Solved`, even if the requester stays silent.
6. ⚠ **Teams meeting notes + Planner.** Record a follow-up task with an assignee and due date. `Not started → In progress → Completed`. Planner can send due-date reminders. Works for captured meeting decisions. Side comments can escape the notes.
7. ⚠ **Notion My tasks.** Add an assigned row to a task database. Default statuses are `Not started → In progress → Done`. My tasks gathers assigned rows. Date reminders require explicit setup. Useful once someone files the ask.
8. ⚠ **Asana My tasks.** Create and assign a task. `Incomplete → Complete`. My tasks collects assignments, and due-date rules can move tasks into a section such as `Do today`. Good personal queue. The assignee can complete work without requester sign-off.
9. ⚠ **Slack Later.** `Save for later` puts a message in `In progress`. Move it to `Completed` or `Archived`. `Remind me about this` sends a timed nudge. Fastest capture. The queue is private.

For a fleet, combine **shared-inbox assignment and timers** with **a resolve button on the original ask**. Keep one record per ask, even when a message contains several. Use `New → In progress → Waiting for requester → Closed`. Post the answer or shipped change before entering `Waiting for requester`. Nudge the owner on overdue work and the requester on unconfirmed delivery. The requester closes it.

### Mistral Vibe (`vibe -p`, headless), round 1, verbatim

**Capture, states, the nudge**

- **Linear** — anything lands in `Triage`. Then `Backlog` → `Todo` → `In Progress` → `In Review` → `Done`; decline paths are `Canceled` and `Duplicate`. Nudge: Triage SLO warnings, "no priority" view, and auto-close of stale Triage issues after 1/3/6/9/12 months.
- **GitHub** — PR threads: `Unresolved` → `Resolved` (reopenable). Issues: `Open` → `Closed` with reason `completed` / `not planned` / `duplicate`. Nudge: actions/stale — `stale` label at 60 days, close 7 days later. No owner, no message to the asker.
- **Front** — `Open` / `Snoozed` / `Archived`, plus custom statuses. Capture is a shared-inbox routing rule. Nudge: the snooze timer resurfaces the conversation; SLA rules reassign.
- **Zendesk** — `New` → `Open` → `Pending` (waiting on requester) → `On-hold` → `Solved` → `Closed`. `Solved` auto-closes after 4 days by default; pending reminders at 24h; CSAT survey on `Solved`; a requester reply reopens it to `Open`.
- **Meeting action items** — no real machine. Planner/Asana sync gives `To do` / `In progress` / `Completed`; notetakers give open→done plus a weekly digest. Otherwise a checklist in a doc.
- **Notion** — "My tasks" is a filtered database view: `To-do` / `In progress` / `Done`. Reminder is a date property plus a one-shot "Remind me" push.
- **Asana My Tasks** — `Recently assigned` / `Today` / `Upcoming` / `Later`, completion boolean; `Approvals` use `Approved` / `Changes requested` / `Rejected`. Nudge: per-task reminder time, overdue notifications, rules.
- **Slack** — "Save for later" → `Later`; `/remind` → a scheduled DM. States are `Saved` → `Mark completed` or archived. The reminder fires once, then is gone.

**What holds up**

- Slack `Later` and Linear `Triage` are the only genuine captures: one keystroke, or a queue that lets you say no. Linear's `Done`/`Canceled`/`Duplicate` is the strongest decision vocabulary here — it forces "we are not doing this" to be stated.
- Zendesk is the only one that closes the loop with the asker at all: `Solved` → survey → reopen on reply. Everything else ends at your side of the table.

**Where each fails**

- Snooze and `Later` are deferral with no exit. Nothing separates "waiting on them" from "I forgot", so they leak silently.
- `Resolved` on a PR thread is a boolean owned by the resolver, and in practice means "I replied", not "it shipped".
- Auto-close (Triage, Zendesk's 4 days, stale-bot) manufactures precisely the reported failure: closed, unbuilt, asker never told.
- Notion, Asana and meeting trackers need a human to set `Done`. Nobody does, so the board lies.
- None model `answered → built → verified → asker confirmed`. They track my work, not their acceptance.

## Round 2: the critique of this design

Prompt sent verbatim (`lead-tools/.tmp/r71/prompt-asks-r2.md`), describing the design as: an `ask` node under the work
hierarchy, automatic capture from messages and annotations, the six states, a 12 h answered-not-landed flag and a 48 h
landed-not-closed flag, and closure by the owner only.

### DeepSeek 4.1 Flash, round 2, verbatim

1. **First failure: ask sprawl plus closure bottleneck.** At 20/day, sentence/bullet splitting produces 20–60 asks/day; 200 open means duplicates, fragments, and orphaned context. Because only the stakeholder can close and agents cannot close their own asks, "landed" work piles up unclosed. The digest becomes unread and agents get flagged on stale asks they cannot legally close. Name it: **write-only ask sprawl**.

2. **Six states is not right.** It mixes question answer, decision, implementation, deployment, and acceptance. **Cut "built"**—landed commit is the useful fact. **Merge "answered" and "decided"** into **"answered"** unless a decision record is separate. **Add "needs-info"** and **"rejected."** Rename **"closed-by-owner"** to **"closed"** with `closed_by=owner` and a close reason; actor is metadata, not state.

3. **Auto-capture every message is wrong.** It will capture rhetorical questions, conditionals, duplicates, and multi-part asks as false work. An agent should confirm, not a human form. Cheapest: agent posts an in-thread structured capture block—"Captured A123, A124; reply/emoji to drop or merge"—and auto-creates only single-intent, high-confidence asks in **"proposed."** Ambiguous items go into one daily batch with one-click accept/drop/merge. No separate form.

4. **12-hour per-turn flags and daily close reminders are noise.** At 20 new asks/day, that creates dozens of repeated alerts. Use: agent context shows only the **10 oldest/blocking unresolved asks**, refreshed once daily; stakeholder digest **once per business day, max 10 items**. Per-ask reminder at **1 business day**, second at **5 business days**, then **weekly**. Close reminders at **48 hours once**, then **weekly**, not daily. Anything more trains people to ignore the system.

5. **Single most important missing thing: a deduplication/merge and triage layer.** Stable IDs do not solve semantic duplicates or priority. Every ask needs a canonical parent/duplicate link, an owner for the next action, and priority. Without that, 200 open asks is just a searchable complaint archive with state theater.

### Mistral Vibe, round 2, verbatim

**1. Duplicate asks, then the flag.**

Sentence-splitting is not extraction. One stakeholder sentence becomes two asks; the same request restated in chat and again as a code annotation becomes three. Nothing in the design merges, links, or supersedes. At 20/day you reach 200 open in about ten days, and roughly a third are paraphrases of each other. The next failure follows immediately: the 12h "answered not landed" check. At 20 arrivals/day with any delivery latency past half a day, nearly every in-flight ask is flagged. A signal whose base rate is close to 1.0 is not a signal — it becomes a permanently red second inbox, and the fleet learns to scroll past it by week two. You get today's behavior plus bookkeeping.

**2. Six states is one axis pretending to be a journey, and it cannot say no.**

There is no terminal for refusal — the most common outcome in a request queue. Every "no" either sits in `answered` forever or is disguised as `closed-by-owner`, which poisons your metrics.

Cut `answered` and `decided`: both collapse into "someone replied", which is a link plus a timestamp, not a state. Add `accepted` (stakeholder confirmed the intent) and `declined` (stakeholder said no, with a required one-line reason). Rename `closed-by-owner` to `closed`; the qualifier is noise when only one principal can do it.

`open → accepted → built → landed → closed`, plus `declined`. Also add `owner`: nothing says who is on the hook, so the 12h clock punishes everyone equally and assigns nobody.

**3. Capture automatically, commit never.**

The danger is not a wrong line in a markdown file. It is an agent acting on a hallucinated parse and self-reporting "landed". A machine may create `open`; it may never create `accepted`. Cheapest confirmation that stays a gesture rather than a chore: one confirmation per _message_, not per ask — a reaction or a single "yes" accepts the whole batch, a reply corrects it. Unconfirmed asks stay `open`, excluded from the 12h clock and from any completion claim. Weight annotations far above chat: an annotation is delivered at the code it is about.

**4. Numbers.**

- Per-turn: only asks whose state changed since that agent's last turn, max 5, ranked. Never the backlog — that is hundreds of injections a day.
- Per ask: notify day 1, day 3, day 7, then stop. Three, total.
- Digest: once daily, at most 5 items, oldest and blocking first.
- Stakeholder nudge: at most 3/day, oldest first — they are the bottleneck, not the agents.
- Expiry: no movement in 14 days goes to `declined` with an audit line, re-affirmable.

Daily-forever on landed-unclosed is the noise. Any reminder without a stop condition becomes noise.

**5. Missing: a definition of done the stakeholder owns.**

Agents declare `landed` themselves, against a commit that touched the right file. Nothing requires evidence that the commit does what was asked — a test name, a screenshot, a 30-second demo — and there is no documented way to send an ask back. "Answered and forgotten" returns wearing a commit hash.

### Codex round 2: unavailable

One Codex account is signed in (`codex login status`: ChatGPT), and `codex exec` refused the round-2 prompt with "You've
hit your usage limit … try again at 1:58 PM". Codex answered round 1; rounds 2 use Flash and Mistral Vibe. Recorded so
nobody reads this note as a three-seat round 2.

## What the three seats agreed on

| Point                  | Flash                                                    | Sol                                                        | Vibe                                                         | Folded in as                                                |
| ---------------------- | -------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| One record per ask     | implicit                                                 | "keep one record per ask, even when a message has several" | "one stakeholder sentence becomes two asks"                  | one line per ask, split at capture, `part:` on a split line |
| `waiting on requester` | explicit state, timed recheck                            | `Waiting for requester` state                              | `Pending` is the only closed loop any tool has               | `closed-by-owner` plus `owner: stakeholder`                 |
| The requester closes   | Zendesk/Front only                                       | "the requester closes it"                                  | "their acceptance", not your work                            | agents may never write `closed-by-owner`                    |
| A "no" must be sayable | Linear's `Canceled`/`Duplicate`                          | `Canceled` as an exit                                      | `declined` with a reason; no terminal for refusal today      | `declined` state, one-line reason required                  |
| Auto-close is the bug  | "agents can mark Solved without the person hearing back" | merge closes before the requester sees it                  | "auto-close manufactures precisely the reported failure"     | no auto-close; expiry only to `declined`, re-affirmable     |
| Dedupe is the top risk | —                                                        | —                                                          | "roughly a third are paraphrases"                            | `dupe:` pointer, digests show canonical asks only           |
| Reminder caps          | —                                                        | —                                                          | 3 per ask, 5 in the digest, 3 nudges/day, then stop          | the numbers in §5                                           |
| Evidence, not a link   | —                                                        | post the answer or the shipped change before waiting       | landed is self-declared against a commit that touched a file | `rev:` must be an ancestor of main; a done-when is a claim  |

## The design

### 1. Node kind: an `ask` line, not a seventh layer

An ask is a **line kind**, beside the checklist item, in a typed markdown file that already exists in the hierarchy:
`plans/work/asks.md` (`work: workstream`) or any plan file, so `workstream.check` covers it and `workstream.recap`
can count it. It is not a new layer: the hierarchy's rule (`WH1`) says a node is a file and an item is a line, and an ask
is a question with a lifecycle, not a container of work.

```md
# Asks

- [ ] The comment popover's layout feels wrong ^k7f2m9qa state:closed-by-owner seen:#42033 answer:#42067 rev:5676b538
- [ ] Files: reveal in Finder ^a4b5c6d7 state:answered answer:#42851 owner:agent dupe:
- [ ] Diffs: flat or folder tree ^e8f9a0b1 state:declined reason:"folds into the Review redesign"
```

Grammar (a `AskLine` Schema next to `ChecklistLine`, in `plugins/workstream/src/markdown.ts`):

| Field     | Shape                                      | Rule                                                                       |
| --------- | ------------------------------------------ | -------------------------------------------------------------------------- |
| text      | 1–500 characters                           | the ask in the owner's words, trimmed                                      |
| `^id`     | 8 Crockford base32, the same ids elsewhere | assigned on first write by `workstream.ids`; immutable                     |
| `state:`  | one of the seven below                     | required; unknown value makes the file malformed, never guessed            |
| `seen:`   | `#<n>`, the message or annotation sequence | where it came from; set at capture                                         |
| `answer:` | `#<n>` (message) or `a:<id>` (annotation)  | the reply that answered it                                                 |
| `rev:`    | one or more short commit ids, space-free   | the commit that builds it; the check proves it is an ancestor of `trunk()` |
| `owner:`  | `agent` \| `person` \| `stakeholder`       | who acts next; `stakeholder` means the clock is theirs, not the fleet's    |
| `dupe:`   | `^<id>`                                    | this ask is a paraphrase; digests and counts show only the canonical ask   |
| `reason:` | a quoted line, required on `declined`      | why not, in the owner's terms                                              |
| `[x]`     | markdown box                               | a claim only: it never moves the state (`WH8`)                             |

### 2. Capture: the machine proposes, the person accepts

Both round-2 seats rejected "scan every message, write asks for each sentence" and both asked for confirmation that is
not a chore. Capture is therefore two steps, and the second is one gesture per message, never per ask.

1. `workstream.asks.capture` (preview unless `apply: true`, the golden rule 17 rule) reads the owner's messages and
   annotations since its cursor and proposes asks: one per bullet or sentence, `state:open`, `seen:` set, nothing else.
   A message's annotation counts above its bullets. A proposed ask that paraphrases an open one keeps the same `dupe:`
   canonical id and is not counted twice.
2. The agent's reply names the ids in one line ("Captured `k7f2m9qa`, `e8f9a0b1` — annotate to drop"). The person's
   annotation or reply on that message is the accept: unconfirmed asks stay `open` with `owner:person` and are excluded
   from every clock.

Invariants, from the seats' sharpest points:

1. A machine may write `open`; it may never write `closed-by-owner`, and it may never write `declined` without the
   person's own words.
2. `answered`, `decided`, `built` and `landed` carry evidence by construction: `answered` needs `answer:`, `built` needs
   `rev:`, `landed` needs `rev:` that `workstream.check` proves is an ancestor of `trunk()`. A state whose evidence is
   missing is reported `claimed`, exactly like a ticked box (`WH8`).
3. A landed ask stays `landed` until the person closes it. "Landed" is never "done" (`WH15`).

### 3. States

Seven, one axis, with the two the seats demanded (`declined`, and `needs-info` folded into `open` plus `owner:`):

| State             | Meaning                                                                    | Written by          | Evidence required          |
| ----------------- | -------------------------------------------------------------------------- | ------------------- | -------------------------- |
| `open`            | captured, not answered; `owner:` says who moves it                         | agent (capture)     | `seen:`                    |
| `answered`        | a reply names it; it may also be a decision, because a decision is a reply | agent               | `answer:`                  |
| `decided`         | the person chose between options; a decision record exists                 | agent               | `answer:`                  |
| `built`           | a commit implements it, not yet on `trunk()`                               | agent               | `rev:`                     |
| `landed`          | that commit is an ancestor of `trunk()`                                    | agent (the check)   | `rev:` proven by the check |
| `closed-by-owner` | the person said it is closed (accepted, or they are satisfied)             | **the person only** | `answer:` naming the words |
| `declined`        | a "no", with the reason in the person's words; re-affirmable               | **the person only** | `reason:`                  |

`declined` exists because a request queue's most common outcome is a "no" the seats say no tool can express: Linear's
`Canceled`/`Duplicate` is the closest, and without it every refusal sits in `answered` forever and poisons the count.
`decided` stays separate from `answered` only because a decision record is a different artifact (a plan row, an owner
answer), not a longer reply.

### 4. Links to the answer and the commit

1. `answer:` is a message sequence (`#42067`) or an annotation id, both of which resolve in the thread the ask came from;
   `workstream.asks.get` returns the message with it, so the reader sees the reply, not a number.
2. `rev:` is a short commit id; `workstream.recap` already folds trailers from `trunk()`, and `workstream.check` proves
   ancestry with the same read (`plugins/workstream/src/repo.ts`), so a rebased or reverted commit makes `landed`
   stale and the next check says so instead of trusting the line.
3. Neither field is a URL. A URL rots; the id resolves on every channel (CLI, web, TUI, MCP).

### 5. The check: answered but not closed

One query, `workstream.asks.stale`, folded into `WorkstreamCheck.run` so `node --run plans:check` and the lander see it
too. Numbers are the seats' (Vibe §4, Flash §4), which are lower than the first draft's:

| Rule                                            | Threshold                                   | Where it shows                                                                           |
| ----------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| answered or decided, not built                  | 12 h, counted from `answer:`'s message time | the agent's context, **max 5 lines, changed since that agent's last turn**, oldest first |
| built, not landed                               | 24 h since `rev:`'s commit time             | the same 5 lines                                                                         |
| landed, not closed by the person                | 48 h after the landing                      | one nudge to the person, then **weekly**, max 3 a day across all asks                    |
| no movement at all                              | 14 days                                     | `declined` with reason "no movement since `<date>`", re-affirmable                       |
| an ask whose `rev:` is not an ancestor of trunk | at once                                     | `plans:check` fails: `landed` is a claim again                                           |

The one number the owner must not see missed: an owner ask's median time to either `closed-by-owner` or `declined`,
taken from the same fold, printed by `workstream.asks.stale --json` and by the recap. That is the metric the fix exists
for, and it makes the next audit unnecessary.

### 6. The dedupe and owner layer (Flash §5, Vibe §1)

1. Every ask has an `owner:`; the staleness clock reads it, so a `stakeholder`-owned ask never flags an agent.
2. `dupe:` points at a canonical ask; the digest, the counts and the context lines show canonical asks only. Merging is
   one field edit, not a new system.
3. `workstream.asks.merge` (mutation, preview unless `apply`) writes the `dupe:` pointer and moves the answer and rev
   fields when the canonical one lacks them.

### 7. Channels

One declaration each, so every surface gets them (golden rule 3):

| Operation                 | Kind     | What                                                                       |
| ------------------------- | -------- | -------------------------------------------------------------------------- |
| `workstream.asks.capture` | mutation | propose asks from the owner's messages and annotations; preview by default |
| `workstream.asks.stale`   | query    | the flags above, thresholds as inputs with the defaults in §5              |
| `workstream.asks.get`     | query    | one ask with its answer message, commit, threads and state history         |
| `workstream.asks.close`   | mutation | the person's close or decline; `by: owner` required, agents refused        |
| `workstream.asks.merge`   | mutation | the `dupe:` pointer and the field move of §6                               |

`workstream.check` (already a query, already behind `node --run plans:check`) gains the ask rules, so no new gate is
introduced: a malformed ask line, an unknown state, a `landed` without a proven commit and a duplicate `^id` fail the
same command that already guards the plans.

### 8. Where a person sees it

1. The Work panel (planned in `plans/work/work-hierarchy.md` §6) gains an **Asks** section: canonical asks grouped by
   state, the owner ask's own words as the row, the answer and the commit as names (never raw ids, rule 3 of the web
   brief). Filters and selection in the URL.
2. The thread header's **Work** card shows the asks this thread touched, which is the one place an agent can see "I owe
   the owner an answer" without being told.
3. A phone reads one state per screen: `open` first, because that is the only state a person can move alone.

### 9. Slices (failing-first tests)

| #   | Slice                                                                    | Tests that fail first                                                                                                 |
| --- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| 1   | `AskLine` in `markdown.ts`, the seven states, `workstream.check` rules   | a line with an unknown state is malformed; `landed` with a commit not on trunk fails; two asks share an id via `dupe` |
| 2   | `workstream.asks.capture` over a message list and an annotation list     | one bullet is one ask; a paraphrase gets the canonical `dupe:`; nothing is written without `apply: true`              |
| 3   | `workstream.asks.stale` over `TestClock` times                           | 11 h 59 min is quiet, 12 h flags; 5 lines at most; a daily nudge becomes weekly after the first                       |
| 4   | `workstream.asks.close`                                                  | an agent caller is refused; the person's close moves the state and records the words                                  |
| 5   | Work panel Asks section, two-panel independence, desktop and phone sheet | the panel keeps its own filter; keyboard-only walk                                                                    |

## What this design does not solve, said out loud

1. It cannot read the owner's intent: a rhetorical question still becomes an `open` ask until a person drops it, and the
   seats were clear that a wrong capture acted on is worse than a missed one, so nothing else may move without evidence.
2. It does not make the fleet answer in the same turn. It only makes an unanswered ask visible, dated and counted.
3. It does not replace the lead's `queue.md`; that file stays the landing queue's input. This is the record of what the
   owner asked, which the queue has never held.
4. Codex's round 2 is missing (usage limit), so the critique has two seats, not three.

## Decision row

Recorded as `WH30` in [plans/work/work-hierarchy.md](../../plans/work/work-hierarchy.md) (`PREFERRED`), with the VISION
line in the root `VISION.md`.
