# Workstream: several backends at once (Markdown and Linear), and when a changelog line is decided (2026-12-07)

Owner, 2026-12-07: "could we have several at once, e.g. .md AND Linear, so agents and colleagues both see progress?",
and: when are changelog lines decided (`workstream.changelog` folds landed `Work-Done` trailers filtered to audience
`user`), and is that as good as the `changelog` skill? Asked as a neutral need (`ask-rephrased`), then a two-round
council through the official CLIs, read-only, answers verbatim below: Claude Opus 5.5 (Claude A account), GPT 6.2 Sol
(Codex), DeepSeek 4.1 Flash (OpenCode Go). Decision rows: [plans/work/work-hierarchy.md](../plans/work/work-hierarchy.md) §2.

## What exists (main 74756e87)

1. `plugins/workstream` reads work files (front matter `work`, `id`, `workstream`, `phases`, `audience`; checklist lines
   with `^id` and `#user` / `#internal`) and landed trailers (`Work-Item`, `Work-Done`, `Work-Revert`). Off by default.
2. **When a changelog line is decided today**: twice, and both must hold. At plan time the item (or its file or
   workstream) is tagged `audience: user` / `#user` (default `internal`, `src/recap.ts` `audienceOf`). At landing a
   revision carries `Work-Done: <id>`. `workstream.changelog` then keeps the items `done` in the window whose audience
   is `user` (`src/recap.ts` `changelog`); the text is the checklist line, and the skill is expected to turn it into prose.

## Side by side on today's landed range

Window: `0dc8b92da66e` (last revision of 2026-12-06) to `74756e87dbee` (main@origin, 10:4x), 214 landed revisions,
run on a scratch home (`notre plugins enable workstream`, then `notre workstream changelog|recap --from … --to … --json`).

|                                  | `workstream.changelog`                                                                                                                                                                                                                                                     | `changelog` skill (the agent, reading the 214 subjects by area)           |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Lines                            | **0** (`"lines": []`)                                                                                                                                                                                                                                                      | **29** lines in 7 areas, plus 4 technical notes (below)                   |
| Why                              | `workstream.recap` reports 74 changed items, all `claimed` + `internal` (ticked boxes in the December 7 worklist, since deleted, with no trailer), and **214 unattributed revisions**: no revision today carries a `Work-Done` trailer, and only 2 work files tag an audience | needs no trailer; reads first lines, groups, rewrites in the user's words |
| Deterministic, same answer twice | yes                                                                                                                                                                                                                                                                        | no                                                                        |
| Catches a change nobody planned  | no                                                                                                                                                                                                                                                                         | yes                                                                       |
| Wording for a user               | the checklist line as written                                                                                                                                                                                                                                              | rewritten                                                                 |

Verdict: today the computed changelog is not as good as the skill: it is empty because nothing feeds it. Its strengths
(deterministic, reverts cancel lines, attributable to items) only count once landings carry the decision.

The round-2 prompt below says "~45 lines": an estimate sent before the skill's version was written; the written version has 29.

The skill's version (agent-written 2026-12-07 from the 214 first lines, not reviewed by the owner):

###### What changed

Today mostly made long-running work safer to keep going — a server restart, a rate limit or a killed server no longer
costs a turn — and gave the web app a round of everyday comforts: images you can zoom, older messages that load as you
scroll, a file jump from anywhere, and a Files viewer that reads like a document.

####### Agents and runs

1. A rate limit now waits with a visible countdown and resumes the turn instead of failing it.
2. Pictures you paste reach Claude Code, Codex and OpenCode turns.
3. A setting decides whether an external CLI loads your global instructions.
4. Agent profiles name their harness, and the composer picks an agent profile; every agent shows the model it runs on.
5. The fallback menu lists every model of every enabled account, grouped by account.
6. Delegation and workflow limits are settings (16 tasks per call, 4 steps at a time by default), with a coordinator preset.
7. Models that cannot read images can ask one that can.
8. An agent turn has no step cap unless you configure one.
9. An external CLI's answer streams live and its turn finishes when the CLI does; a killed server's leftover CLI turns are stopped on the next start.

####### Server and sharing

1. `notre serve restart` swaps to a new build without interrupting running turns.
2. Share opens as a popover (a bottom sheet on a phone), lists its links after a reload, and Reset link ends the old one.
3. Share can make the server reachable from the internet through a tunnel you choose; status says why each tunnel can or cannot start, and every copied link uses the public address.
4. After an update, the Update panel offers Restart server, and the rail's Update item counts new revisions.

####### Web

1. Zoom and pan any image in a thread; images dropped in arrive with a thumbnail.
2. Older messages load as you scroll, with no button and no jump; an expanded turn folds back in one click.
3. Cmd+P goes to a file from anywhere; a history list sits beside back and forward.
4. Settings opens in a tab, its section list resizes, and "You" and "Profiles" are found by their words.
5. Change theme from the palette with a live preview; the theme picker is quieter.
6. Comment on file lines in Files and send the comments as one message; comment cards are compact.
7. Files shows Markdown and package.json as documents, icons and status colours by file type, the changed files as a list or a folder tree, and a peek at a change from its gutter mark.
8. Every view has its own icon; the Open control is one split button; the header diff size reads in diff colours.
9. Approval cards say whose turn wants what, in plain words; projects with the same name show the folder that tells them apart.
10. On a phone, thread replay works like a video player with a settings sheet.

####### Accounts and usage

1. Adopting a CLI login turns its runtime on in the same step.
2. Account cards and Usage read like quota cards; usage tables sort; two Usage panels keep their own controls; a status chip with no known quota draws no empty bar.

####### Presence

1. An agent says which machine and whose installation it runs on; the following tag can be dragged or tucked away; the avatar stack opens the people list.

####### CLI and TUI

1. `notre chat --permission-mode`; completions never boot the app; `notre -p` waits for the subagents its turn started.
2. The TUI and `notre threads show` show the first answer's receipt.

####### Plans and work

1. Work files get a recap, a changelog and a check on every channel (`workstream`, off by default).

###### Technical notes

1. Unit tests are sharded across the fleet hosts by free capacity, and every landing selection runs the tree guards.
2. A core-only build boots with every other plugin missing; a profile names each plugin's source and version range.
3. One typecheck runs per machine at a time.
4. Research notes are indexed by a generated README.

## References (`replicate-best`; sources recalled, not re-fetched today)

| Element                                                  | Best at it                                     | What we do                                  | Verdict                                                                          |
| -------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| One linked pair per issue, a bot comment with the link   | Linear ↔ GitHub Issues sync                    | —                                           | adopt for one tracker                                                            |
| Per-field direction (one-way, two-way, none)             | Unito                                          | —                                           | adopt: repo owns structure and status, tracker owns assignee, priority, comments |
| Remote ids stored on the local entity, idempotent import | git-bug bridges                                | ids are 8-char Crockford base32 in the file | adopt: `links: { linear: … }` in front matter                                    |
| Close on merge to the default branch                     | GitHub closing keywords                        | `Work-Done` trailer                         | keep; project the trailer to the tracker                                         |
| Human-editable inline ids                                | Obsidian Tasks (block ids `^id`)               | same                                        | keep                                                                             |
| A fragment per change, edited before release             | Changesets, towncrier                          | —                                           | adapt as a `Changelog:` trailer (Opus, Sol dropped fragment files in round 2)    |
| Draft notes from commit types                            | release-please, GitHub generated release notes | —                                           | fallback only: the skill reads subjects when trailers are missing                |

## Council

Rounds: 2

| Seat               | Round 1  | Round 2 (our default) |
| ------------------ | -------- | --------------------- |
| Claude Opus 5.5    | no score | 7/10                  |
| GPT 6.2 Sol        | no score | 8/10                  |
| DeepSeek 4.1 Flash | no score | 8/10                  |

Agreed (all three, both rounds): Markdown stays the source of truth for structure; a tracker is a projection with
per-field ownership; a tracker edit to a repo-owned field becomes a proposed change to the work file, never an
overwrite; tombstones, never hard deletes; the sync runs from main, so offline agents never talk to the tracker; the
changelog decision moves to **landing**, wording is polished at release.

Changes to our default the seats asked for, ranked:

1. **The landing must carry the decision, enforced**: the queue refuses a landing with no `Changelog:` line
   (`Changelog: none` allowed), and refuses a `Work-Done` naming an unknown id. The same gap empties the tracker's
   status: 0 finishes in 214 revisions (Opus, Sol).
2. Several `Changelog:` lines per revision, each tied to an item when one exists (Opus); `Changelog: user|internal|none`
   plus a sentence (Flash).
3. An override file keyed by revision for the release editor, since a landed trailer cannot be edited (Opus).
4. Tracker → repo intake is batched (one PR per debounce window) and idempotent (same intake PR on retry) (Opus, Sol, Flash).
5. Sync hashes stay out of main (a state branch or a hidden tracker field), and the bot skips its own commits (Opus).
6. Store the tracker instance and immutable issue id, not only `ENG-123` (Sol); base-hash three-way compare instead of a
   last-synced hash alone (Flash).
7. Release polishing only rephrases and groups, never adds a claim; fallback lines from subjects are marked generated (Opus).

Disagreement kept: Flash keeps tracker comments in the tracker only (dropped its own mirroring), Opus and Sol agree.
Agents will overuse `Changelog: none` (Opus): a sampled audit at each release.

## Decision

1. Answer to the owner: yes, several backends at once, as **one source of truth (the Markdown files) and projections
   with per-field ownership**, not a two-way mirror. Colleagues edit assignee, priority and comments in the tracker; an
   edit there to a title, checklist or status becomes a proposed change to the work file.
2. Changelog: decide at landing with a `Changelog:` trailer the landing agent writes; the plan-time `#user` tag becomes
   a hint; release-time wording stays the `changelog` skill's job, reading the trailers first and subjects only for
   revisions without one.
3. Not built today: the trailer needs the landing queue's rule and the owner's yes (it adds a line to every landing).
   Slices:
   1. W1: `trailers.ts` reads `Changelog: <sentence>` / `Changelog: none` (several per revision);
      `workstream.changelog` returns those lines, grouped by item, else by the revision's scope. A failing-first test
      with three revisions (sentence, none, missing).
   2. W2: `WorkstreamCheck` reports a landed revision with no `Changelog:` line as `missing` (warn first, refuse after
      a week of data).
   3. W3: the `changelog` skill reads `workstream.changelog` first and falls back to subjects for `missing`.
   4. W4: a `WorkBackend` seam (read items, apply a projection, intake). A Linear adapter projects title, checklist and
      status, and reads assignee and comments back. It runs from main after landing. `links:` go in front matter.
   5. W5: GitHub Issues adapter on the same seam.

## Round 1 prompt (neutral, no word of our design)

```text
Answer from knowledge only; do not run commands or edit files. Keep the answer under 450 words, numbered. Mark anything you are unsure of as (unsure).

Product need. A small team plus many AI agents work in one repository. Work is tracked as Markdown files in the repo: workstreams, phases, plans, and checklist items, each with a stable short id; a landed commit names items in trailers (advances / finishes / reverts an item), and a recap and changelog are computed from what landed. Agents love this (it is in git, reviewable, offline). Human colleagues want to see and edit progress in a tracker such as Linear or GitHub Issues. The owner asks: "could we have several backends at once, e.g. the Markdown files AND Linear, so agents and colleagues both see progress?"

Questions:
1. Which 3-5 tools solved two-way or one-way sync of work items best (Linear's GitHub Issues sync, Jira<->GitHub, Unito, Height, git-bug bridges, Obsidian Tasks, others)? What to copy, what to skip.
2. One source of truth vs mirrored vs per-field ownership: which, and why, for this team. Sync direction per field (title, status, checklist, assignee, comments, links to commits).
3. Ids: how to map repo ids to tracker ids, where the mapping lives, what happens on create from either side.
4. Conflicts and loops: concurrent edits, echo suppression, offline agents, deletion.
5. A separate question: when should "this is worth a user-facing changelog line" be decided — when the item is planned (a tag on the item), when the commit lands (a trailer), or at release time (a writer or model summarising landed commits by area)? Which tools do each well (Changesets, towncrier, release-please / Conventional Commits, Linear's changelog, others), and which would you pick here?
6. One idea we would not think of.
```

### Round 1 — Claude Opus 5.5 (Claude A account)

OUGABOUGA

**SHOWCASE**

1. **Tools: what to copy, what to skip**
   1. Linear↔GitHub Issues sync: copy its one linked pair per issue, the bot comment holding the link, and that it syncs only some fields (title, description, status, comments). Skip its silent fallback when status maps badly.
   2. Unito: copy the per-field direction rules ("one-way / two-way / none") and the rule-based filter for which items sync. Skip its SaaS-only mapping state.
   3. git-bug bridges: closest match. Copy that the bridge stores remote ids as metadata on each local entity and that the import is idempotent. Skip its custom git object store; plain Markdown is better for you.
   4. Jira↔GitHub (Exalate): copy the scripted transform per side. Skip the heavy config.
   5. Obsidian Tasks: copy the inline id plus emoji/field syntax that a human can still edit. It has no sync (unsure whether plugins added one).
2. **Truth model**: per-field ownership, with the repo as the default owner.
   1. Title, plan body, checklist structure: repo owns them, pushed one-way to the tracker.
   2. Status: derived from commit trailers and pushed. A human can set only `blocked` or `wontdo` in the tracker, which writes back as a repo PR.
   3. Assignee and priority: the tracker owns them; the repo keeps a read-only mirror.
   4. Comments: they stay in the tracker. Never import them as Markdown (noise).
   5. Commit links: one-way repo→tracker, as attachments.
   6. Why per-field: full mirroring needs CRDT-grade merging, and a single source shuts colleagues out.
3. **Ids**
   1. The repo id is canonical. Store `linear: ENG-123` in the item's front matter, so the mapping is versioned and reviewable.
   2. Created in the repo: the sync creates the tracker issue and commits the mapping back.
   3. Created in the tracker: the sync opens a PR that adds a stub item with a new repo id. Nothing exists until that PR merges.
   4. Put the repo id in the tracker title or a custom field too, so either side can rebuild the mapping.
4. **Conflicts and loops**
   1. Per-field ownership removes most conflicts. Where both sides can write, the write is a PR, so git resolves the conflict.
   2. Echo suppression: keep a hash of the last synced value per field. Skip when unchanged. Tag bot writes with an actor id.
   3. Offline agents: they only touch the repo, and the sync runs in CI on main. No agent talks to Linear.
   4. Deletion: never hard-delete. A repo delete archives the tracker issue. A tracker delete opens a PR that marks the item `dropped`.
5. **Changelog decision**
   1. Planned tag: too early, because the scope drifts. Linear's changelog works this way (unsure about its current form).
   2. Trailer at landing: release-please / Conventional Commits. Cheap, but commit authors guess badly.
   3. Changesets / towncrier: a fragment file per change. It is reviewable and editable before release. Best fit.
   4. Pick: a Changesets-style fragment, written by the agent when it emits a `finishes` trailer. A model drafts it, and a human prunes and merges fragments at release.
6. **Idea you would not think of**: make the tracker a view, not a backend. Generate a read-only Linear "project update" or a GitHub Projects board from the recap. Colleagues edit only through one structured form (a GitHub Issue template or Linear comment command such as `/status blocked`), and a bot turns that into a repo PR. One writer path, zero sync state, full audit trail.

**FEEDBACK NEEDED**

1. Which tracker: Linear or GitHub Issues? GitHub's API and Projects fields fit PR-based writeback more cheaply.
2. Must colleagues edit titles and checklists in the tracker, or are status and assignee enough? That decides whether per-field ownership holds.

### Round 1 — GPT 6.2 Sol (Codex)

OUGABOUGA

1. **Copy four patterns.** Linear’s GitHub Issues sync pairs records. Pair actionable items and keep phases in Markdown. Unito makes sync direction explicit per field. Whole-issue mirroring leaves ownership ambiguous. git-bug demonstrates offline work with tracker bridges. Its distributed issue store would duplicate history here. GitHub’s closing keywords tie tracker updates to default-branch merges. Copy that trigger and keep your advance, finish, and revert trailers.

2. **Give each field one owner.** Markdown → tracker for titles and checklists. Landed trailers → tracker for progress and commit links. Primary tracker → Markdown for assignees. Comments live in the tracker, with a thread link in Markdown. Tracker edits to repo-owned fields become pending requests backed by PRs. Colleagues can initiate changes in their tracker, and agents can work offline with merged Git history settling progress.

3. **Version the ID mapping in Git.** Map each short item ID and tracker instance to the provider’s immutable issue ID. Put the repo-qualified item ID on the tracker issue. For repo-first creation, look up that key after merge before creating the issue. For tracker-first creation, reserve one short ID per remote issue and open one intake PR with the binding. Reconcile ambiguous creates before retrying. Link independently created duplicates by hand.

4. **Use the last synced value as the merge base.** Accept disjoint edits and surface conflicting edits to the same field for review. Deduplicate inbound events and record outbound versions to suppress exact echoes. Export only merged repo changes, so offline edits sync after normal branch reconciliation. A tracker deletion records a tombstone and proposes archival in Git. Keep the binding so a delayed event cannot recreate the issue.

5. **Decide changelog inclusion at landing.** A Linear label flags a candidate during planning. A reviewed towncrier-style fragment tied to the item ID records the user-visible change at merge. Changesets suits the same decision when it also drives package bumps. release-please drafts from Conventional Commits, and GitHub’s generated release notes group merged PRs by label. Pick fragments here. At release, group by area, drop changes fully reverted before shipping, and have a writer or model polish the draft for review.

6. **Show “Shipped in” on tracker issues.** Replay item trailers at published release revisions. Support can see which release carried a fix and which later release withdrew it.

### Round 1 — DeepSeek 4.1 Flash (OpenCode Go)

1. Best patterns: **Linear↔GitHub Issues** — copy external-id mapping, linked items, webhook echo suppression; skip “one tracker is sole truth.” **Jira↔GitHub** — copy field-level mapping and transition rules; skip heavyweight workflow config. **Unito** — copy per-field direction and loop guards; skip broad no-code sync. **git-bug** — copy git-native ids/events and offline merge; skip its UI model. **Obsidian Tasks** — copy Markdown checklist parsing; skip global status two-way sync. **Height** (unsure). Pick repo→tracker projection plus tracker→repo PRs for limited fields.

2. Use **per-field ownership**, not whole-item mirroring. Repo canonical for item identity, checklists, commit trailers, recaps, changelog candidates. Tracker canonical for assignee, comments, priority, external links, triage/blocked state. Directions: title repo→tracker (tracker edits become PR suggestions); done/status from `finishes`/`reverts` repo→tracker, while blocked/triage tracker→repo via PR; checklist repo-owned; assignee tracker→repo; comments tracker-owned, mirrored into repo as append-only notes; commit links repo→tracker. This keeps agents offline-safe and humans comfortable.

3. Use the stable repo short id as canonical key, stored in the tracker as an external id/label/description field. Keep an append-only mapping file in repo, e.g. `.work/sync-map.yaml`, plus optional frontmatter `tracker: linear:ABC-123`. Repo-created item: allocate id, create tracker issue, record mapping. Tracker-created item: require repo id; if absent, create an intake stub PR and allocate id. Never match by title alone. (Linear external-id mechanics: unsure.)

4. Use field-level compare-and-swap and source hashes. Webhooks must be idempotent; suppress echoes by event id + field hash. Concurrent edits: repo-owned field wins in repo; tracker-owned field wins in tracker; conflicts become comments/PRs, not overwrites. Offline agents queue intents and reconcile on commit. Deletion: tombstones only; repo deletion closes tracker; tracker close does not delete repo unless explicitly labelled; reverts reopen items.

5. Decide changelog candidacy **when the commit lands**, via trailer (`changelog: user|internal`), but final wording **at release time** by a writer/model summarising landed commits by area. A planned tag is only a hint. Changesets: good for package-versioned plans; towncrier: good change-time fragments; release-please/Conventional Commits: good commit classification but noisy; Linear changelog: good release association. Pick trailer + release-time summarizer, with towncrier-like fragments optional.

6. Make the tracker an **input device, not a live database**: every human edit becomes a bot-authored PR/patch event against the repo’s append-only intent log; agents review/rebase it. Sync becomes git review, not hidden bidirectional state.

## Round 2 prompt (our default; each seat also got its own round-1 answer)

```text
OUR DEFAULT (topic: several work backends; changelog).
1. Markdown stays the source of truth for structure; a tracker backend (Linear, GitHub Issues) is a projection with per-field ownership: repo -> tracker for title, checklist, status (status comes from landed trailers); tracker owns assignee, priority and comments; a tracker edit to a repo-owned field becomes a proposed change (PR) to the work file, never a direct overwrite.
2. The mapping lives in the work file's front matter (links: {linear: ENG-123}); the tracker carries the repo id in a field. A tracker-created issue becomes an intake stub PR with a new repo id.
3. Echo suppression by last-synced hash per field; tombstones, never hard deletes; sync runs on main after landing, so offline agents never talk to the tracker.
4. Changelog. Today a line exists only if the item was tagged user-facing when planned AND a landed commit carries a "finishes item" trailer. On today's 214 landed commits that yields 0 lines (no commit carried the trailer; only 2 work files tag an audience), while a writer reading the 214 commit subjects by area produced ~45 user-facing lines. Proposal: decide at LANDING with a commit trailer "Changelog: <one user-facing sentence>" (or "Changelog: none") written by the landing agent; release time groups and polishes those lines by area; plan-time tags become only a hint; the trailer-less window falls back to the writer reading commit subjects.

Answer: 1. What would you change in our default (ranked)? 2. What in your own round-1 answer do you now drop, and why? 3. Anything in our default that is wrong or risky? 4. Score our default /10.
```

### Round 2 — Claude Opus 5.5 (Claude A account)

OUGABOUGA

**SHOWCASE**

A. **Changes I would make (ranked)**

1. Make CI require the trailer. The 0-line result came from missing enforcement, not from deciding too early. If landing commits are not forced to carry `Changelog:` (or `Changelog: none`), you will get 0 lines again. Also make CI reject a `finishes` trailer that points at an unknown id.
2. Status projection has the same gap. With 0 `finishes` trailers in 214 commits, the tracker would show nothing moving. Fix how agents emit trailers before you push status. Until then, let ticked checklist boxes in the work file count as a status source.
3. Add a changelog override file keyed by commit id. Landed trailers are hard to fix after the merge, and the release editor needs to rewrite lines without touching history.
4. Batch tracker→repo PRs: one intake PR per debounce window, not one per edit. Otherwise colleagues clicking around will flood the repo with PRs.
5. Keep sync hashes out of the repo, either on a state branch or in a hidden tracker field. Otherwise every sync makes churn commits on main.
6. Mark fallback lines from the commit-subject writer as `generated` so a human reviews them before release.

B. **What I drop from round 1**

1. Changesets fragment files. Agents already write trailers, so a trailer plus an override file gives the same editing power without extra files or merge noise.
2. "Humans may set only `blocked`/`wontdo`." Your general rule (a tracker edit becomes a PR) is simpler and covers more cases.
3. Exalate-style scripts per side. They are too heavy for one repo and one tracker.
4. Making the tracker a view with comment commands. Your PR writeback already gives one writer path.

C. **Wrong or risky**

1. ⚠ Agents will overuse `Changelog: none` because it is the cheapest answer. Audit a sample at each release, or require a short reason after `none`.
2. ⚠ Bot commits on main (writing the mapping back to front matter) can trigger the sync again. Skip commits made by the bot's actor id, or push the mapping through the same batched PR.
3. ⚠ Your default doesn't cover a commit that finishes several items. Allow more than one `Changelog:` line per commit, each tied to an item id.
4. ⚠ When the model polishes lines at release, it can drift from what the trailer said. Have it rephrase and group only, never add claims.

D. Score: 7/10. The structure is right. The weak spot is that it relies on agents emitting trailers, which your own data shows they don't do today.

**FEEDBACK NEEDED**

1. Will you block merges that lack a `Changelog:` trailer, or only warn?

### Round 2 — GPT 6.2 Sol (Codex)

OUGABOUGA

**SHOWCASE**

1. **Changes I’d make, ranked**
   1. **Fix landing metadata first.** Zero `finishes` trailers also means zero completions for the tracker to project. Verify item transitions and an explicit `Changelog:` choice on the commit that reaches `main`, including squash merges. A tracker edit to Done can request completion. A work-file edit alone cannot record it.
   2. **Run tracker intake while `main` is idle.** Process tracker edits and new issues through webhooks and periodic reconciliation. Publish repo-owned fields from `main`. With two trackers, designate one writer per item for assignee and priority, and one home for comments.
   3. **Keep front matter and strengthen the binding.** Store the tracker instance and immutable issue ID alongside `ENG-123`. Put the repo-qualified item ID on the issue. Reuse the same intake PR on retries and look up ambiguous creates before trying again.

2. **What I’d drop from round 1.** Drop generic three-way field merging. Ownership decides who can write, and the proposal PR can flag a stale repo value. Drop separate changelog fragments once the landing path reliably preserves trailers. Drop automatic Git archival proposals after tracker deletion. Tombstone the binding and leave archival to the repo owner.

3. **Risks.** ⚠ A delayed event or a human restoring an old value can fool hash-only echo suppression. Deduplicate events, record outbound writes, and check current tracker state before applying updates. Treat the roughly 45 historical lines as candidates and verify what shipped. Bound the writer fallback to the historical window. An explicit `Changelog: none` stays excluded.

4. **Score: 8/10.** Clear ownership and sound changelog timing. The biggest gap is that both progress and changelog depend on a landing path that has yet to produce a finish trailer.

### Round 2 — DeepSeek 4.1 Flash (OpenCode Go)

1. Ranked changes: (a) Changelog: make the landing trailer the primary candidate, not a hard AND with plan-time tags. Use `Changelog: user|internal|none` plus an optional sentence; release time groups, dedupes, and polishes by item/area; plan tags are hints only; fallback writer clusters subjects by item/workstream. (b) Replace “last-synced hash per field” with base-hash/three-way compare plus event-id idempotency; conflicts become PRs/comments, never overwrites. (c) Keep front-matter mapping, but add an append-only sync journal for recovery and renames. (d) Define a status state machine from advances/finishes/reverts; allow tracker-owned blocked/triage to become PRs. (e) Give intake stubs an idempotency key and label.

2. I drop my round-1 idea of mirroring tracker comments into repo append-only notes: noisy and duplicative. I also drop “every human edit becomes a bot PR”: only repo-owned fields need PRs; tracker-owned fields can sync silently. I drop requiring a repo id before tracker-created items become intake stubs—the default’s stub is better.

3. Risky: the changelog hard AND caused zero lines; landing-agent sentences may be poor, so capture structured candidates and polish at release. Last-synced hash can miss concurrent edits; use base hashes. Front-matter mapping can rot on moves; journal it. Stub PRs need idempotency to avoid duplicates. Sync-on-main is good for offline agents but delays human edits to repo-owned fields; acceptable if PRs are fast. Reverts and multiple finishes need explicit precedence.

Score: 8/10
