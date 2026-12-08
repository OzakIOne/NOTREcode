# Thread questions: one list of everything asked and answered, linked to the work that resolved it (2026-12-08)

Owner ask (12-07, repeated 12-08): "make questions part of the workstream: properly track every question asked in a
thread (or globally), so it's easy to come back to a thread and see everything asked and answered (right-side floating
cards? somewhere else?), ideally with its answer, and linkable to a fix, PR, revset, checklist item, plan or phase."

This note answers step 1 and 2 of that ask: what exists, what the gap is, what the best software does, and a design.
It follows [ask-rephrased](../../.agents/skills/ask-rephrased/SKILL.md) (the round-1 question describes the need, never
our screen) and [replicate-best](../../.agents/skills/replicate-best/SKILL.md); the two rounds are quoted verbatim
before the design so a later critique cannot rewrite them.

## 1. What exists today, by inspection of the code

| Record                                   | Direction      | Stored as                                                                                                                                                                                                                                                                                      | States                                                                          | Links it carries                                                       | Where a person sees it                                                                                                                                |
| ---------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ask (WH30, `workstream.asks.*`)          | person → agent | a typed line in `plans/work/asks.md` or any work file: `^id state: seen: answer: rev: owner: dupe: reason:`                                                                                                                                                                                    | `open`, `answered`, `decided`, `built`, `landed`, `closed-by-owner`, `declined` | source message, answer message, commit (trunk-proofed), later `links:` | the thread's **Work** context card; the Work panel's asks, projected by `workstream.board` (`board.ts:42-46,99-103`), not deferred                    |
| Question (`agent-loop` `questions.*`)    | agent → person | `inbox_questions` in SQLite (whole record as JSON): id, `askedBy`, `recipient`, `threadId`, `relayThreadId`, question, options, preview, status, answer `{selected, custom, by, at, fromMessageId?}`, `proposal`, `createdAt`, `expiresAt`, plus `inbox_question_anchors` (where it was asked) | `open`, `answered`, `skipped`, `withdrawn`, `expired`                           | the anchor message, and `links` once op 5 lands                        | a timeline card under the `questions.ask` tool row (`plugins/agent-loop/src/web-views.ts:89`), one inbox row while open, `mao questions …`, MCP tools |
| Run approval (`run.pendingApproval`)     | agent → person | the run's state                                                                                                                                                                                                                                                                                | waiting, approved, rejected                                                     | the run                                                                | the timeline's approval card and an inbox row                                                                                                         |
| Prose questions (`FEEDBACK NEEDED` list) | agent → person | free text in the agent's final message                                                                                                                                                                                                                                                         | none                                                                            | none                                                                   | the message body                                                                                                                                      |
| Annotation (`annotations` plugin)        | person → agent | draft quotes in SQLite, sent as quote parts with the next message                                                                                                                                                                                                                              | draft, sent                                                                     | the quoted message and range                                           | the composer chip, the quoted part in the timeline                                                                                                    |

The test for step 2 of the ask is: **does anything track what the agent asks the owner, with the answer?** Partly:
`questions.*` stores the waiting question and the chosen answer, and the waiting run resumes with it. But the record is a
_wait_, not a _ledger_:

1. **The anchor is not stored.** `questions.get` finds the asking tool call by reading the last 200 messages of the
   thread and matching `callId` (`plugins/agent-loop/src/questions.ts`, `byCall`); an older thread cannot show where a
   question was asked. Nothing else indexes a question by message.
2. **No work links.** A question has no field for a commit, revset, PR, plan row, phase, checklist item or another ask.
   An ask has `rev:` but no plan, phase, checklist or PR link, so the owner's "linkable to a fix, PR, revset, checklist
   item, plan or phase" is half met at best.
3. **Answered questions vanish.** The inbox shows pending rows; the thread card exists only under the tool row; the CLI
   lists any status but the web has no list of answers. Coming back to a thread means scrolling to find the card, and
   there is no "everything asked and answered" view, per thread or global.
4. **Two records for one concern.** An ask and a question are both "something asked, answered, then built"; they differ
   in who asks and what the answer gates, not in what the owner wants to read. Rule 15 (one concern, one system) does
   not say one lifecycle (they do differ), it says one place to read it.
5. **Three more pending surfaces are outside both records:** run approvals, the agent's prose `FEEDBACK NEEDED` blocks,
   and annotations. Each is a question waiting on the person that the two records never see.

A fourth seat (**Claude Opus 5.5**, added by the lead) reviewed this note after §4 and scored the slice 7/10; its review
and the lead's decisions are §5 below.

## 2. Round 1: the need, asked neutrally

Prompt sent verbatim to two Flash seats and Sol (`Answer from knowledge only…`), describing the person, the agent, the
work records and the constraints, never this product:

> A person and an AI coding agent share long-lived conversation threads. The person asks for changes, asks questions and
> annotates a diff; the agent asks the person questions too (pick between options, confirm a tradeoff, choose a mockup)
> and waits for an answer, and the person answers in the same thread or later. Work is also tracked elsewhere: commits, a
> change-request or PR, a plan with phases, and a checklist of items. A thread can sit for days.
>
> Pain today: which questions are still open is scattered across chat text, approval prompts and comments on code; once a
> question is answered the answer is buried in the scrollback; and nothing connects "we asked X, they chose B" to the
> commit, PR, plan row or checklist item that then did B. Coming back to a thread, the person cannot see everything asked
> and answered, and the agent cannot tell which earlier answer it must honour.
>
> Constraints: desktop browser and a 390 px phone, keyboard-only use; questions must stay answerable in one place without
> opening a dozen screens; answers are a person's decision, so an agent may never answer, skip or close on its own; some
> questions are global (not about one thread); the same records must be readable by agents, scripts and the UI; linking is
> by stable id, never a URL that rots.

The five numbered questions asked which 2–4 products solve it and why, exactly what each shows where (side panel,
inbox, global list, inline card), the states, how an answer is captured, how it links to the work that resolved it,
what to copy and skip, the usual way to make this good, one idea we would not think of, and where the best products
fail.

### DeepSeek 4.1 Flash (OpenCode Go, `opencode-go-mathias`), round 1, verbatim

**1. Best products to adapt (4)**

- **GitHub PR review threads + Issues/Projects.** Best inline anchoring, unresolved/resolved review threads, commit/PR links, strong API. Closest to “question on a diff.”
- **Linear.** Best keyboard-first inbox, stable issue IDs (`ENG-123`), project/issue relations, GraphQL API. Closest to “open questions as tracked objects.”
- **Notion databases.** Best flexible global list: one row per question, state/relations/views, API. Closest to a lightweight decision log.
- **Figma comments.** Best for “choose mockup/option” questions attached to visual artifacts.

Why: together they cover the four surfaces you need—inline diff/artifact, per-thread panel, global inbox, and relational work links—with proven keyboard/API patterns.

**2. What to show, states, answers, links; copy/skip**

Use one canonical **Question** record: stable ID, thread ID, work-link IDs, text, options, state, answer, answerer, timestamps. UI places are views of that record.

- **GitHub**
  - Show: inline cards on diff lines; thread side panel listing open questions; repo/project global table.
  - States: open → answered → closed-by-person; plus deferred/superseded. Never auto-resolve on reply.
  - Answer capture: structured answer, not just a comment: chosen option, rationale, person, timestamp, answer ID.
  - Link: question row holds commit SHA, PR ID, issue ID, plan row ID, checklist item ID; resolution event records same IDs.
  - Copy: inline anchoring, unresolved state, API, commit/PR relations.
  - Skip: “resolve conversation” as decision closure; URL-based linking; buried review comments; weak global inbox.

- **Linear**
  - Show: inbox of open questions assigned to you; issue side panel; project/global filtered list.
  - States: triage/open/answered/deferred/superseded/closed-by-person. Person-only transitions.
  - Answer capture: answer object attached to question ID with option/rationale; comment is evidence, not the answer.
  - Link: question relates to issue/project/cycle IDs; work items store question IDs or answer ID.
  - Copy: keyboard-first inbox, stable IDs, relations, compact list/detail.
  - Skip: issue-comment-only decisions; no inline diff; don’t let agents close issues to “answer.”

- **Notion**
  - Show: one global database/table/board; filtered views by thread, work item, owner, state; embedded thread panel view.
  - States: select property with person-only answer/close. Add “superseded by” self-relation.
  - Answer capture: properties: chosen option, rationale, answerer, timestamp; answer event in row history/API.
  - Link: relation properties to PR/commit/plan/checklist IDs; show backlinks by ID, not URL.
  - Copy: flexible schema, relations, multiple views, API.
  - Skip: freeform pages as source of truth; comments as answers; inconsistent schemas; agent edit rights.

- **Figma**
  - Show: comment pins on mockup options; side panel question card; global question list is elsewhere.
  - States: open/answered/deferred/superseded; resolution only by person.
  - Answer capture: chosen frame/option ID + rationale, not “resolved comment.”
  - Link: question record links to Figma file/node IDs and work IDs.
  - Copy: visual option annotation, side-panel context.
  - Skip: design-only silo; URL-only node links; comment resolution as decision.

**3. Usual way to make this good, step by step**

1. Define a **Question/Answer/Decision schema** and append-only events: `question.created`, `option.proposed`, `answer.recorded`, `decision.superseded`, `decision.closed_by_person`. Stable IDs only.
2. Build one API/store readable by UI, scripts, and agents. Views are projections; no separate approval database.
3. Add capture surfaces: thread side panel, inline diff/artifact cards, global inbox. All open the same record; one place to answer.
4. Enforce person-only answer/skip/close. Agents may ask, propose options, summarize, link evidence; cannot answer or close.
5. Require every answer to link to work IDs: commit SHA, PR/change-request ID, plan-phase row ID, checklist item ID, thread ID.
6. Require agents to cite the answer ID before acting: e.g. “Honors `Q-123/A-456`.” If linked work changes, mark decision “needs re-confirm.”
7. Provide views: open questions by thread/work item, answered decisions, superseded, stale. Keyboard shortcuts and 390px layouts.
8. Add digests/escalation for stale questions; export/audit. Pilot on real long threads; measure time-to-answer and “answer found in scrollback.”

**4. One idea we would not think of**
**Decision supersession graph with re-confirmation triggers.** Every answer is immutable and can explicitly supersede an older answer. When a linked commit/PR/plan/checklist changes, the decision is not silently “still valid”; it becomes “re-confirm.” Agents must honor the newest non-superseded answer ID, and the UI shows the lineage: asked → answered → superseded → re-confirmed.

**5. Where the best products fail**

- **GitHub:** resolves hide open questions; answers are comments; no structured global question inbox; noisy notifications; mobile/keyboard gaps.
- **Linear:** comments are not decisions; no inline diff anchoring; issue-centric, so global/thread questions fall through.
- **Notion:** flexible but inconsistent; comments weak; permissions/API can be messy; agents can edit freeform pages.
- **Figma:** design-only; no work-item tracking; node links rot; resolution is hidden.
- **Common failures:** optimizing chat/search instead of queryable decisions; conflating “read/resolved” with “answered”; answers buried in scrollback; no person-only enforcement; cross-tool IDs not stable; global questions unowned; agents inferring consent.

### DeepSeek 4.1 Flash (OpenCode Go, `opencode-go-alex`), round 1, verbatim

Assume the core object is a **Question/Decision record**: stable ID, scope (`thread` or `global`), prompt, options/context, state, answer, answered-by/time, links to commit/PR/plan/checklist IDs, audit. Person-only transitions: answer, withdraw, supersede. Agent may create/read/link; never answer, skip, or close. “Implemented” should be derived from linked work, not agent judgment.

**1. Products to adapt**

- **Linear** — closest dev UX: keyboard-first, inbox/triage, stable `ENG-123` IDs, relations, projects/cycles, API. Best if questions are records in a “Questions” team/project.
- **GitHub Issues + PR review threads** — best code/commit/PR context; stable `#123` refs; inline review threads; timeline. Best for code-local questions, weak as global decision ledger.
- **Notion databases** — best flexible schema: Question ↔ Answer ↔ Work Item relations, linked views, API. Good for global + thread-scoped records; weak enforcement/keyboard speed.
- **Slack Lists** — closest to chat threads; list fields, reminders, per-item comments. Good “one place” near conversation, but weak as canonical work ledger.

**2. What is shown where, states, capture, linking; copy/skip**

Shared state model to impose: **Open → Answered → Implemented/Resolved**; plus **Withdrawn/Superseded** by person only. “Answered” means person chose; “Implemented” means linked commit/PR/checklist row is done. Agent cannot move state to Answered/Withdrawn.

- **Linear**
  - **Shown:** global inbox/list/board of Question issues; thread side panel as linked Question issue; PR/commit links on issue; plan/checklist as related issues or project rows.
  - **States:** use dedicated fields/labels, e.g. `Q-Open`, `Q-Answered`, `Q-Withdrawn`, `Q-Implemented`, not native workflow status alone.
  - **Answer capture:** dedicated custom fields or a child “Decision” record: chosen option, free text, answered-by/date. Do not rely on comment prose.
  - **Link:** relate Question to issue/PR/commit IDs; reverse links on work item; commit/PR body references `ENG-123`.
  - **Copy:** inbox/triage, keyboard, stable IDs, relations, API. **Skip:** issue status as decision state; comment-as-answer; agent write access to close.

- **GitHub**
  - **Shown:** PR inline review thread for code-local questions; “Questions” issue list/milestone as global inbox; issue timeline; project board custom fields; commit/PR references.
  - **States:** labels `question:open`, `question:answered`, `question:withdrawn`, `question:implemented`; avoid auto-close.
  - **Answer capture:** issue form field or Project custom “Answer” field; one option selected + rationale; record person and timestamp. Comments are context, not source of truth.
  - **Link:** use stable issue/PR/commit IDs in fields and commit trailers; use “Refs #123,” not “Fixes #123” for questions.
  - **Copy:** inline code context, timeline, stable refs, review-thread resolve. **Skip:** merge/PR auto-closing questions; notification-only inbox; buried comment answers.

- **Notion**
  - **Shown:** global “Questions” database table/board; thread page with linked database filtered to that thread; side panel via linked view; Work Items relation.
  - **States:** Status select with the shared states; person-only permission to edit Answer/state.
  - **Answer capture:** Answer property plus child “Decision” page; options as select/multi-select; answered-by/date properties.
  - **Link:** relation properties to Work Items/PRs/commits/checklists; display stable IDs, not pasted URLs.
  - **Copy:** relations, multiple views over one record, API, global/thread scoping. **Skip:** freeform schema drift; URL-only links; weak keyboard/mobile flow.

- **Slack Lists**
  - **Shown:** list/inbox of Question items; thread message linked to list item; list fields for scope, state, answer, work IDs; reminders.
  - **States:** list status fields; person-only answer field.
  - **Answer capture:** structured list fields or workflow form, not thread reply alone.
  - **Link:** external stable IDs in fields; mirror to PR/commit/checklist via integration.
  - **Copy:** chat-adjacent reminders, lightweight capture. **Skip:** thread scrollback as canonical source; permalinks as IDs; agent closing items.

**3. Usual way to make this good**

1. Define the Question/Decision record and state machine before UI.
2. Pick one canonical store; make UI, agents, scripts read the same records.
3. Build one inbox + thread side panel + global view over that store.
4. Capture answers structurally: chosen option, rationale, person, time.
5. Force linking at answer time to commit/PR/plan/checklist IDs; show reverse links.
6. Enforce permissions: person answers/withdraws; agent creates/reads/links only.
7. Add keyboard command palette, single-column 390px view, no hover-only actions.
8. Pilot on real threads; measure unanswered age, answer reuse, orphaned questions, time-to-answer.

**4. One idea not thought of**
Make unanswered questions **blocking checks with signed answer receipts**: agent/CI must emit a “decision receipt” listing `Q-ID=chosen option` it relied on; PR/commit checks fail if a receipt cites an open/superseded answer or lacks a person-authored answer ID. This turns “honour earlier answers” into an enforceable provenance trail.

**5. Where best products fail**
GitHub buries answers in comments and merges auto-close too much. Linear treats workflow status as decisions and comments as truth. Notion gives flexible schema but no enforced states or fast triage. Slack keeps conversation adjacent but makes thread scrollback and permalinks the accidental source of truth. All struggle with global questions, person-only answer permissions, and durable links from answer to resolved work.

### GPT 6.2 Sol (Codex CLI, `gpt-6.2-sol`, read-only), round 1, verbatim

```md
OUGABOUGA

## SHOWCASE

### 1–2. Four products worth adapting

1. **Claude Code for answering in context.** `AskUserQuestion` shows choices and a write-in option in the active terminal session. The agent waits for the person's selection or text, which comes back as a tool result tied to the question. Linking that choice to a commit or plan takes a separate step. **Copy** the keyboard-friendly prompt. **Skip** making a live session the place the person has to return to.
2. **Microsoft Teams Approvals for answering later.** A request appears as a chat or channel card and in the Approvals app’s **Received** and **Sent** views. A pending request can be approved or rejected with a comment, or canceled by its requester. Request details and attachments supply the work context. **Copy** the shared queue and the record of who responded. **Skip** the default approve/reject form for open-ended choices.
3. **GitLab merge requests for connecting discussion to work.** Review threads appear under diff lines and in the merge request overview. People reply, resolve, and reopen them. Creating an issue from a thread links the follow-up and marks the thread resolved. Applying a code suggestion creates a commit. **Copy** the direct path from discussion to work. **Skip** resolving a question merely because someone filed a follow-up.
4. **Confluence DACI for finding the decision later.** A decision page puts the approver, options, status, and outcome together. When a choice is made, a person records the outcome and updates the status. A properties report can roll labeled pages into an index, and Jira work can be linked beside the outcome. **Copy** the scannable record of who chose what and why. **Skip** a separate document for every question.

### 3. Build the workflow in this order

1. **Give each question one record.** Store its stable ID, origin, scope, and choices. A message, approval prompt, or diff comment can open that record. Scope can be a thread or global.
2. **Make one Questions view.** Show **Open** and **History**, with **All**, **This thread**, and **Global** filters. An inline card opens the same record in a desktop drawer or a full-width phone view. Use 44 px touch targets, arrow keys within choices, an explicit submit button, and focus return on close.
3. **Make the answer a human action.** The person can choose an option, write in an answer, or confirm an existing reply as the answer. Save the choice, actor, time, and answer ID. Enforce human-only answer, withdrawal, and reopening at the write boundary. A revised answer keeps the original in history.
4. **Link implementation to the exact answer.** Give commits, PRs, plan rows, and checklist items typed backlinks using stable IDs. Show those links beside the answer. The UI, scripts, and agents read the same records. When an agent resumes, load the current decisions that apply to its work and the open questions it is waiting on.
5. **Test the return visit.** Ask from a diff on desktop, answer days later from the phone queue, then resume the agent and follow the answer to the resulting revision. Repeat keyboard-only. Change the answer and check that earlier work still shows the choice it implemented.

### 4. One idea to try

Let a person give an answer with a **condition for asking again**. “Use B while this API is private. Ask me again when the public release is ready.” Tie that condition to the release checklist item. When it reaches the named state, a follow-up appears in Questions. Earlier work keeps its original decision.

### 5. Where the products fall short

Most question systems assume their own boundary is enough. An agent prompt belongs to a run, a review thread to a merge request, and an approval to a request. Cross-thread decisions and superseded answers are where that breaks down. The query the person and agent both need is **“Which answer applied when this work was done, and does it still apply now?”**
```

## 3. Replicate best: what each reference shows where

Fetched 2026-12-08; a claim marked _(doc)_ is in the linked page, and nothing here is measured from a screenshot
because this note is a design pass, not a built screen. Row heights and radii come later, with the screenshots.

| Product                                                                                                                                                                        | What it shows, and where                                                                                                                                                                                                                                                                                                                         | Question states                                          | How an answer is captured                                                                                                                 | Link to the work it resolved                                                                                         | Verdict for maocode                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Linear** ([docs](https://linear.app/docs/comment-on-issues), [changelog](https://linear.app/changelog/2023-11-08-resolve-comments))                                          | Comments on an issue, threaded, in the issue's own pane; a resolved thread collapses on its first comment, or one chosen comment hides the rest; the issue is an object with a stable id (`ENG-123`), and its Inbox is the actor's queue of what needs them                                                                                      | open thread → resolved thread, reopenable; no "answered" | a reply, then Resolve from the `···` menu, right-click, or `⌘⌥Enter` (the same reply that resolves)                                       | relations to project/cycle/issues plus commit links through the GitHub integration; resolution is not proof of a fix | **copy** the stable id, the collapsing resolved thread, resolve-from-the-reply; **skip** a separate "Questions" issue team — a second object to file, triage and close                           |
| **GitHub PR review threads** ([docs](https://docs.github.com/en/pull-requests/concepts/resolving-reviews))                                                                     | Inline on the diff and in the PR timeline; the conversation list is the PR; `Resolve conversation` per thread, `Unresolve` reopens; a branch rule can require every conversation resolved before merge _(doc)_                                                                                                                                   | unresolved → resolved, reopenable                        | reply or suggested change; Resolve separately; the doc's own advice is to open an issue that links back for out-of-scope feedback _(doc)_ | commits on the branch, the PR, and the issue a thread links to; "resolved" means addressed, not shipped              | **copy** the inline anchor and the unresolved count; **skip** resolve-as-closure — it hides open questions (a round-1 seat called it "I replied", not "it shipped")                              |
| **Notion comments** ([help](https://www.notion.com/help/comments-mentions-and-reminders))                                                                                      | Top-level page discussions plus inline comments; the **discussions side panel lists every discussion on the page in the order it happened**, readable, replyable and resolvable without scrolling the page _(doc)_; a `Resolved` filter reopens; the page counts as resolved only when its last thread is resolved _(doc)_                       | open → resolved per thread, reopenable                   | reply, then hover ✔️ Resolve; a resolved thread is filtered out, not deleted                                                              | mentions and the page itself; no work ids                                                                            | **copy** the side panel listing every thread in page order, the Resolved filter, and "the page is clear only when its last thread is" — this is the closest shape to the thread's Questions card |
| **Figma comments** ([help](https://help.figma.com/hc/en-us/articles/360041547593-View-and-manage-comments))                                                                    | Pins on the canvas, clustered at low zoom; a right sidebar in comment mode lists every comment in the file (the page each sits on), sortable by date or unread, filterable by **show resolved**, **only your threads**, **only current page** _(doc)_; resolved comments hide from both canvas and sidebar, and `Show resolved` brings them back | open → resolved, unresolvable separately                 | a reply in the comment modal; Resolve in the top-right of the modal                                                                       | the canvas location (the node), no commit                                                                            | **copy** the filter set (resolved toggle, mine, current scope) and the right-sidebar list; **skip** comment pins for code — maocode already anchors code comments on diffs                       |
| **Slack saved items / To-dos** ([help](https://slack.com/help/articles/360042650274-Save-messages-and-files-for-later))                                                        | A private `Saved` section in Home; "Open in Home" returns to the message in context; a clean-up action moves items to `To-dos` with In progress / Archived / Completed tabs _(doc, and a Slack fan page's 2026-09 article)_                                                                                                                      | saved → to-do → completed/archived                       | save a message, then mark it done; no answer field                                                                                        | none, the message is the link                                                                                        | **skip** as a ledger (private, no answer, no work link); **copy** "open in context" as the row action that jumps to the message                                                                  |
| **Confluence Q&A / DACI** ([Q&A doc](https://confluence.atlassian.com/questions/questions-and-answers-407724478.html), partial fetch)                                          | Q&A: a question is a page with answers, an accepted answer, comment↔answer conversion _(search snippet)_; DACI: a decision page with approver, options, status and outcome (Sol's round-1 answer)                                                                                                                                                | question → answered → accepted                           | a page-level answer, an accepted answer                                                                                                   | Jira links beside the outcome (Sol)                                                                                  | **adapt** the accepted answer as a first-class field; **skip** a page per question                                                                                                               |
| **ChatGPT Projects / Claude Projects** ([OpenAI help](https://help.openai.com/en/articles/10169521-projects-in-chatgpt), [Anthropic](https://www.anthropic.com/news/projects)) | Projects group chats, files and instructions; chats outside a project cannot read its conversations _(doc)_                                                                                                                                                                                                                                      | none per question                                        | none                                                                                                                                      | none                                                                                                                 | **skip**: maocode already groups threads by project; a second grouping would duplicate it                                                                                                        |

What the references agree on:

1. **One object per thread of discussion**, with an id, an owner-visible state and a reopen path (Linear, GitHub,
   Notion, Figma, Confluence). None of them keeps the question only in the scrollback.
2. **A side panel that lists every discussion of the current document in order** (Notion, Figma) is what makes "come
   back later and see everything" work; the document itself is not the index.
3. **Resolve is a person's act, reversible, and filtering resolved is how the list stays short** (all of them).
4. **Resolution is not resolution of the work.** Every reference stops at "resolved": none proves the commit that
   fixed it, and two round-1 seats called that the main failure. The link from an answer to the work that implemented
   it is the part maocode has to add.

What none of them do that maocode needs:

1. Link an answer to a **revset, plan row, phase or checklist item**, with a commit that a check proves is on trunk.
2. Let the **agent ask** and the person answer, with the agent forbidden to answer/skip/close.
3. Degrade: the waiter and its answer must work with the work ledger plugin off; the ledger must work with the waiter
   off. One read model, two records.
4. Answer **in place** from the list (Linear and GitHub make you open the object; Notion and Figma reply in a modal).

## 4. Round 2: the design we leaned to, and the critique

The default sent verbatim (two records kept for two lifecycles; one read model over both; a thread side card; a global
list with URL filters; structured or reply-confirmed answers; person-only terminal states; no reminders; a 2-day
answered-without-link flag):

```md
Round 2. Below is the design we are leaning to. Answer from knowledge only; do not run commands or edit files.
Be concrete, under 800 words.

1. Two existing records stay, because their lifecycles differ. A REQUEST (person -> agent: build or change
   something) moves open -> answered/decided -> built -> landed (commit proven on trunk) -> closed or declined, and
   its source of truth is a typed line in a work-plan file, checked in CI. A QUESTION (agent -> person: choose an
   option, confirm a tradeoff, pick a mockup, with options and a sandboxed HTML preview) moves open ->
   answered/skipped/withdrawn/expired, and lives in the server database because the asking run blocks on it.
2. Both record the same links: commit or revset, PR/change request, plan, phase, checklist item, plus the message
   anchor it was asked at. Links are stable ids; additionally a commit trailer ("Question: <id>", "Plan: <row>")
   records which work resolved it, so a mutable pointer cannot rot.
3. One read model, two surfaces. A thread side card ("Questions"): open first, each row answerable in place with the
   same option widget as the inline card, answered rows show the answer and the linked fix. A global list panel with
   filters (asked: me|agent, state, thread, project, link kind), state in the URL. The inbox keeps one row per open
   question that opens the panel on that row.
4. Answers are captured two ways: structured (option(s) + optional typed text), or the agent records a chat reply as
   the answer with that reply's message id as evidence, refused unless the message is the person's own. Agents may
   never answer, skip or close; only the person does. The agent may withdraw its own unanswered question (turn
   cancelled); an unanswered question expires.
5. The list merges requests and questions by DIRECTION, not by lifecycle: one list, one place to come back to, each
   row labelled "you asked" / "asked you"; each keeps its own states and its own write path.
6. No reminders or auto-close for questions: open questions show a count on the card and in the rail; an answered
   question with no work link after 2 days is flagged in the list, not notified.

Questions:

1. What would you change in this default, and where does it break?
2. Which of the six points is wrong, and what should replace it?
3. What in your round-1 answer do you now drop or downgrade?
4. The single risk you would test first.
```

### DeepSeek 4.1 Flash (`opencode-go-mathias`), round 2, verbatim

I would keep the two-record split. The split is right because the blocking/write semantics are genuinely different. I would change the claim that a work-plan line is the source of truth for a REQUEST, and I would harden the question answer/expiry path.

1. What I’d change, and where it breaks

- Make the REQUEST record own its lifecycle; the plan row, PR, commit/revset, checklist item, and message anchor are links. The plan line can be the source of truth for plan phase/checklist state, but not for the request itself. Otherwise a request that predates a plan, or is declined before planning, has nowhere canonical to live.
- Treat commit trailers as evidence/index, not the link source of truth. Keep stable ids and trailers, but store links in a resolution/link table too. Trailers rot under squash/rebase mistakes, typos, multiple resolutions, and indexing delay; they should not be the only way the read model knows what resolved a question.
- Make answer capture server-authoritative. If an agent may “record a chat reply as the answer,” the server must resolve the message author and message id and reject anything not from the person. Better: the agent proposes “message <id> answers <question>,” and the person confirms in the card, or the person explicitly clicks “use reply.” Agents must never mutate answer state directly.
- Resolve the expiry contradiction. Point 1 says unanswered questions expire; point 6 says no auto-close. Expiry is an automatic terminal transition. Replace “no auto-close” with “no reminders and no silent closure; expiry is an explicit terminal state with reason and visibility.”
- Do not let the merged list become the data model. It is a read projection over two records with different write paths. That is fine, but only if row actions dispatch to the correct command and state labels remain distinct.

Where it breaks: request-before-plan; plan-file merge conflicts and CI lag; agent crash leaving a blocked run; duplicate answers racing with expiry/withdrawal; chat replies misattributed; answered questions with no work link disappearing from the inbox; and trailer indexing delays making “landed” look unresolved.

2. Which point is wrong, and what replaces it

Point 1 is wrong as written: “source of truth is a typed line in a work-plan file.” Replace with: the request record is canonical; the work-plan line, PR, commit, and checklist item are stable links. If you insist on git-as-SoT, use an append-only request event file checked in CI, not the mutable plan row.

Point 4 also needs correction: “agent records a chat reply as the answer” is too much authority. Replace with person-confirmed capture, or server-side verification plus idempotent answer command. Point 6 needs the expiry fix above.

3. What I drop/downgrade from round 1

I drop the idea that a git-tracked plan line can be the canonical request record. I downgrade “one merged list” from a data-model claim to a read-model claim. I downgrade commit trailers from link source of truth to immutable evidence. I would not spend early effort on reminders; counts and flags are enough, provided expiry is explicit.

4. Single risk to test first

Test the blocking question state machine under races and retries: agent asks, blocks; person answers structurally; agent retries the same ask; a chat reply from a non-person arrives; expiry and withdrawal race the answer; duplicate answers arrive. Assert exactly one terminal state, no agent-written answer, no double-unblock, and deterministic evidence. That is the part that can deadlock runs or corrupt trust.

### DeepSeek 4.1 Flash (`opencode-go-alex`), round 2, verbatim

1. **What I’d change / where it breaks**

Keep the two records and two lifecycles. The default breaks in three places.

- **Request source of truth:** a typed line in a checked-in work-plan file cannot safely be the _state_ store. It breaks under rebase/amend/squash, merge conflicts, row deletion, and reverts: CI sees only the final file, not history, so “landed” can be stale or unproven. Change: the plan row is the **intent/spec** with a stable id; request transitions are an append-only event stream (CI/merge-queue/trailer-derived) projected into state. “Landed” requires proof on trunk plus revert awareness.
- **Question answer capture:** the DB is fine for blocking, but agent-recorded chat replies are a trust hole. Ownership of the message id is not enough: quoted/forwarded/edited/deleted messages, wrong thread, ambiguous option, or agent-chosen mapping can all spoof intent. Change: only a person-authored action creates `answered/skipped/withdrawn/closed`; the agent may attach a candidate message as **evidence/proposal**, but cannot commit the terminal transition without person confirmation or a strict system-verified direct-reply mapping.
- **Unified list:** merging by direction is good UX, but it must be a read-only projection. It breaks if it becomes a second write surface with duplicated state logic. Actions should dispatch to the request writer or question writer; the list row is a navigational projection, not a record.
- **Expiry:** “no reminders or auto-close” conflicts with “an unanswered question expires.” Replace with: no reminders/nudges; explicit TTL expiry is allowed and is a visible terminal state, with the blocked run unblocked by an `expired` event.

2. **Which point is wrong, and replacement**

- **Point 4 is wrong as written.** Replace “the agent records a chat reply as the answer” with: “the person answers via structured UI, or the system accepts a person-authored direct reply as a signed answer event with message id, author id, question id, chosen option/text, content hash, and idempotency key. The agent may only propose evidence; it cannot answer, skip, close, or map an ambiguous reply.”
- **Point 6 is partly wrong.** Replace “No reminders or auto-close” with “No reminders; explicit TTL expiry for unanswered questions is allowed and is an auto-terminal state shown as a deadline.”
- **Point 1 needs a downgrade:** the plan line is not the source of truth for request state; it is the source of intent. State is the projection of append-only transitions plus trunk proof.
- **Point 2 is not wrong but overtrusted:** commit trailers are evidence/corroboration, not the mutable pointer. Stable ids remain good.

3. **What I drop/downgrade from round 1**

I’d drop any unified lifecycle or single write model for requests and questions. Keep one read model, not one state machine. I’d downgrade the global list/inbox from canonical record to projection and navigation. I’d downgrade commit trailers from source of truth to evidence. I’d downgrade plan-file status edits from authoritative state to intent updates. I’d keep expiry only as an explicit TTL, not as silent auto-close.

4. **Single risk to test first**

**Answer provenance/authorization.** Test whether an agent or non-person can make a question terminal by supplying a message id that is forwarded, quoted, edited, deleted, from another thread, ambiguous, or retried. The system must fail closed: no terminal transition unless the person is authenticated and the reply maps unambiguously to one open question and one option/text. If this fails, the blocking-run model and the unified inbox are both untrustworthy.

### GPT 6.2 Sol (Codex CLI, read-only), round 2, verbatim

OUGABOUGA

**SHOWCASE**

1. ⚠ **Replace #4’s chat capture rule.** A person’s “yes” can belong to another question in the same thread. Let the assigned person answer through the widget or explicitly attach their own reply to the question. An agent can suggest a reply and prefill an interpretation for the person to confirm. Save the confirmed answer against the question’s fixed options and preview, with the reply revision as evidence. Park the run at a durable checkpoint. Commit the terminal outcome and its wake event together, and deduplicate continuation by question ID. Skip and expiry return an unresolved decision. Cancellation withdraws the question if it’s still open.

2. ⚠ **Fix landing proof in #1 and #2.** Let `declined` branch from triage and reserve `closed` for explicit acceptance. Give each plan an authoritative ref so new requests appear before their fixes merge. Put the stable IDs in the final commit’s trailers, including on squash merges. After verifying that the final commit is reachable from the configured trunk, record the repository and commit ID in the plan row and advance it to `landed`. A pre-merge check can validate IDs and trailer syntax. The trunk check belongs after merge.

3. ⚠ **Make #3 and #5 viewer-aware.** In a shared thread, a question can be addressed to someone else. Use `You asked` and `Asked you` when the viewer is the requester or responder. Show participant names on other visible rows. Key inbox entries by question and recipient, and open the row by stable ID so the link still works if someone answered before the click. Keep answer controls outside the isolated HTML preview.

4. ⚠ **Replace #6’s blanket two-day flag.** A mockup choice or a decision to leave behavior alone can be complete without a work link. Flag a missing link only when the person explicitly agreed to follow-up work. An open request is enough to track that follow-up while it’s being built. Show the expiry deadline on questions that are blocking a run.

5. **Round 1.** I lack the earlier answer, so these cuts are conditional. Drop any proposal for a universal writable decision record or a separate decisions inbox. Downgrade automatic chat capture to a suggestion the person confirms.

6. **First test.** Open two questions for the same person, each blocking a different run. Have the person reply “yes” to the first, then have the agent submit that genuine reply as evidence for the second. The second question must stay open with zero resumptions. When the person confirms the reply on the first question, only the first run advances, once.

## 5. The Opus seat's review (7/10) and the lead's decisions

After §4 the lead added one more seat: Claude Opus 5.5, read-only, on the design as written (option B, two records, one
read model, the panel shape, the operations table). Its question back to the lead was whether `workstream` should
contribute its ask rows instead of `questions.board` reading asks itself. Verbatim:

```md
OUGABOUGA

**SHOWCASE**

**(a) Is option B right?** ✓ Yes, but tighten it. The ask and the question have different write paths. The question
blocks a run and lives in SQLite (`questions.ts:221-234`, `question-contracts.ts:22`). The ask is a checked line in a
markdown file (`markdown.ts:44-57`). Rule 15 asks for one place to read, not one state machine, so two records are
fine. Option A also breaks golden rule 1: `agent-loop` would have to depend on `workstream`, which is off by default
(WH32, `work-hierarchy.md:86`).

- ⚠ **Gap the note misses:** `workstream.board` already projects asks (`board.ts:42-46, 99-103`). The Work panel
  `workstream.work` with `multiple: true` already ships (`ui-metadata.ts:4-19, 45`). So the note's "Asks section
  deferred" (row at doc:16) is stale. A second ask projection inside `questions.board` would be a rule-15 duplicate.
- **Fix:** `questions.board` (agent-loop) projects questions only. `workstream` contributes its ask rows through
  `contribute(questions.board).impl/finalize`, built from its own `askStage`. The dependency then runs workstream →
  agent-loop, and turning either plugin off degrades cleanly.

**(b) What fails first?** ✓ The anchor and the provenance.

1. `byCall` still finds the asking tool call by scanning the last 200 messages (`questions.ts:263`). That is also the
   "already posted?" check for relayed questions. Store the anchor in slice 1 or old threads stay unlinkable.
2. `questions.answer` checks only the caller ("Only a person answers", `question-contracts.ts:114`). A `fromMessageId`
   has no check that the message is the person's own, in the right thread, for this question. Sol's two-question "yes"
   test (doc:369) is the right first red test.
3. The `pending` → `open` rename touches the SQL literals at `questions.ts:316, 374, 439`. Pre-release, so do it in
   place.

**(c) Own panel kind or a lens inside Work?** Own panel kind `questions.questions`. It must work with workstream off.
A lens inside Work would vanish exactly when the questions still matter. The Work card (rank 350) and Work rows link
into it. Do not copy the Questions list into Work.

**(d) Reopen WH30?** No. WH30 is PREFERRED and built. The "rebase, amend, revert" objection is mostly answered
already: `trailers.ts:5-10` handles `Work-Revert` and "This reverts commit", and squash repeats count once. Log the
Flashes' "intent vs state" point as an OPEN note only. Never mark an ask `landed` from the file line alone; `check.ts`
already requires proof that the commit is on trunk.

**(e) Ready to build slice 1:** **7/10**. Slice 1 = ops 1–4 and 6 (anchor, provenance, withdraw, list). It is well
specified with failing-first tests (doc:504-519). It loses points because:

1. the duplicate ask projection above is not resolved;
2. `about: WorkLink[]` in op 1 pulls in the link schema before op 5 defines it. Drop it from slice 1.
3. the inbox dedupe key for a question is not given. `publishQuestionAsked` (`questions.ts:278`) passes no dedupe key.
   Specify `question:<id>:<recipient>`.

**FEEDBACK NEEDED**

1. Should `workstream` contribute its ask rows into `questions.board`, instead of `questions.board` reading asks
   itself? I recommend yes.

Verified: `jj file show -r main@origin` and grep on the files cited above.
Unverified: `check.ts` trunk proof (cited from the WH30 row text); inbox per-recipient grouping beyond `plugin.ts:378,
906`.
```

**The lead's decisions (2026-12-08), folding this review in:**

1. `questions.board` lives in `agent-loop` and projects **questions only**; `workstream` contributes its ask rows with
   `contribute(questions.board)` from its own `askStage`. `workstream.board` already projects asks, so there is no
   second ask projection and the "Asks section deferred" row in §1 is stale (fixed there).
2. The panel kind is its own, `questions.questions`; the Work card and Work rows **link into it, never copy it**.
3. WH30 stays exactly as it is. The Flashes' intent-vs-state point is recorded as an OPEN note in §8.6, not folded
   into this design; no ask is ever marked `landed` from the file line alone.
4. Slice 1 is ops 1–4 and 6 as §8.5 lists them, and op 1 drops `about: WorkLink[]` (op 5 defines the link schema later).
5. The inbox dedupe key for a question is `question:<id>:<recipient>` (one row per open question per recipient).

Readiness: 7/10 as reviewed; every point that lost it is now resolved here or deferred to the owner (WH30's state
source, §8.6 point 1).

## 6. What the seats agreed on

| Point                                                  | Flash mathias                                                                           | Flash alex                                                                                               | Sol                                                                                                      | Folded in as                                                                                                             |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Keep two records, two lifecycles; one read model       | "the split is right, blocking/write semantics differ"                                   | "keep one read model, not one state machine"                                                             | "viewer-aware", list is a projection                                                                     | two records, one `QuestionRow` projection; row actions dispatch to the owning writer                                     |
| A typed plan line cannot be the request's state source | "request record owns its lifecycle; a request that predates a plan has nowhere to live" | "the plan row is the intent/spec, transitions are events; landed needs trunk proof and revert awareness" | "give each plan an authoritative ref; advance after the trunk check"                                     | out of scope here: WH30 keeps markdown as the ask's state source; this note records the tension and does not reopen WH30 |
| Commit trailers are evidence, not the link source      | yes                                                                                     | yes                                                                                                      | "stable ids in the final commit's trailers, incl. squash"                                                | explicit `links` on the record; trailers are an extra, derived label, never the only pointer                             |
| Chat replies are not answers until the person confirms | "the agent proposes, the person confirms, or the server verifies author/message id"     | "fail closed on forwarded/edited/ambiguous replies; no agent terminal transition"                        | "two open questions, a genuine 'yes' proposed for the wrong one: it must stay open and resume zero runs" | `questions.proposeAnswer` (agent, never terminal) + a one-click "Use this reply" confirmation by the person              |
| Expiry is a visible deadline, not auto-close           | "replace no-auto-close with no-reminders plus explicit expiry"                          | same                                                                                                     | "show the expiry deadline on questions blocking a run"                                                   | `expired` stays a terminal state with a reason; the list shows the deadline                                              |
| Merged list is a projection with distinct labels       | "only if row actions dispatch to the right command and labels stay distinct"            | "a second write surface would duplicate state logic"                                                     | "viewer-aware 'You asked'/'Asked you', names for others"                                                 | `direction` + labels, one writer per row, participant names when not the viewer                                          |
| Missing-link flag only when follow-up was agreed       | —                                                                                       | —                                                                                                        | "a mockup choice can be complete without a work link"                                                    | flag only when the answer created follow-up work (an ask or linked plan row); otherwise a quiet "no work link" fact      |
| First test: the answer provenance race                 | state machine under answer/expiry/withdrawal/reply races                                | provenance/authorization fail-closed                                                                     | the two-question "yes" test                                                                              | slice 1 and 2 below                                                                                                      |
| Inbox keyed by question + recipient                    | —                                                                                       | —                                                                                                        | yes                                                                                                      | one row per open question per recipient, deduped with the run's notice                                                   |

Dropped from round 1: the universal writable decision record and a separate decisions inbox (Sol), "plan file as the
request's source of truth" (both Flashes), commit trailers as the source of truth, and the 12 h/48 h clock for
questions (the ask ledger's clocks are WH30's; questions get counts and a deadline, not nudges).

## 7. The options

**A. Extend the ask to both directions (one record, one file).** Add `direction: owner|agent` and a `kind:` to the WH30
line; `questions.ask` writes an ask line and drops the SQLite record. One list, one lifecycle, one file, one check.
Rejected: `agent-loop` would depend on `workstream`, which is an optional plugin that ships off by default (WH32) and
must be disableable (golden rule 1); a question's options, sandboxed preview and the blocking wait do not fit a line
grammar; and the machine would write a repository file from inside a waiting tool call.

**B. Two records, one read model, two surfaces (picked).** Keep the ask (person → agent, work lifecycle, typed markdown,
trunk proof) and the question (agent → person, decision with options, SQLite because the run blocks). Extend the
question with the stored anchor, work links, `withdrawn`, answer history and a reply-confirmation path; add `links:` to
the ask line; add one `questions.board` projection over both plus a thread **Questions** context card and one global
**Questions** panel. `questions.board` lives in `agent-loop` and projects questions only; `workstream` contributes its
ask rows with `contribute(questions.board)` from its own `askStage`, so the dependency runs workstream → agent-loop and
there is no second ask projection. Rows dispatch to the owning writer, so there is one write path per lifecycle and one
place to read.

**C. A separate questions plugin with its own ledger and no merge.** Simplest build, but it leaves the owner with two
lists (asks in Work, questions elsewhere) and a second place to come back to: rejected for golden rule 15, because the
read concern is the same even when the lifecycles are not.

Pick **B**. It is the only option that satisfies both "one place to see everything asked" and "a plugin can be off".

## 8. The design

### 8.1 Records and the shared link

A question keeps its own lifecycle in `inbox_questions`; the JSON column already holds the whole record, so the new
fields are additive (one migration for the new tables and code, no rewrite of the rows):

| Field                                | Shape                                                                                                                 | Rule                                                                                                                                                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anchor`                             | a row in `inbox_question_anchors`: `{ questionId, threadId, callId, messageId }`, one per asking or relayed tool call | written at ask time; `questions.get` by `threadId + callId` reads this indexed row, so neither a card nor a relay retry scans messages. Questions asked before the table fall back to the old lookup once, which then stores the anchor |
| `scope`                              | `thread` \| `global`                                                                                                  | derived from `threadId`; a global question has none and appears only in the panel                                                                                                                                                       |
| `status`                             | `open` \| `answered` \| `skipped` \| `withdrawn` \| `expired`                                                         | `pending` is renamed `open` in place (literals, SQL and the card); `withdrawn` is new (the agent cancelled the ask, the run no longer waits)                                                                                            |
| `answer`                             | `{ selected, custom, by, at, fromMessageId? }` or null                                                                | the person's choice; `fromMessageId` is set only when the person confirmed a chat reply the agent proposed for this question                                                                                                            |
| `answers`                            | the same shape, append-only                                                                                           | a later answer supersedes the earlier one; the list shows the latest and "2 earlier" opens the history; no answer is ever rewritten                                                                                                     |
| `proposal`                           | `{ messageId, selected, custom, by, at }` or absent                                                                   | written by `questions.proposeAnswer` from one of the person's messages; never terminal, never wakes a run; the card offers "Use this reply" for the person to confirm                                                                   |
| `links`                              | `WorkLink[]`, append-only `{ kind, value, label?, at, by }`                                                           | typed: `change`, `commit`, `revset`, `pr`, `plan`, `phase`, `check`, `ask`, `message`, `annotation`; `commit`/`change` are proven on trunk when the workstream ledger is loaded, otherwise shown `?`                                    |
| `askedAt`, `answeredAt`, `updatedAt` | epoch ms                                                                                                              | the list's order and its "since you last looked" delta                                                                                                                                                                                  |

One reply answers one question: the answer's `fromMessageId` is unique in the table (`inbox_questions_from_message`),
so the same "yes" cannot settle two questions. Op 1 stores the anchor and nothing else: `about: WorkLink[]` waits for
op 5, which defines the link schema (the lead's call on the Opus review).

An ask line gains one field beside WH30's grammar: `links:` (space-separated `plan:<file>[/<row>]`,
`phase:<id>`, `check:<^id>`, `pr:<number>`; a commit stays `rev:` because the check already proves that one).
`workstream.check` validates the shape and, when the file is readable, that the plan row or checklist id exists.

### 8.2 The projection

```ts
QuestionRow = {
  id: string                 // 'q:<question id>' | 'a:<ask ^id>' — stable, prefixed by source
  source: 'question' | 'ask'
  direction: 'asked-me' | 'me-asked'   // rendered "Asked you" / "You asked"
  threadId: string | null
  anchor: { messageId: string; callId: string } | null   // from inbox_question_anchors, never a message scan
  text: string
  options: Option[]          // questions only
  status: 'open'|'answered'|'skipped'|'withdrawn'|'expired'|'built'|'landed'|'closed'|'declined'
  answer: { kind: 'choice'|'text'|'none'; text: string; selected: string[]; by: string; at: number; messageId?: string } | null
  proposal: ... | null
  links: WorkLink[]
  askedAt: number; answeredAt?: number; updatedAt: number; expiresAt?: number
  needsPerson: boolean        // an open question, or an ask whose owner is the person
}
```

Statuses keep their own vocabularies in the rows: a question never becomes `built` or `landed` (its `links` decide the
badge), and an ask never becomes `skipped`. The projection normalizes only for grouping and filters, which is what
lets one list answer "what is open" without pretending the two lifecycles are one. This is the seats' correction: one
read model, not one state machine.

### 8.3 Where it shows

1. **Thread context column: a `Questions` card** (`ContextCard`, rank 340, before Work at 350; `needs` = "N questions
   wait for your answer"). Open questions first, newest answer next, then older answers collapsed behind a count.
   Each row: the question in one line, `Asked you`/`You asked`, the answer excerpt (`→ B` or the typed text), a link
   chip when work is linked (`landed · 940b0ff3`). A row opens the panel on that row; an open row answers in place
   through an island that reuses the question card's option widget (same command, same validation; no second composer).
   This is the owner's "right-side floating cards": the context column, not floating overlays, because it is already
   the thread's at-a-glance column and it folds on narrow panes instead of covering the timeline.
2. **The `Questions` panel** (`questions.questions`, `multiple: true`, params `thread`, `item`, `status`, `direction`;
   filters and selection in the URL through the typed URL state). It is its own panel kind because the record must work
   with `workstream` off; the Work card and Work rows link into it and never copy the list. Groups: Open, Answered, History (skipped/withdrawn/
   expired/declined); rows expand to the full question, answer, history, links, "Open in thread" and "Jump to the
   reply". One panel can be pinned to a thread (`thread:` filter) and another global; two instances keep their own
   filters (rule 7). Opened from the palette ("Questions"), the context card, a rail entry, and any linked row.
3. **Inbox: one row per open question per recipient**, not one per notification. Its press opens the panel on that
   row by stable id (Sol: the id still resolves if someone answered first), not the raw thread. Run approvals stay
   their own kind; the inbox is the notification surface, the panel is the ledger.
4. **Work card and Work panel: links, not a second list.** An ask or work row with linked questions shows a
   "Questions (n)" line that opens the panel filtered by that `plan:`/`check:`/`ask:` id. The Work panel keeps asks by
   state (WH30); the Questions panel is the one list of questions.
5. **CLI, MCP and palette from the same declaration**: `mao questions list --status all --thread … --direction
   asked-me`, `mao questions board --json` (the projection), `mao questions link <id> --plan … --pr …`,
   `mao questions propose-answer …`; every op is a palette row and an MCP tool. The agent gets `questions.list` and
   `questions.get` with links, and a resumed thread's prompt carries the answers it must honour (a bounded line, like
   the Work card, not a dump).
6. **Phone (390 px)**: the context column becomes the strip; pressing the Questions line opens a full-width sheet
   listing the same rows; the answer widget takes the full width, 44 px targets, the sheet keeps the filter in the URL.

### 8.4 How an answer is captured

1. **Structured**: the person presses an option and Submit in the timeline card, the thread card, the panel row or the
   inbox row — one command, `questions.answer`, one validation path. Selected + optional typed text, `by` = the person,
   `at` = now.
2. **A chat reply**: the agent may call `questions.proposeAnswer { id, messageId, selected?, custom? }` (never
   terminal, never wakes a run). The card and the panel show "Use your reply as the answer: B" — the person's click
   calls `questions.answer` with `fromMessageId` and records the reply as evidence. Without that click the question
   stays `open` and the list says "a reply is waiting to be confirmed". This is the seats' fix: an agent's claim over a
   message is not a person's answer, and a "yes" cannot be borrowed for another question. Slice 1 enforces exactly
   that: the message must be the person's own (`author.kind === 'human'`, the recipient, no `onBehalfOf`), in the
   question's thread, posted after the question was asked, equal to the proposal stored on this question, and not
   already the answer of another question.
3. **Skip**: "Continue without" → `skipped`, a decision with no answer text, still a person's.
4. **Withdraw**: the agent cancels its own open question (cancelled turn, found the answer elsewhere) →
   `withdrawn`; the waiting call returns at once with a note and nothing resumes. Only the agent that asked it, or the
   person it waits on, withdraws; an answered, skipped or expired question refuses. The person may undo a withdraw while
   editing (the state reopens only if the asking run can still wait; otherwise the card says the run is gone).
5. **Expiry**: the TTL is a visible deadline on the card and in the list (`expiresAt`), not a reminder; `expired` is a
   terminal state with a reason and a late answer still wakes the thread as a message (today's `late` path).
6. **Never**: no agent-written terminal state, no auto-close, no parse of arbitrary replies, no reminder.

### 8.5 Operations and slices

| #   | Operation                                                         | Kind                       | What                                                                                                                | Failing-first test                                                                                                                                                 |
| --- | ----------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `questions.ask` (extend)                                          | mutation                   | stores the anchor in `inbox_question_anchors` (no `about`, which waits for op 5)                                    | a card still finds the question after 500 later messages, so the 200-message scan is gone; a question whose call page rolled over falls back once                  |
| 2   | `questions.answer` (extend)                                       | mutation                   | `fromMessageId` only from the person, in this thread, after the question, for this proposal, one question per reply | an agent caller is refused; another thread's message is refused; a reply from before the question is refused; duplicate confirm is idempotent and resumes once     |
| 3   | `questions.proposeAnswer`                                         | mutation                   | the agent's non-terminal proposal                                                                                   | the proposal never changes status, never wakes a run; a genuine "yes" proposed for the wrong question leaves that run blocked                                      |
| 4   | `questions.withdraw`                                              | mutation                   | the agent's own open question                                                                                       | withdrawing after the answer is refused; another agent is refused; the waiting call returns `withdrawn` with a note and nothing resumes                            |
| 5   | `questions.link`                                                  | mutation                   | append a typed link, remove one's own                                                                               | kinds validate; a plan/check id that does not exist is refused when readable; link does not claim trunk proof                                                      |
| 6   | `questions.list` / `.get` (extend)                                | query                      | status filters (default `open`, `all`, or one status), thread; the anchor resolves a call                           | an old question resolves by id without scanning messages; `--status all` returns answered ones                                                                     |
| 7   | `questions.board`                                                 | query                      | the projection over questions and asks                                                                              | `agent-loop` projects questions only; the workstream contributes its ask rows; asks appear only when the workstream ledger is loaded; no id collides               |
| 8   | `workstream.asks.*` + `links:`                                    | mutation/check             | plan, phase, check and PR links on an ask line                                                                      | a malformed `links:` fails the check; a landed ask with a `plan:` row that does not exist fails                                                                    |
| 9   | `questions.thread` card + `questions.questions` panel + inbox row | UI (islands, one composer) | card, panel, URL state, in-place answer, phone sheet                                                                | two panels keep their own filters; keyboard-only walk; a question answered meanwhile is not a dead click; visual council (lead's Opus + Flash ×2 + Sol) median ≥ 8 |

Order: 1, 2, 3, 4, 6 first (the record and its provenance), then 7 and 5 (the projection and the links), then 8 (the
ask's links), then 9 (the surfaces, after the visual council). The first test to run is Sol's: two open questions on
two runs, the person's "yes" to the first proposed for the second — the second stays open, zero resumptions — then the
person's confirmation advances only the first run, once. Slice 1 is ops 1, 2, 3, 4 and 6, and it is built
(`plugins/agent-loop/test/questions-provenance.test.ts`). The inbox row's dedupe key is `question:<id>:<recipient>`.

### 8.6 What this design does not solve, and the open questions

1. **WH30's state source.** Both Flashes argued a checked-in plan line cannot be the request's state source (rebase,
   amend, revert). WH30 is already `PREFERRED` and built and the lead keeps it as is: this note does not reopen it.
   Opus's answer stands as the recorded evidence (`trailers.ts:5-10` already handles `Work-Revert` and "This reverts
   commit", squash repeats count once, and `check.ts` proves the commit on trunk). **OPEN**: never mark an ask `landed`
   from the file line alone — the trunk proof stays the only source of `landed`, and the Flashes' intent-vs-state point
   waits for a later decision on the plans row, not silently folded into a question design.
2. **Approvals and prose questions stay out** of the projection for now: an approval is a run's gate, and a
   `FEEDBACK NEEDED` block has no record. A later slice can project approvals (they already have a run, a card and an
   inbox row) and teach `workstream.asks.capture` to propose asks from the agent's prose; neither is needed for the
   owner's "asked and answered with a link".
3. **No cross-question decision graph.** The newest answer plus its history is enough to know which answer applies;
   supersession across questions is a bigger model the seats liked but did not need.
4. **Nothing proves an answer is right**, only who gave it, when, and what it was applied to. A work link is a claim
   unless the commit is proven on trunk; the list marks the difference (`?` vs a commit).
5. **Questions do not get nudges.** The count on the card and the deadline are the reminder. If the owner wants one,
   it is the inbox's routing, not a second notifier.
6. **Settled by the lead**: the panel is its own kind `questions.questions` (it must work with `workstream` off); the
   Work card and Work rows link into it and never copy the list; `workstream` contributes its ask rows into
   `questions.board`; `direction` reads "You asked / Asked you" and names the other participant on rows they did not
   write.

## Sources

Round 1 and round 2 answers were produced 2026-12-08 through `lead-tools/briefs/flash-seat.sh` (`opencode-go-mathias`,
`opencode-go-alex`) and `codex exec -m gpt-6.2-sol -s read-only`, each from the workspace, read-only, on the neutral
prompt above; the answer files are kept under `.tmp/r108/` in this workspace until the note is committed, and the text
above is copied verbatim. Sol's answers open with `OUGABOUGA` because it inherits the global caveman instruction; left
as delivered. Sol's round-1 answer sits in a fenced block only because its own `##` headings would otherwise break this
note's outline; the text inside is unchanged. The lead added the Opus seat (§5), read-only as a DSH subagent on the
Claude R route, and its answer is quoted verbatim there too.

Reference pages fetched 2026-12-08: Linear's comment docs and 2023-11-08 changelog; GitHub's "Resolving reviews" and
"Commenting on a pull request"; Notion's comments help; Figma's "View and manage comments"; Slack's "Save messages and
files for later"; Confluence's Questions and answers page (partial fetch, marked); OpenAI's Projects help and
Anthropic's Projects announcement.

Code read for §1: `plugins/agent-loop/src/questions.ts`, `question-contracts.ts`, `web-views.ts`, `ui/question-card.js`;
`plugins/workstream/src/asks.ts`, `ui-metadata.ts`, `markdown.ts`, `check.ts`; `plugins/inbox/src/plugin.ts`;
`plugins/annotations/src/plugin.ts`; `packages/runtime-contracts/src/context-cards.ts`;
`plans/work/work-hierarchy.md` (WH30, WH32) and `plans/work/asks.md`.

## Decision row

Recorded as an `OPEN` row in [plans/31-deferred.md](../../plans/31-deferred.md) (Web UI) until the owner's word. The
lead folded the Opus review (§5) and fixed the five decisions above; **slice 1 is built** — the anchor, the answer
provenance, the proposal, the withdraw and the list filters — in
`plugins/agent-loop/test/questions-provenance.test.ts`, with the `pending` → `open` rename and the
`question:<id>:<recipient>` inbox key in the same change. The `WH33` row in `plans/work/work-hierarchy.md` is the lead's
to add once the owner picks the panel shape. Adopt / adapt / reject verdicts for the references above belong in
[plans/15-inspiration.md](../../plans/15-inspiration.md) with this note as the source.
