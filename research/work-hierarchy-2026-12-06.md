# Work hierarchy for deterministic recaps, 2026-12-06

Owner ask (2026-12-06): a thread has a checklist (the deepest layer); zooming out, the checklist belongs to a plan, a
plan to a phase, a phase to a work queue; goals relate somehow; many of each per layer; each layer has zero, one or
several backends (markdown files, GitHub issues, a plugin's own SQLite), the owner prefers markdown. A recap or a
changelog then becomes "what landed, linked to which checklist item of which plan, phase and queue". The plan this
research feeds is [plans/work/work-hierarchy.md](../plans/work/work-hierarchy.md).

## 1. What notrecode has on main today

| Layer it could be   | Where                                                                                                                                                                                                                                                                                                                                                            | Shape                                                                                                                    | Gap for the ask                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Thread checklist    | `plugins/agent-plan/src/contracts.ts:62` (`todos.write`), `:71` (`todos.get`), table `agent_plan_writes` (`store.ts:16`)                                                                                                                                                                                                                                         | Per thread, the whole list each write, `{ content, status }`, at most 50, no id per line                                 | No id per item, no link to anything above it; rewritten wholesale each turn                                              |
| Executable plan     | `plugins/plans/src/contracts.ts:94` (`Step`), `:114` (`PlanDefinition`), `:317` (`plans.start`, `stepsFrom: 'todos'` at `:324`), `:331` (`plans.fromTodos`, `from-todos.ts`); Plans panel `ui-metadata.ts:4`; decisions in [plans/32-plans-as-steps.md](../plans/32-plans-as-steps.md)                                                                        | A durable `plan.run`: ordered steps, each with a win condition (`Checks`, `Judge`, `Approval`, `Event`), journaled proof | Lives in one thread as a run; not a document, no parent, not linked to landed revisions                                  |
| Standing objective  | `plugins/goals/src/contracts.ts:136` (`goals.create`) … `:293` (`goals.progress`)                                                                                                                                                                                                                                                                                | A loop per thread with prose as the stop rule, evidence on completion                                                    | Names no work node                                                                                                       |
| Work item, board    | `plugins/backlog/src/contracts.ts:80` (`Item`, `parent` at `:88`), `:269` (`backlog.ready`), `:279` (`backlog.split`), `:494` (`backlog.start`: item → thread + workspace + run → review); `b:<id>` refs (`refs.ts:2`); trackers `trackers/github.ts`, `trackers/linear.ts`; `task-collab` on top                                                                | SQLite items with parent/children, links, readiness, claims, external refs with two-way GitHub/Linear sync               | Already a hierarchy of any depth, but one flat kind; no markdown backend; no link from a landed revision back to an item |
| Landing             | `plugins/workspace-jj/src/contracts.ts:454` (`workspaces.integrate`, `trailers` at `:473`, idempotent trailers `:19-25`); `plugins/integration-queue/src/contracts.ts:279` (`integrations.enqueue`, `landed` status `:13`); `plugins/team/src/settings.ts:15` (`Notrecode-Thread` trailer), `commit-links.ts:14`, `contracts.ts:570` (`thread-of` reads it back) | Every integrated revision can carry Git trailers; the team plugin already stamps the thread link; `thread-of` parses it  | The trailer seam exists; nothing writes or reads a work-item trailer                                                     |
| Recap and changelog | `.agents/skills/work-recap/SKILL.md`, `.agents/skills/changelog/SKILL.md`; VISION §8.8; `catchUp.recap` (`plugins/catch-up/src/contracts.ts`) is per thread                                                                                                                                                                                                      | Model-written from `jj log`, landing verdicts, plans and the tracker; evidence kept privately                            | Not deterministic: which goal a commit served is guessed from its message                                                |
| Markdown plans      | `plans/*.md`, `plans/work/*.md`, `VISION.md` (status glyphs), decision rows                                                                                                                                                                                                                                                                                      | Hand-written; roadmap table in `plans/work/README.md`; no machine-readable ids                                           | Already the owner's "plan files", but nothing parses them                                                                |
| Spaces              | `plugins/spaces` (VISION §5.24)                                                                                                                                                                                                                                                                                                                                  | Markdown pages edited live by people and agents                                                                          | Pages, not work; not a backend for this                                                                                  |

DSH and dshfiles: `@dshfiles/agent-plan` (the todo card, ported), `@dshfiles/goal-tool` and `goal-stall-guard`
(ported as `goals`), `@dshfiles/backlog` plus `backlog-jira`, `backlog-notion`, `backlog-gitea` (providers; notrecode has
GitHub and Linear). None of them link a landed revision to an item or compute a recap from links.

## 2. References (replicate-best)

| Product                | Layers                                                                                         | Link to code                                                  | What to take                                                                                                     | Skip                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Linear                 | Initiative (sub-initiatives, many parents) → Project → Milestone → Issue → Sub-issue           | PR/branch names carry the issue id; magic words close         | The layer names and rollups: a parent's progress counts its projects ([initiatives][li], [sub-initiatives][lsi]) | Cloud-only store; auto-close as proof             |
| GitHub                 | Projects, milestones, issues, sub-issues; task lists (tasklist blocks retired 2025-04-30)      | `Fixes #123` closes on merge                                  | Sub-issues and `n/m` progress next to a parent ([quickstart][gh], [retirement][ghr])                             | Labels as hierarchy; issue numbers as the only id |
| Jira                   | Initiative → Epic → Story → Sub-task; JQL saved filters                                        | Smart commits (`PROJ-12 #done`)                               | A saved query as a first-class object (what a standing objective is) _(recall)_                                  | The workflow engine                               |
| Shape Up / Basecamp    | Cycle → Pitch (bet) → Scopes → To-dos; hill charts                                             | none                                                          | Scopes inside a pitch are the plan's sections; a phase is a cycle's bet ([how it works][su])                     | Hill position as manual state                     |
| Taskwarrior            | Dot-path projects (`Home.Garden.Prune`), `depends:` by uuid                                    | none                                                          | Stable uuid per task, offline, plain text ([ArchWiki][tw])                                                       | Dot paths as identity                             |
| Obsidian Tasks         | Tasks are checklist lines in any note; `🆔 abcdef`, `⛔ abcdef` dependencies                   | none                                                          | An id written on the checklist line itself, editable on a phone ([dependencies][ot], [format][otf])              | Emoji fields                                      |
| Backlog.md             | One markdown file per task, YAML front matter (`id: task-42`, `dependencies`), made for agents | none                                                          | Repo-local markdown as the source of truth with front-matter ids ([repo][bmd], [format][bmda])                   | One file per task (we want one per plan)          |
| Gerrit                 | —                                                                                              | `Change-Id:` trailer keeps identity across amends             | A trailer as the durable link _(recall)_                                                                         | Change-Id alone: a squash keeps one               |
| Changesets / towncrier | —                                                                                              | One fragment file per user-facing change, assembled by a tool | The changelog line set is decided by data next to the work, never by commit prose _(recall)_                     | One file per change                               |

[li]: https://linear.app/docs/initiatives
[lsi]: https://linear.app/docs/sub-initiatives
[gh]: https://docs.github.com/en/issues/tracking-your-work-with-issues/configuring-issues/quickstart
[ghr]: https://blog.github.com/changelog/2025-02-18-github-issues-projects-february-18th-update/
[su]: https://shapeup.cc/pages/how-it-works
[tw]: https://wiki.archlinux.org/title/Taskwarrior
[ot]: https://publish.obsidian.md/tasks/Getting+Started/Task+Dependencies
[otf]: https://publish.obsidian.md/tasks/Reference/Task+Formats/Tasks+Emoji+Format
[bmd]: https://github.com/MrLesk/Backlog.md
[bmda]: https://yigitkonur.com/atlas/spec-driven-development/frameworks/backlog-md

## 3. Council

Seats run through the official CLIs from a folder outside the repository (ask-rephrased round 1 neutral, never our
version): GPT 6.2 Sol (`codex exec -s read-only`), Claude Opus 5.5 (`claude -p`), DeepSeek V4.1 Flash on OpenCode Go
(`opencode run --standalone`, the Mathias account key in the environment, never printed).

| Seat           | Round 1 (neutral) | Round 2 (our default) | Round 3 (folded) |
| -------------- | ----------------- | --------------------- | ---------------- |
| Claude Opus    | no score          | 7/10                  | 8.5/10           |
| GPT Sol        | no score          | 7/10                  | 8.5/10           |
| DeepSeek Flash | no score          | 7.5/10                | 8.5/10           |

Where they agreed in round 1, unprompted: Initiative → Phase → Plan → Item (Opus "Step", Flash "Item", Sol
"Checklist items"); a standing objective is not a layer but a predicate attachable at any level; a `Work-Item:`-style
trailer per landed revision with ids written on the checklist line; the changelog line set chosen by data, the prose
written after; unattributed revisions listed, never guessed. Each also brought one idea: Opus, checkboxes as a cache
of the landing ledger; Flash, recap as a set difference between two tagged snapshots; Sol, reverts linked to what they
undo so fully undone work leaves the changelog.

Round 2's shared findings, all folded into the plan: parallel ticks in one file conflict (ticks become a projection,
the trailer is the evidence); multi-parent double counts (one owning parent, cross-links); short ids collide (8
characters, uniqueness checked at landing, ids introduced by the revision's own diff accepted); resolving only at `to`
loses deleted items (resolve at both tips, a `removed` state); no tie-break between trailer and receipt (trailer wins);
one owning backend per node; pinned inputs and byte-identical output; per-item reverts; landed ≠ closed.

The answers, verbatim, are in §4.

## 4. Answers, verbatim

### Round 1: the neutral description

Prompt: `r1-hierarchy.txt`, quoted below.

> Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words.
>
> A developer runs many AI coding agents in parallel. Each agent works in its own conversation in an isolated copy of the repository; its finished changes land on the main line as version-control revisions (rebased and sometimes squashed on the way). Work is tracked in scattered places today: each agent's scratch checklist inside its conversation, a board of work items, standing objectives that keep an agent working until a condition holds, and design documents in the repository. A weekly "what landed" recap or a user-facing changelog means reading commit messages and guessing what each belongs to.
>
> Need: a hierarchy of work from coarse to fine, every layer holding many items, not one: a top grouping (like a queue or an initiative), phases or stages, plans, and checklist items as the deepest layer (an item can be done inside one agent conversation). Standing objectives ("keep going until X holds") also exist; where do they fit? Each layer may be stored in zero, one or several backends: plain markdown files in the repository (the owner's preference: one file per plan with its checklist, one file per phase listing its plans), GitHub issues, or a local database. People and agents both edit them; it must work offline, on phone and desktop. The recap and changelog must be deterministic: computed from links between landed revisions and checklist items, never guessed by a model.
>
> Questions:
>
> 1. Which 2-4 products model this best, and why?
> 2. What to copy and skip from each, including good names for the layers.
> 3. How to link a landed change to a checklist item so the link survives rebase and squash (commit trailers, ids written in the checklist line, change ids, something else)?
> 4. How to compute the recap and changelog from those links, step by step.
> 5. One idea we would not think of.

#### Claude Opus 5.5

```text
OUGABOUGA

**SHOWCASE**

**1. Products**
1. **Linear**: Initiative → Project → Milestone → Issue → sub-issue, each layer holding many items. PRs link to issues by id. Cleanest model of the layers.
2. **Beads (`bd`)**: an issue database for agents that lives in the repo (JSONL in git plus a local SQLite cache). Short hash ids, dependency edges, "ready work" queries, works offline.
3. **Changesets**: each change carries a small intent file, and a deterministic tool builds the changelog from those files. It never reads commit prose.
4. **Gerrit**: a `Change-Id:` trailer lets a change keep its identity across rebases.

**2. Copy / skip**
1. Linear. Copy the layers, many-to-many project links and the `TEAM-123` id style. Skip the cloud-only store and its auto-close magic.
2. Beads. Copy repo-local text as the source of truth, the SQLite index and hash ids that never collide across parallel agents. Skip JSONL as the format people edit; you edit markdown.
3. Changesets. Copy the user-facing text written next to the work. Skip one file per change.
4. Layer names: **Initiative → Phase → Plan → Step**.
5. A standing objective is not a layer. It is an **Objective**: a predicate plus a check command, attachable to any layer. It stays open until its check passes on main.

**3. Link that survives rebase and squash**
1. Each checklist line carries an id: `- [ ] Retry on 429 {#s-k7f2}`.
2. Each commit carries a trailer: `Step: s-k7f2`. Rebase keeps the message. Squash merges messages, so the trailers add up.
3. Do not rely on jj change ids alone. A squash keeps only the destination's id.
4. Backstop: the land step appends `commit → steps` to `ledger.jsonl` on main. It is written after the rewrite, so it is never rewritten.

**4. Recap and changelog**
1. Choose the range: from the last tag or date on main to now.
2. Read the trailers in that range, plus the ledger.
3. Index all markdown files: id → Step → Plan → Phase → Initiative.
4. Join commits to steps. A `Revert` trailer cancels its target.
5. Group by Initiative, then Phase, then Plan.
6. Recap: count steps done, plans finished and objectives now passing.
7. Changelog: use only steps flagged `user:`, with the text from their checklist line.
8. Commits with no link go under "Unattributed", listed and never guessed.

**5. Unexpected idea**
Never tick checkboxes by hand. A checkbox is a cache of the ledger: the land step ticks it. The GitHub issue and database views are projections keyed by the same id. Drift becomes impossible, and a CI check can refuse a landing with no `Step:` trailer.

**FEEDBACK NEEDED**
1. Should a squash that combines several steps list each step on its own in the changelog, or merge them into one line?
```

#### GPT 6.2 Sol

```text
OUGABOUGA

## SHOWCASE

1. **Products**

   | Product | Copy | Skip |
   | --- | --- | --- |
   | Linear | Initiative rollups and project milestones | A ticket for every checkbox |
   | GitHub Issues | Sub-issues and PR links | Auto-close as completion evidence |
   | Obsidian | Offline Markdown on phone and desktop | File paths as identity |
   | Changesets | Reviewed, versioned release-note fragments | Package version bumps |

2. **Hierarchy.** Initiatives → Phases → Plans → Checklist items. Each parent can have many children. Attach multiple standing objectives at any level, each with a stop condition and evidence that it passed. Agent conversations are attempts. Retries keep the same item ID.

3. **Storage.** Give every node a UUID. Keep one Markdown file per phase listing plan IDs, and one per plan with `<!-- item:<uuid> -->` beside each checkbox. Any level can be derived from references or stored in any combination of Markdown, GitHub Issues and SQLite. Phone and desktop edit local replicas offline. Sync by ID against the last shared version and surface conflicting edits.

4. **Landing.** Write one `Work-Item: <uuid>` trailer per linked item on each landed revision. Preserve trailers through rebase. Before squashing, collect and deduplicate them, then write the union into the squash commit. Validate IDs at landing. Squash can discard `jj` change IDs.

5. **Reports**

   1. Pin the two main tips for the week or the two release tags, plus an immutable snapshot of the item metadata. Read trailers from revisions newly reachable at the end.
   2. Resolve item IDs against the snapshot and flag missing records. Group the weekly recap by initiative, phase and plan. List each item once with every linked revision. Sort by ID and SHA.
   3. For the changelog, emit each approved public note once per note ID. Sort by category and note ID. Use the recorded text verbatim.

6. **One extra idea.** Give reverts explicit links to the landings they undo. The recap shows both events. The changelog omits work fully undone within the same release window.
```

#### DeepSeek V4.1 Flash (OpenCode Go)

```text
OUGABOUGA

**SHOWCASE**

1. **Products:** Linear (Initiative→Project→Milestone→Issue→Sub-issue), GitHub Issues+Projects (sub-issues, stable `#123`), Jira (Epic→Story→Subtask, JQL), Gerrit (Change-Id trailer) + towncrier/Changesets (per-change fragment files).
2. **Copy / skip:**
   - Linear: copy the 5-deep hierarchy and milestone naming; skip estimates, priority, cloud-only sync, cycle ceremony.
   - GitHub: copy sub-issues and cross-refs; skip labels-as-hierarchy, issue-number-as-ID lock-in.
   - Jira: copy *saved query as first-class object* — that is what a standing objective is; skip the workflow engine.
   - towncrier: copy "one file per change, assembled deterministically"; skip release-version coupling.
   - **Names:** Initiative, Objective, Phase, Plan, Item. Objective is not a container: it is a saved predicate over Phases/Plans plus a stop condition, attachable at any depth.
3. **Link = file in the tree, not a message.** Each Item owns `work/items/<ID>.md` and optionally `changelog.d/<ID>.md`. Landing is proven by that path existing in the landed tree; IDs are opaque (`ABC-12`), never hashes. Add trailer `Work-Item: ABC-12` as a human hint only. Rebase/squash rewrite hashes and messages but cannot delete a tracked file, so the link survives both. Gerrit Change-Id survives amend but not squash — do not rely on it alone.
4. **Recap:** (a) pick watermark = last tagged landing; (b) list revisions since; (c) read item IDs from fragments present in landed tree, trailers as secondary; (d) resolve ID→Plan→Phase→Initiative in the work store; (e) order by hierarchy position, then ID; (f) emit internal recap (all) and changelog (only items marked user-facing); (g) hard-fail on unresolvable IDs; (h) write new watermark.
5. **Idea:** tag `work@YYYY-WW` snapshots of the work tree. Recap becomes a set-difference of item states between two tags — replayable, rewrite-proof, regenerable for any past week, and impossible to fake by force-push.
```

### Round 2: our default

Prompt: `r2-hierarchy.txt`, quoted below.

> Answer from knowledge only; do not run commands or edit files. Answer in at most 300 words.
>
> Round 2 of a design council. Round 1 asked how to model a hierarchy of work for many parallel AI coding agents (coarse layers down to checklist items, stored in markdown files / GitHub issues / a local database, with a deterministic recap and changelog computed from links between landed revisions and checklist items). Here is the proposed design. Critique it.
>
> 1. Layers: Initiative > Phase > Plan > Item (one checklist line). An agent's in-conversation scratch list stays separate and may reference items. Many children per parent; a child may be listed by more than one parent.
> 2. Standing objectives are not a layer. An agent goal (loop until a condition holds) names the work node it serves; any node may carry "done when" conditions (a check command, a judge, a person's approval, an event) reusing an existing step-condition schema; the recap reports them met or unmet.
> 3. Storage: one index fed by backends, each contributing nodes with stable ids. Markdown (default): one file per plan with its checklist, one per phase listing plan ids, one per initiative; front matter has id, kind, parents; each checklist line ends with an id like ` ^k7f2` (Obsidian block-id syntax), short random, added by a formatter when missing. Local database: the existing work board (it already has parent/children and GitHub/Linear sync), which is also how GitHub issues come in. A node in several backends is linked by id; conflicts are shown, never auto-merged.
> 4. Link: each landed revision carries one `Work-Item: <id>` trailer per item (beside an existing thread-link trailer); squash unions trailers; the lander dedupes and refuses unknown ids. The agent ticks [x] in the same revision that does the work. The landing queue also records revision -> items in its own store as a backstop.
> 5. Recap = an operation recap {from, to}: revisions newly reachable on main between two tips; trailers plus backstop; ids resolved against the tree at `to`; grouped initiative/phase/plan; checkbox states diffed between the two tips; revert trailers cancel; output: done items with revisions, partial (trailer, unticked), ticked without evidence, unattributed revisions. Changelog = the same data filtered to items marked user-facing (tag or plan front matter `audience: user`); a writer turns lines into prose, but the set of lines is deterministic.
> 6. UI: a Work panel with an outline tree and n/m progress per node, item rows with linked threads and revisions, a Recap view with a window picker, the thread header showing its item, phone drill-down. Every action is an operation on CLI, MCP, web and agent tools.
> 7. First slice: markdown parser (ids, kinds, parents, checkbox state), trailer parser and a pure recap join, with failing-first tests on fixtures; no UI.
>
> Questions: 1. What would you change, ranked? 2. Anything from your round-1 knowledge you would insist on? 3. Score /10 as is.

#### Claude Opus 5.5

```text
OUGABOUGA. Design good bones. Some cracks.

**SHOWCASE**

**A. Changes, ranked**
1. ⚠ **Many agents ticking `[x]` in one plan file will conflict.** Git and jj three-way merges conflict when edits touch adjacent lines, so parallel ticks in one checklist pile up in the landing queue. Fix: the lander ticks the box after landing, from the trailer. Or treat ticks as derived state, and let a person's `[x]` count only as a claim the recap checks.
2. ⚠ **Multi-parent breaks n/m and recap grouping.** An item listed under two plans gets counted twice, and the recap must pick a group for it. Require one `parent` that owns the item; other plans can only link to it. The lander rejects cycles.
3. ⚠ **4-character random ids will collide.** Two branches can each run the formatter and give the same id to different lines, or two ids to one line. Use about 8 characters and have the lander check ids are unique across the repo. The agent must also get its item's id before it starts work, so its trailer can name it.
4. ⚠ **Resolving ids only at `to` loses deleted items.** An item removed or moved inside the window drops out of the recap. Resolve against both tips and report "removed" as its own state.
5. ⚠ **Trailers vs backstop has no tie-break.** State which wins when they disagree, and dedupe by change id, because a rebase or cherry-pick copies the trailers.
6. ⚠ **No owner per node across backends.** "Show conflicts" without an owner means nobody resolves them. Each node needs one backend that owns it; the others mirror it.
7. ⚠ **`audience: user` inheritance is unspecified.** Define how it flows down (plan → item, item can override) and how it behaves for an item with several parents.

**B. Round-1 points I'd insist on**
1. Every recap output is "done" or "not done", plus evidence. Never a percentage made up from ticks alone.
2. The same tips plus the same tree always give byte-identical output: sort by id, then revision order. Add a golden-fixture test for this.
3. An item's id survives edits to its text, rewording included.
4. Each goal's "done when" result is recorded with the revision it was checked at, so the recap can show it went stale.

**C. Score**
1. **7/10.** The layering, trailers, pure join and first slice are right. Ticks fighting each other and multi-parent counting are what keep it from 9.

**FEEDBACK NEEDED**
1. Should ticks be derived from trailers (my pick), or written by agents and checked?
2. Is the single-owner-parent rule acceptable, or must multi-parent count fully under each parent?
```

#### GPT 6.2 Sol

```text
OUGABOUGA

**SHOWCASE**

1. ⚠ **Pin all recap inputs.** The same Git tips can yield different results after an issue edit. Pin board metadata, audience tags, condition outcomes, and landing receipts to immutable versions. Keep tombstones for deleted items and define precedence when a receipt disagrees with a trailer.
2. ⚠ **Give completion its own operation.** Record landed work immediately. Allow a later approval or event to close the item. Store each condition result against the condition version and the work it evaluated. Make close and reopen safe to retry and reject stale updates from parallel agents.
3. ⚠ **Give reverts explicit scope.** Record the target revision and affected items. Reverting one contribution can leave another intact. Use evidence from before `from` to compute net changelog impact, handle reverts of reverts, and require `from` to be an ancestor of `to`.
4. ⚠ **Assign ownership.** Give each node one parent for progress totals and changelog placement. Keep other placements as cross-links. Pick one writable backend per node. Preserve IDs on moves, mint them on copies, and validate uniqueness across the index.

**Round 1 insistence.** Keep scratch lists and standing goals distinct from durable work. Preserve many-to-many revision attribution and compute changelog membership before generating prose. Make the first slice prove that a board edit leaves a pinned recap reproducible and that a partial revert of pre-window work preserves surviving contributions.

**7/10 as is.** The Markdown-first slice is well scoped. Replay, completion, and revert rules can still change which items users see as shipped.
```

#### DeepSeek V4.1 Flash (OpenCode Go)

````text
OUGABOUGA

**SHOWCASE**
1. ⚠ Ranked #1 — id lifecycle is the real hole. Lander refuses unknown ids, yet the agent adds item + trailer in the same revision. Allow ids introduced by that revision's own delta.
```diff
- refuse unknown ids
+ refuse ids absent from `to` and from the revision's own delta
```
2. ⚠ Ranked #2 — multiple parents means DAG, not tree. "Outline tree" and n/m progress double-count and can cycle. Enforce acyclic, count unique descendants, show DAG.
3. ⚠ Ranked #3 — short random ids: collisions and churn. Formatter inserting ids rewrites lines → markdown merge conflicts. Use 8-char ULID-ish, collision check, assign on first write, never reassign.
4. ⚠ Ranked #4 — resolving against `to` drops items deleted between tips. Diff by id identity, not path, or moves look like delete+add. Resolve against both tips plus backstop.
5. ⚠ Ranked #5 — revert trailers cancel whole revisions; no partial item revert. Invert from checkbox diff, allow per-item revert trailer.
6. ⚠ Ranked #6 — no single-writer authority per plan. Markdown and DB both editable → conflicts shown forever. One authoritative backend per node.
7. ✓ First slice right. Add fixtures: id created same revision, moved item, partial revert, item deleted at `to`.
8. Round-1 insist: trailer = evidence, checkbox = claim, never conflate. Recap pure over two snapshots + log. Ids immutable. No links inferred from prose.
9. Score: **7.5/10**. Bones are right; id and DAG semantics bite in month one.

**FEEDBACK NEEDED**
1. Nothing blocking — all good.
````

### Round 3: folded design

Prompt: `r3-hierarchy.txt`, quoted below.

> Answer from knowledge only; do not run commands or edit files. Answer in at most 150 words.
>
> Round 3 of a design council on a work hierarchy (Initiative > Phase > Plan > Item) with a deterministic recap computed from landed revisions. The round-2 design was scored 7-7.5/10. These changes were folded in:
>
> 1. Trailer = evidence, checkbox = claim. Agents do not tick boxes in their revision; after a landing batch the lander may write the ticks as one projection revision (opt-in per project). The recap never treats a tick as proof; a tick with no landed trailer is reported "claimed without evidence".
> 2. Each node has one owning parent (counts and changelog placement); other placements are cross-links; cycles are refused.
> 3. Ids: 8 characters base32, assigned on first write, immutable through rewording and moves; the lander accepts ids introduced by the revision's own diff and refuses ids unknown at both tips or duplicated across the index.
> 4. Ids resolve against both tips; item states: landed, partial, claimed-without-evidence, removed, plus unattributed revisions.
> 5. Precedence: the trailer wins; the landing queue's receipt only fills a missing link; links dedupe by (change id, item id).
> 6. One owning backend per node; other backends mirror it read-only.
> 7. `audience` is inherited plan > item, an item can override.
> 8. Output is byte-identical for the same inputs (sorted by hierarchy, id, revision order), proven by a golden fixture test. Markdown nodes are read at the two tip commits; database or GitHub nodes are snapshotted into a stored recap receipt.
> 9. Reverts: a revert names the reverted revision; its links cancel per item; a partial revert names the items it cancels; applied in order, so a revert of a revert restores.
> 10. "Landed" and "closed" are separate: optional done-when conditions close an item, and each condition result is stored with the revision it was checked at.
>     First slice tests: id created in the same revision, moved item, partial revert, item deleted at `to`, golden output.
>
> Questions: remaining blocking issues only, then a score /10.

#### Claude Opus 5.5

```text
OUGABOUGA. Design mostly solid. Four blocking holes remain.

**SHOWCASE**

1. ⚠ **No baseline for the first recap.** Database and GitHub nodes at `from` need an earlier stored recap receipt, and the first run has none. Fix: define the empty baseline as the `from` state, or require a snapshot when a project is created.
2. ⚠ **Reverts that reach outside the range.** A revert inside `from..to` can name a revision that landed before `from`. Its links must cancel against state that is not in the range. Fix: fold all link history up to `from`, or store the item state in the receipt.
3. ⚠ **The tick revision pollutes the recap.** The lander's tick-writing revision is itself a landed revision. Without a marker trailer it shows up as an unattributed revision. Fix: give it a `projection` trailer and leave it out of the recap.
4. ⚠ **Moves across tips have no placement rule.** When an item's owning parent differs between `from` and `to`, the design does not say which one places it in the changelog. Fix: the parent at `to` wins, and the old placement shows as "moved from".

Score: 8.5/10. Holes 1 and 2 block the golden test. Add a test for each.
```

#### GPT 6.2 Sol

```text
OUGABOUGA

**SHOWCASE**

1. ⚠ A revert can target evidence from before `from`. Seed replay with prior links and their revert history. Define what happens when two active reverts cancel the same link and only one is undone.
2. ⚠ An item created and deleted within one batch exists at neither tip. Preserve its identity and owning parent at landing, and reserve deleted IDs so evidence can’t attach to a later item.
3. ⚠ Define what evidence qualifies an item as `partial` or `landed`, and whether a revert or edited done-when condition invalidates an earlier passing check.

**8.5/10**
```

#### DeepSeek V4.1 Flash (OpenCode Go)

```text
OUGABOUGA

Blocking:
1. Projection revision contaminates recap: tick revision lands inside range, becomes unattributed revision, enters changelog and golden fixture. Exclude lander projections from recap input, or ticks never land.
2. "Partial" undefined. No rule states what makes an item partial. Blocking.
3. "Refuse ids unknown at both tips" kills an item created and deleted in one batch — yet "item deleted at to" is a first-slice test. Need explicit resolution order.
4. Revert of a move: partial revert names items, cancels links, says nothing about owning-parent placement. Parent restoration after revert unspecified and untested.
5. Snapshot freshness: receipt must be the recap input, never re-read live, else byte-identical claim fails across time.
6. Cross-link audience: inherit from owning parent only, or ambiguous.
7. Ticks excluded from proof: fine.

Score: 8.5/10.
```
