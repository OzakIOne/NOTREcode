# Leftovers panel research: prompts and seat answers, verbatim (2026-12-07)

Seats: DeepSeek 4.1 Flash (OpenCode Go, mathias) through a low-reasoning variant of `lead-tools/briefs/flash-seat.sh` (the shared script has no effort flag and Flash spent its whole 8 000-token budget reasoning, answering nothing: `.tmp/seats/flash.out.json` has `finish_reason: length` and empty content); GPT Sol through `codex exec -s read-only --skip-git-repo-check`; Mistral Vibe through `vibe -p`. Every answer below is unedited, including each seat's own framing.

## Round 1 prompt (neutral description, ask-rephrased)

```
Answer from knowledge only; do not run commands or edit files. This is a product-design question; there is no codebase to inspect.

Situation. A developer runs a dozen or more coding-agent sessions in parallel on one machine. Each session works in its own copy of a repository — a separate working copy of the same repo (a git worktree, a jj workspace, or a plain clone) with its own branches or bookmarks and its own not-yet-integrated commits. Sessions are cheap to create and constant, and the copy is not deleted when the session ends.

Over a few weeks, 50 to 150 abandoned copies accumulate. Each one is in one of these states: finished (all of its work is integrated into the shared trunk and pushed, so the copy is safe to delete); unfinished with commits that exist nowhere else (the person must decide to integrate the work or discard it); holding local-only files the repository ignores (.env secrets, local config, downloaded data) that deleting the folder would destroy; or still in use by a session that is running right now, or by a process started inside it.

What goes wrong today. There is no single place to see these copies. A person finds them by opening a folder, or by running several low-level version-control commands per copy, and decides case by case — usually by opening the folder and reading a long paragraph that mixes the three things they must judge: is anything unlanded here, is anything ignored here worth keeping, is anything using it. With dozens of copies nobody finishes the triage; the folder grows until the disk is full, and then the cleanup happens in a hurry with destructive commands that cannot be undone. The long prose is the worst part: a person cannot compare forty paragraphs, cannot select several copies at once, cannot see which copy costs the most disk, and cannot act from the keyboard.

What the person wants:
1. One place that lists every abandoned copy with the facts needed to decide, without opening each one: which session, project or agent it came from, how old it is, how much disk it takes, whether it still holds work that exists nowhere else — and what that work is, item by item (each unlanded commit with its id, message, age and rough size, never a sentence) — whether it holds ignored files a delete would lose, and whether it is in use right now.
2. Grouping and sorting that fit the decision: by reason (safe, has unlanded work, has ignored files, in use) or by kind (working copy, process, background run, artifact), sortable by age, size and session.
3. One row per copy with explicit actions — integrate the work, discard the work, delete the copy — each of which first shows a preview that names exactly what will happen (which commits get integrated, which files are destroyed, what cannot be undone) and only acts when the person confirms.
4. Bulk selection: select the clearly-finished ones and clear them at once, with the preview showing the whole selection's effect.
5. Keyboard-first: move, select, act and jump without a pointer.
6. Usable on a phone, with the same facts, at 390 px wide.

Constraints: the list is read from local version-control and process state, possibly a few hundred rows; opening the list must not spend seconds per row; destructive actions must never be reachable by a mis-click; anything that can be undone should offer that instead of a permanent delete.

Questions:
1. Which 2-4 products solve this, or something close enough to adapt, with the best UX? Why those? Consider version-control hosts' branch and worktree cleanup, editors' source-control views, container and disk cleanup tools, and triage/queue products.
2. For each, what exactly should be copied, and what should be skipped?
3. What is the usual way to make this kind of thing good, step by step: the first screen, the row anatomy, how to show unlanded work so it is comparable across rows, how grouping should work, how previews and confirmations work, how bulk actions work.
4. One idea we would not think of.
```

## Round 1 — Sol (codex, GPT Sol)

````
OUGABOUGA. **No single product covers the whole job.** These are UX references from general product knowledge, not live-checked feature claims.

## SHOWCASE

1. **Product references**

   1. **VS Code Source Control and commit views.** Copy the local, per-repository view of changes and history. Skip its scope: it is built around working in one repository, not comparing dozens of abandoned copies, their disk use, or live processes.

   2. **GitHub pull request and branch lists.** Copy the clear merged/open state and the connection between a branch and its integration path. Skip treating remote state as complete: it cannot prove what exists only in a local copy, which ignored files are there, or whether a local process is using it.

   3. **Docker Desktop’s resource cleanup.** Copy the inventory, size visibility, distinction between active and inactive resources, and careful removal flow. Apply the same discipline to disk accounting: show *reclaimable* space separately from apparent folder size, especially when worktrees share Git storage.

   4. **Linear’s list and triage interaction model.** Copy dense rows, useful filters and sorts, keyboard navigation, selection, and bulk actions. Skip turning cleanup into a status workflow: the person needs evidence about work and data, not more fields to maintain.

   Together, these cover local changes, integration state, storage, and triage. Worktree-wide discovery and process detection still need to be designed for this product.

2. **The usual design, step by step**

   1. **Open on a queue, not a dashboard.** Show compact totals for copies, reclaimable space, unique unlanded commits, ignored data, and copies in use. Start with one row per copy. Keep reason filters visible: `Safe`, `Unlanded work`, `Ignored files`, `In use`.

   2. **Give every row the same anatomy.** Show project and path, originating session or agent, age and last activity, disk footprint, work state, ignored-file count and size, and live-use state. Show working-tree edits too: commits alone do not describe all work a deletion could lose. Keep secret contents hidden.

   3. **List commits as comparable items.** For each one, show short ID, message, age, changed files, and additions/deletions as a rough size. Mark whether it is absent from trunk, present elsewhere, or local-only. Compare against trunk and all discovered copies and refs. Exact commit IDs give a firm comparison; patch similarity can be a secondary clue, not proof.

   4. **Keep the risk signals separate.** A copy can have work, ignored files, and a live process at once. Give each a badge. Group by a primary reason for a stable list, then let filters match any badge. Offer kind grouping for working copies, processes, background runs, and artifacts. Sort by age, reclaimable size, or session.

   5. **Preview each action before it happens.** The preview names the target and lists the commits to integrate or discard, edits and files affected, ignored data, and any irreversible effects. Show conflicts or unknown state. Require a deliberate confirmation after the preview. Prefer moving a deleted copy to trash and keeping recovery refs for discarded work; offer permanent purge separately.

   6. **Make bulk cleanup a review, not a shortcut.** Let people select several clearly safe copies, then preview the full set: exact copies, total reclaimable space, and any files or work affected. Exclude active, stale, or unknown copies from “safe” bulk cleanup. Never let a bulk total conceal a risky row.

   7. **Make keyboard and phone paths complete.** On desktop, arrows move, Space selects, Enter opens details, and shortcuts open action previews; none should permanently delete. At 390 px, stack the same fields vertically, let commit messages wrap, and keep labeled actions available. No horizontal table scroll and no hidden facts.

   8. **Treat missing evidence as unknown.** Load cached results immediately and refresh in batches per repository, with progress and freshness shown. A “safe” label requires a fresh scan. For worktree-based repos, distinguish folder size from bytes deletion will actually reclaim, since Git storage may be shared.

```diff
- One paragraph per copy mixes work, ignored files, and live use.
- Delete means one risky decision with little comparison.
+ One row per copy shows work, ignored data, live use, and reclaimable space separately.
+ Every action previews exact effects; reversible cleanup offers restore.
````

3. **One idea to add early**

   Keep a small **session manifest** outside each repository when the agent session creates its copy: session ID, project, path, VCS type, creation time, and a heartbeat. Use it to identify copies and sessions reliably, then verify current work and process state from local sources. That turns “which session made this?” from a path-guessing problem into inventory data.

```

## Round 1 — Vibe (Mistral)

```

## The shape of the problem

This is a triage queue, not a report. The paragraph fails because prose can't be compared, selected, sorted or keyed. Every fact you need is a field, and every field is one of four states. That framing decides which existing products are worth borrowing from — and which are worth stealing a single mechanic from.

## 1. Four products, four distinct mechanics

| Product                                          | What it is the best at here                               | Why it fits                                                                                                                                                                                                        |
| ------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Docker Desktop → Resources / disk usage**      | Row + bulk + "reclaimable" framing                        | Hundreds of disposable artifacts, each with a size, a live `In use` badge, type tabs, checkboxes and a footer that sums the selection. Structurally this _is_ the screen.                                          |
| **LazyGit** (secondary: k9s)                     | Keyboard-only acting on a list, safely                    | Always-visible context key hints, `space` select vs `enter` drill-in, two-keystroke arming (`d d`) so one stray key is inert, and an inline commit list with id/author/age/subject — the exact row-detail anatomy. |
| **Graphite** `gt sync` / GitHub branch page      | Deriving "safe", and making delete reversible             | "Merged into trunk" computed as one signal, cleanup scoped to merged only, unmerged ones visibly left alone, plus a restore path after the fact.                                                                   |
| **Linear** inbox (secondary: Sentry issue queue) | Grouping + sort over one list, and bulk confirmation text | Two independent menus over one row set, a selection bar that appears only on selection and states count + verb, and confirmations generated from the selection that name the undo window.                          |

Skip editors' source-control views as a _model_: one repo at a time, a file tree, no decision. Take one thing from them — the "outgoing commits" list — because that flat list of commits is the correct row-detail shape.

## 2. Copy / skip, per product

**Docker Desktop**

- Copy: header leading with total reclaimable ("44 GB can be reclaimed"); tabular right-aligned sizes; `In use` derived from live state; type tabs as grouping; sticky selection footer with running total; a confirm that enumerates count and total freed.
- Skip: the noun soup (`dangling`, `<none>`, anonymous volumes) — you have four plain states, use them; "Prune all unused" as one global button with an internal checkbox maze; auto-prune on launch; anything that deletes without a person.

**LazyGit**

- Copy: one-line key-hint footer that changes with focus; `/` incremental filter; a _list_ as the confirmation modal rather than a yes/no question; `space`/`enter` split.
- Skip: the four-pane workbench and tab model — this is one list, not a git client; staging-area vocabulary; operations only reversible via reflog.

**Graphite / GitHub branches**

- Copy: the merge-state derivation and the fact that the bulk offer is scoped to `merged` only; per-copy "3 commits ahead" counter as the primary signal; restore-after-delete.
- Skip: stacked PRs (one more concept for no benefit); auto force-push; the hosted-service dependency — this must work offline.

**Linear**

- Copy: `Group by` and `Order by` as independent controls that never remove rows from view; the selection bar; destructive copy generated from the selection that names the undo window and the count; `j/k/x/undo`.
- Skip: saved views, project scoping, notification-driven workflows, background auto-archive (silent state change on work someone may need).

## 3. How to build it, in order

**Step 0 — the states are the data model.** Four, ordered by precedence: `In use` > `Unlanded work` > `Ignored files` > `Safe`. Every copy resolves to one primary state plus counters. Never a sentence. And two rules that prevent data loss: **merged locally but unpushed trunk is not Safe** (your own definition requires pushed), and **unknown liveness fails closed to In use** — a stale heartbeat must never authorize a delete.

**Step 1 — the first screen is the list.** No dashboard, no empty state, no wizard. Land on rows sorted by size descending, because disk is why they came. One header line: `148 copies · 61 GB · 12 in use · 39 safe · 71 need a decision`. Directly under it, one quiet row: `Clear the 39 safe copies → 44 GB`. That is the day-one win and it should be one keystroke, not a tour.

**Step 2 — row anatomy, fixed grid, one line.** `[ ] name · project/session · age · size · state chip · 3 commits · 2 ignored`. Order runs what → how bad → what to do. Middle-truncate names; the discriminating part is the tail. Tabular figures on size, and show `reclaimable` separately where hardlinks or shared object stores make it smaller than `size`. Counters are the expand affordance. Four chip words total, fixed colors, secondary state as a small dot. Budget ~56 px so 40 rows are on screen — that is what makes 150 tractable.

**Step 3 — unlanded work, comparable.** Comparability comes from fixed fields in fixed order, not equal-length text. One commit, one line: `abc1234 · fix retry backoff when queue drains · 4d · +38/−12`, plus a one-word provenance badge — `local only` / `pushed, unmerged` / `merged, unpushed` — because "exists nowhere else" is the actual question and those three carry very different risk. Show the newest three, then `+11 more`. Expand inline, never in a modal: the comparison context is the point, and a modal destroys it. Prefer diff churn or file count over bytes; commit "size" in bytes is noise.

**Step 4 — grouping.** A segmented control, one level, no trees. `By reason` (default): Safe / Unlanded / Ignored / In use — in that order, because it is the triage order and free money comes first. `By kind`: working copy / process / background run / artifact. `By project` and `By session` once someone runs twelve agents over four repos. Section headers carry count and total size, collapse state persists, sort applies within groups, global totals never disappear.

**Step 5 — preview and confirmation.** The preview is the row expanded, on the same screen, with the same keys live. Buttons name the effect: `Integrate 13 commits into main`, not `OK`.

- _Integrate_: target trunk/bookmark, the commit list, `13 commits · 4 files · last touched 6d ago`, and a conflict warning if it is cheap to detect.
- _Discard_: the commits are the confirmation — interactive, deselection allowed, with one factual line underneath: "these 13 commits exist nowhere else and cannot be recovered." Two-step for one row, type-the-name only for a bulk discard.
- _Delete_: split it. **Archive is the primary button** — pack unlanded commits and ignored files into one dated bundle, remove the folder, say `Restorable until Mar 14 · 3.1 GB → 240 MB`. The honest compaction number is what makes people actually click it. Permanent delete lives in the overflow menu, never beside the primary.

**Step 6 — bulk.** Selection bar appears only when something is selected and never covers rows: `12 selected · 4.1 GB · Clear`. The one-keystroke offer is "select all safe". For mixed selections the bulk verb is the most conservative common action — you cannot bulk-discard unlanded work without the preview listing every commit from every row. Rows swept in that were in use show struck-through with `skipped — in use`, so the protection is visible. Archive gets a persistent undo toast; permanent delete never gets toast-only undo.

**Step 7 — keyboard.** `j/k` move, `g/G` ends, `space` select, `a` select-all-safe-in-view, `enter` expand, `/` filter, `1–4` grouping, `s` sort, `i` integrate, `d d` discard, `Shift+D` delete with confirm, `Esc` back out, `?` help. Destructive keys never collide with navigation, and the second key of an arming pair is literal.

**Step 8 — 390 px.** Two-line row: name + size, then chips + counts, ~72 px. Grouping/sort/filter collapse into one `Sort: size ▾` chip opening a sheet. Selection via long-press, then a top count bar and a bottom action bar. Preview becomes a full-screen sheet with a sticky footer where the destructive action is never where a scroll-tap lands. Test: drop decoration when space is gone, never a fact. No horizontal scroll, no hover-only information.

Two cross-cutting notes. The list must be derived in one pass from local VCS and process state and cached — a few hundred rows cannot parse a repo each. And every preview must be generated from the same data as the row so the two can never disagree; a preview that lies is worse than no preview.

## 4. The idea you would not think of

**Stop building the list; make copies expire.** Every copy gets a lease written _by the session that creates it_ — a small manifest with agent name, project, start time and a heartbeat — plus a rule: a copy with zero unlanded commits, zero ignored files and a heartbeat older than N days is archived automatically. Then the folder never reaches 150 and the screen is an _exception queue_ — unlanded, ignored, in use — instead of a backlog you triage in a panic. The list, the grouping, the bulk actions all still exist and all still matter, but they now apply to the 10% that genuinely needs a person.

Two things fall out for free: the heartbeat makes "in use" reliable across reboots and across process-tree ambiguity, and it makes opening the list O(1) per row instead of a process walk — which is your "must not spend seconds per row" constraint dissolving rather than being optimized. Fail closed on a missing heartbeat: unknown means in use, and the row surfaces for a human.

```

## Round 1 — Flash (DeepSeek 4.1, mathias; low reasoning effort)

```

## Recommendation

Build a **local copy-triage queue**, not a report. The product should feel like a cleanup queue: summary counts, grouped rows, structured evidence, bulk selection, and a two-step action preview. No prose paragraphs.

The best references are four products, each for one hard part:

1. **GitHub Branches / branch cleanup**
2. **VS Code Source Control / GitLens**
3. **Docker Desktop Disk Usage + prune**
4. **Linear Triage / Superhuman-style keyboard queue**

None solves the whole problem; the UX should be a composite.

---

## 1. Which products to adapt, and why

### A. GitHub Branches / branch cleanup — for “is this landed, and is it safe to delete?”

**Why:** GitHub’s branch views already teach people to read branch state as facts: stale, ahead/behind, merged/open PR, last update, delete/restore. It is the closest mental model for “this copy has work that is not on trunk.”

**Copy:**

- Status-first row: branch/bookmark name, repo, age, ahead/behind or unique-commit count, merged/landed state.
- “Stale” filtering and grouping.
- Delete action with a confirmation step and, where possible, restore/undo.
- The distinction between “merged/landed” and “has unmerged work.”

**Skip:**

- GitHub’s remote-host assumptions. These copies are local worktrees/clones; some commits may never have been pushed anywhere.
- PR-centric workflow. A copy may have no PR and no remote branch.
- GitHub’s permission and org chrome.

### B. VS Code Source Control / GitLens — for local commit evidence

**Why:** This is the best reference for showing local repository facts without opening a terminal: ahead/behind, commit list, commit message, hash, age, changed files, diffstat, and open-diff affordances.

**Copy:**

- “Ahead of trunk by N commits” as a compact fact.
- A commit list with fixed columns: short ID, subject, age, files changed, rough size.
- Per-commit detail: changed files, diffstat, and a diff peek.
- Inline actions to open the copy, reveal the folder, or inspect a commit.

**Skip:**

- The editor-first tree view.
- Full source-control client features: staging, branches, remotes, merge editor, etc.
- Extension/marketplace chrome.

### C. Docker Desktop Disk Usage + prune — for disk cleanup and destructive safety

**Why:** Container/disk cleanup tools are good at exactly the dangerous part: show what is reclaimable, let people select many objects, preview the reclaim, and confirm irreversible removal.

**Copy:**

- Disk usage per row and aggregate reclaimable space.
- Selection of many rows, then a review step.
- A preview that enumerates affected objects and total reclaim.
- Explicit destructive confirmation, not an immediate row action.
- “Unused/safe” filters.

**Skip:**

- Container/image/volume taxonomy and Docker terms.
- “Prune all unused” as a default primary action.
- Automatic destructive cleanup without per-selection preview.

### D. Linear Triage / Superhuman — for keyboard-first decision queues

**Why:** These products make a long list of decisions fast: grouped rows, focus distinct from selection, multi-select, command menu, sticky action bar, and keyboard movement without pointer use.

**Copy:**

- `j/k` or arrow movement; `space`/`x` selection; shift-range selection.
- A command palette for actions and jumps.
- Group headers with counts and “select all in group.”
- A sticky action bar showing selection count and aggregate effect.
- “Peek”/detail sheet without losing list position.

**Skip:**

- Issue assignment, comments, notifications, inbox/email semantics.
- Workflow states that do not map to copy cleanup.

---

## 2. What each reference should contribute, precisely

| Reference                        | Copy exactly                                                                                                 | Skip                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| GitHub Branches                  | Branch/bookmark row with age, ahead/behind, merged/stale status; delete confirmation; restore where possible | Remote-host, PR, org, permission model             |
| VS Code Source Control / GitLens | Local commit list with ID, message, age, changed-file count, diffstat; ahead/behind; open diff/reveal        | Editor tree, staging, full Git client              |
| Docker Desktop prune             | Disk-size column, aggregate reclaimable, bulk selection, preview of affected objects, destructive confirm    | Container/image/volume jargon; auto-prune defaults |
| Linear Triage / Superhuman       | Focus vs selection, keyboard model, group headers, command palette, sticky bulk action bar                   | Issue tracking, comments, notifications            |

---

## 3. How to make this good, step by step

### Step 1: Define the row model before the screen

A row is a **copy**, not a folder and not a commit. It needs:

- Identity: project, session/agent name, path, kind: worktree/clone, process, background run, artifact.
- Age: created age and last-activity age. Show both; sort by last activity by default.
- Disk size: total size, and size of ignored files separately.
- Landed state: no unique commits / N unique commits. Never a sentence.
- Ignored state: no ignored files / N ignored files, total size, sensitive names flagged.
- In-use state: no / running session / process started inside it, with process name and PID if known.
- Actions: integrate, discard, delete copy.

Derive a **primary decision reason** for grouping, e.g.:

1. In use
2. Has unique unlanded work
3. Has ignored files worth reviewing
4. Safe to delete

The row can have multiple badges, but it appears in one primary group to avoid double-counting. Filters can still show all matches.

### Step 2: First screen

The first screen should be a decision queue, not an empty dashboard.

- Header: “Copies” plus aggregate facts: total copies, total disk, safe count, unlanded count, ignored count, in-use count.
- Summary chips act as filters: Safe, Unlanded, Ignored, In use.
- Default grouping: by reason, with **Safe first** so the common bulk-cleanup job is immediate. In-use and unlanded groups are visually loud and are never included in “select all safe.”
- Sort control: age, size, session. Sort within groups.
- Sticky command/action bar at the bottom or top.
- No per-row paragraphs. Facts are columns, badges, and expandable structured detail.

### Step 3: Row anatomy

Desktop row, roughly:

- Checkbox.
- Primary label: project — session/agent name.
- Secondary label: path, truncated.
- Status badge: Safe / Unlanded work / Ignored files / In use.
- Age: “18d old · idle 3d.”
- Size: “2.4 GB.”
- Unlanded: “3 commits · 41 KB.”
- Ignored: “4 files · 128 MB.”
- In use: “running · node PID 4321.”
- Overflow/action menu: Integrate…, Discard…, Delete….

Do not place a destructive icon next to the checkbox. Destructive actions live behind a review step.

On mobile at 390 px:

- Row becomes two lines: title + status badge; second line age · size · commit count.
- Tap expands a detail sheet with the same facts.
- Action bar is thumb-reachable at the bottom.
- Previews are full-screen sheets.

### Step 4: Show unlanded work so it is comparable across rows

At row level, use a fixed compact summary:

> **3 unique commits · 41 KB · oldest 6d**

Expanded, use a real commit table with the same columns everywhere:

| ID  | Subject | Age | Files | Rough size |
| --- | ------- | --- | ----- | ---------- |

- Show total row for the copy: N commits, total rough size.
- Use monospace for IDs.
- Truncate subject consistently; open detail for full subject and diff.
- Show “not on trunk or any remote” as a badge, not prose.
- Offer a quick diff peek per commit.
- Never write “This work appears to include…” — show the items.

If a commit’s change is already present in trunk under a different SHA, mark it as “landed by content” rather than “unique.” This matters for squash/rebase workflows.

### Step 5: Show ignored files and in-use state as facts

Ignored files:

- List path, size, and type; do not show contents.
- Flag sensitive names such as `.env`, keys, local config.
- In deletion preview, enumerate exactly what will be destroyed.
- Offer “Archive files” or “Move to Trash” by default.

In use:

- Show session/process name, PID, and “started inside this copy.”
- Disable delete while in use, or make the preview explicitly say what process must stop.
- Provide “Open terminal” / “Stop session” as separate actions, not mixed with delete.

### Step 6: Grouping and sorting

Two grouping modes:

- **By reason:** In use, Unlanded, Ignored, Safe. Or Safe first for bulk cleanup; keep the order stable.
- **By kind:** working copy, process, background run, artifact.

Group headers must show:

- Count.
- Total disk.
- “Select all in group.”
- Collapsible state.

Sorting:

- Age: last activity first or oldest first.
- Size: largest first.
- Session/project.
- Within groups by default; global sort is also available.

### Step 7: Previews and confirmations

The preview is a **plan**, not a warning paragraph.

Every action opens a preview sheet:

- **Integrate:** target trunk/branch, exact commits to land, commit IDs/messages, diffstat, likely conflicts, whether the copy remains afterward.
- **Discard:** exact unique commits lost, exact ignored files destroyed, whether an archive/trash copy will be made.
- **Delete copy:** path, disk reclaimed, ignored files affected, processes affected, blockers, and whether it is recoverable.

Confirmation rules:

- No destructive action on row click, Enter, or double-click.
- The confirm button label includes the verb and count: “Delete 12 copies,” “Discard 3 commits.”
- Permanent deletion requires a stronger confirmation than trash/archive.
- Prefer “Archive and remove” or “Move to Trash” as the primary action when undo is possible.
- If data is still loading, destructive confirm is disabled until the preview is complete.

### Step 8: Bulk actions

- Checkbox selection plus keyboard range selection.
- Sticky action bar: “3 selected · 2.1 GB · 2 safe, 1 unlanded.”
- “Select all safe” is a first-class action.
- Bulk preview shows the whole selection’s effect, grouped by outcome:
  - “Delete 2 safe copies.”
  - “Archive 1 copy with ignored files.”
  - “Blocked: 1 copy is in use.”
- Never silently skip dangerous rows. Show them in the plan and require a choice.
- Bulk integrate should be allowed only when targets are unambiguous; otherwise group by target in the preview.
- Bulk destructive confirmations name the total count and total irreversible effect.

### Step 9: Keyboard-first and phone

Keyboard model:

- Move focus with arrows or `j/k`.
- Toggle selection with `space` or `x`.
- Extend selection with `Shift` + movement.
- Select all visible with `a`.
- Open detail/preview with `Enter`.
- Open action palette with `Cmd/Ctrl+K`.
- `i` opens integrate preview; `d` opens discard preview; Delete key opens delete preview — never acts immediately.
- `Esc` clears selection or closes preview.
- Group jump shortcuts, e.g. jump to Safe, Unlanded, In use, Ignored.

Phone:

- Same data, not a reduced view.
- Two-line rows and expandable detail sheets.
- Filters as horizontally scrollable chips.
- Bottom action bar.
- Full-screen previews.
- No critical fact hidden behind horizontal table scrolling.

### Step 10: Performance and safety are UX features

- Open from a cached index; do not synchronously run version-control commands per row.
- Show rows as soon as cached facts exist; enrich in the background.
- Lazy-load detail, commit tables, and ignored-file lists.
- Show “last scanned” and per-row freshness.
- Default to trash/archive; permanent delete is the exception.
- Keep a local cleanup journal so archived commits/files can be restored.

---

## 4. One idea we would not think of

**Content-landed detection via patch equivalence.**

Do not rely only on “is this commit reachable from trunk?” In real teams, work is often squash-merged, rebased, or cherry-picked, so the original commit SHA is not in trunk even though the change is already landed. Compute a content fingerprint for each unique commit — patch-id/tree-diff style — and compare it against trunk and remote history. Then show:

> “Landed by content: this change already exists in trunk under a different commit.”

That turns the “safe” group from a naive reachability check into a trustworthy cleanup category, while keeping ambiguous cases in “needs review.” It is the difference between a tool that says “3 commits exist nowhere else” and one that knows whether those commits’ changes actually exist nowhere else.```

## Round 1b — Flash, a second run of the same prompt (same seat, low effort)

Recorded because it splits the references differently (DaisyDisk/GrandPerspective as the size reference) and adds the "compare view as the basis for what work is here" point. Its answer:

````
## 1. Best products to adapt

The closest good UX is not one product. Adapt four patterns:

1. **GitHub/GitLab branches page** — best model for “ahead/unmerged/stale branch” triage and bulk delete.
2. **Docker Desktop resource/prune UI** — best model for “in use, size, bulk reclaim, confirmation before prune.”
3. **Linear** — best model for keyboard-first triage queues, multi-select, grouping, and a command menu.
4. **DaisyDisk / GrandPerspective** — best model for size-first cleanup, “what will be freed,” and destructive-action previews.

Also borrow one component from **VS Code Source Control / GitLens**: the commit-row anatomy and inline diff/compare preview. Do not copy the whole editor source-control view; it is one-repo-at-a-time and not a cleanup queue.

Why these: branches pages know “merged vs unmerged,” Docker knows “in use vs reclaimable,” Linear knows fast keyboard triage and bulk selection, and disk tools know size and “what exactly gets deleted.”

---

## 2. What to copy and what to skip

### GitHub/GitLab branches page
**Copy**
- Branch/copy list with status: merged/safe, ahead/unlanded, age, owner, last activity.
- “Ahead by N commits” as the core unlanded summary.
- Bulk selection and delete flow with a confirmation that names the branches/copies.
- Filters/groups such as active, stale, merged, unmerged.
- Compare view as the basis for “what work is here?”

**Skip**
- Remote-host assumptions: PR merged is not the only proof of landedness.
- Server permissions, web latency, remote-only branch model.
- No local disk size, ignored files, or process in-use state.
- Treating “merged into remote main” as the only safe state; local work may be rebased/cherry-picked.

Adapt it as: **Copies list** where “branch” becomes “copy,” “ahead” becomes “unlanded commits,” and “merged” becomes “safe against local trunk.”

### Docker Desktop / prune UI
**Copy**
- Resource rows with status chips: running/in use, stopped, created age, size.
- In-use detection that disables destructive actions.
- Reclaimable-space summary.
- Bulk prune flow with a confirmation listing exactly what will be removed.
- “Safe prune” as the default and “prune everything” as a deliberate secondary action.

**Skip**
- Container/daemon metaphors.
- All-or-nothing prune.
- Permanent deletion as the default.
- Lack of item-level commit preview.

Adapt it as: **Copies and processes as resources**, with “in use” blocking delete and bulk “archive/delete” showing a whole-selection preview.

### Linear
**Copy**
- Keyboard-first list: move, select, range-select, act, jump.
- Command menu.
- Compact rows with status chips.
- Grouping, filtering, sorting.
- Multi-select action bar with counts.
- Fast “peek”/detail without losing list position.

**Skip**
- Issue workflow, comments, assignments, teams, server sync.
- Optimistic remote mutations; local destructive actions need stronger preview and undo.
- Too much app chrome.

Adapt it as: **triage queue for abandoned copies**, not an issue tracker.

### DaisyDisk / GrandPerspective
**Copy**
- Size as a first-class column.
- Sort by size, age, and group.
- “This selection will free X” summary.
- Multi-select and destructive confirmation listing the items.
- Non-blocking scan/progress behavior.

**Skip**
- Treemap-only navigation.
- Filesystem hierarchy as the primary model.
- Permanent delete by default.
- No VCS semantics.

Adapt it as: the **size/reclaim** layer of the list and preview.

### VS Code Source Control / GitLens — component donor only
**Copy**
- Commit rows: short id, subject, author/session, age, size.
- Diff/compare preview.
- Branch graph only if needed.

**Skip**
- One repository at a time.
- No cross-copy cleanup queue.
- No bulk or process/in-use model.
- Desktop-only assumptions.

---

## 3. How to make it good, step by step

Treat this as a **local resource triage queue**, not a folder browser.

### First screen
The first screen is a virtualized list of copies with a summary strip and a default “By reason” grouping.

Top summary:
- “142 copies · 380 GB · 61 safe · 48 need review · 3 in use”
- “Last scanned 2 min ago” with a refresh control.

Default group order should be risk-first:
1. In use
2. Has unlanded work
3. Has ignored files
4. Safe to delete

Do not make “Delete all” the primary call to action. Make it **“Select safe”** or **“Review safe group.”**

The list must open from cached/last-known data immediately and refresh in the background. Size and unlanded checks can stream in per row; the screen must never wait seconds per copy.

### Row anatomy
One row per copy.

Collapsed row:
- Selection checkbox.
- Risk/status icon.
- Copy name: project / session / agent.
- Path or copy kind.
- Badges: **In use**, **Unlanded**, **Ignored files**, **Safe**.
- Age: created and/or last activity.
- Size.
- Action menu: **Integrate**, **Discard**, **Delete**.

Expanded row:
- Commit table for unlanded work.
- Ignored-file table.
- In-use process table.

Commit table columns, same everywhere:
- short commit id
- subject/message
- age
- rough size, e.g. diff bytes or files changed
- author/session
- status: unlanded / equivalent already on trunk / conflict risk

Ignored-file table:
- path
- size
- type or sensitivity label
- modified age

In-use table:
- process name
- pid
- started age
- relation: cwd inside copy, open file, child process, background run

Actions should not be inline red delete buttons. Put them behind an action menu or keyboard action. Every action opens a preview.

### Showing unlanded work comparably
Never use a prose paragraph. Use the same compact table in the row expansion and in the action preview.

Row summary:
- “3 unlanded commits · 12 files · +240/−80 · 18 MB”

Expanded:
- One row per commit with id, message, age, size.
- Mark commits that are patch-equivalent to something already on trunk, so people do not see false “unlanded” work after rebase/cherry-pick.
- For many commits, show the first few and “N more”; expanding shows all.

This lets a person compare forty rows because every row uses the same columns.

### Grouping and sorting
Two group modes:

**By reason**
- In use
- Has unlanded work
- Has ignored files
- Safe

Rows can have multiple badges; group by the highest-risk reason, but filters should match any badge.

**By kind**
- Working copy
- Process
- Background run
- Artifact

Group headers show:
- count
- total size
- number in each risk state
- “Select all safe” for the safe group

Sort within groups by age, size, or session/project. Allow multi-select across groups, but the bulk bar must summarize exceptions.

### Previews and confirmations
Every action goes through a preview that names exact effects.

**Integrate preview**
- Target trunk.
- Commits in order.
- Files changed.
- Whether conflicts are already known.
- What happens to the copy afterward.
- Confirm button: “Integrate 3 commits.”

**Discard preview**
- Commits that will become unreachable.
- Ignored files that remain untouched.
- Recovery window or archive location.
- Confirm button uses the verb and count, not “OK.”

**Delete preview**
- Unlanded commits that would be lost.
- Ignored files that would be destroyed.
- Space freed.
- In-use blocking.
- Default action: **Archive and delete** — bundle unique commits and ignored files into a local quarantine/trash with expiry.
- Permanent delete is secondary and requires typed confirmation.

Destructive actions are never one-click from the list. The safe path is archive, undo, and trash.

### Bulk actions
Selection:
- Space toggles.
- Shift+space range-selects.
- Select-all-visible.
- Smart action: “Select all safe.”

Bulk bar:
- “12 selected · 34 GB · 3 with unlanded work · 1 in use”

Bulk preview:
- Aggregate totals.
- Expandable per-row list.
- Blocked rows and why.
- What will be archived vs permanently deleted.
- If unsafe rows are selected, require explicit “Include 3 copies with unlanded work” or route them to review.

Bulk delete should act only on eligible rows and then show an undo/trash toast.

### Keyboard and mobile
Keyboard:
- j/k move
- space select
- shift+space range
- enter open details
- a action menu
- g group
- s sort
- / search
- command palette for jump/action
- ? shortcuts

Destructive shortcuts open the preview, not the action.

At 390 px:
- Two-line rows: name + badges; age + size.
- Tap expands commit/ignored/process items.
- Actions in a bottom sheet.
- Long-press enters select mode.
- Preview is full-screen.
- Same facts, not fewer facts.

---

## 4. One idea we would not think of

**Run a continuous “integration rehearsal” for every copy with unlanded work.**

For each such copy, compute a dry-run integration against current trunk in a disposable sandbox and show a column like:

- “clean”
- “2 conflicts”
- “already landed”
- “cannot test”

Then let people sort or group by **easiest to salvage**, not just age or size. The integrate preview can reuse the same rehearsal.

This changes the cleanup question from “which folder is old and large?” to “which abandoned work is cheap to recover, and which is genuinely risky to delete?” It is the difference between a disk cleaner and a trustworthy triage queue.```

## Round 2 prompt (the default design, shown to the seats)

````

Answer from knowledge only; do not run commands or edit files. This is a product-design question; there is no codebase to inspect.

Round 2. Below is the design we landed on after round 1 (which you did not see; its answers are opaque to you). Read it, then answer two things: (a) what you would change in this default, (b) what, from the kind of answer you would normally give, you now drop or downgrade. Be concrete and short. If something is missing, name the missing element rather than a general warning.

The need, unchanged: a developer runs dozens of coding-agent sessions in parallel, each in its own working copy of a repository. After a few weeks 50–150 abandoned copies accumulate, each either finished (safe), holding commits that exist nowhere else, holding ignored local files, or still in use by a running session or process. There is no single place to see them, so triage happens rarely, in a hurry, and destructively. The person needs one screen to decide per copy, compare across copies, act in bulk, and act from the keyboard, on a 1280 px desktop and a 390 px phone.

Our default design:

1. It is a panel, not a settings page. The list owns the screen; a settings page keeps only the thresholds (grace period, which kinds to list) and scan behaviour.
2. One row per copy. Fixed grid, one line of facts at ~44–52 px, expanding in place to the detail (never a modal), because the comparison context is the point. Row: selection checkbox, name (project — session/agent) with the path on a second line in monospace, truncated in the middle; a reason chip (glyph + word, colour only reinforcing); facts as counters (`3 commits · 41 KB`, `4 ignored files · 128 MB`, `in use — node 4321`, `read failed`); the disk it costs (`2.4 GB`, `?` when unmeasured); age; and one primary action plus an overflow menu.
3. A copy has exactly one primary reason, ordered by precedence: in use > holds work that exists nowhere else > holds ignored files > read failed/unknown > safe. Groups are collapsible headers carrying the count and the summed size, with "select all in this group". Group-by is a segmented control: reason (default), kind (working copy, process, parked run, artifact), project, session. Sort is independent of grouping (age, size, name): Linear's Display model.
4. Unlanded work is rows, never prose: inside the expansion, a table of the copy's unique commits — short id, subject, age, changed files, additions/deletions — plus a per-commit action. A content fingerprint (patch equivalence) marks "already landed under another commit" so squash- and rebase-merged work is not reported as unique. Ignored files are likewise rows with a path and a size, contents never read, secret-looking names flagged. The old long red sentence becomes the reason chip plus, only when it blocks, one line naming the next action and offering it as a button.
5. Three row actions, each opening a preview receipt generated from the same data as the row, never a confirm dialog: Land (target bookmark, the exact commits, conflict warning), Abandon (the exact commits, that this history move is reversible from the repo's own operation log), Remove (the folder, ignored files destroyed, bytes that will actually be freed, and the blocker as an action, e.g. "stop the session, then remove"). The primary button names the effect and the count ("Land 3 commits", "Remove 12 copies"). No preselection: one ranked suggestion line ("39 safe copies · 44 GB") loads into the receipt for review.
6. Bulk: a selection bar that appears only on selection, showing count, summed size and the verbs; "select all safe in view" is a first-class action; rows swept in that are protected appear struck-through as "skipped — in use", never silently dropped; a bulk discard is the only action that asks for a typed confirmation.
7. Keyboard: j/k or arrows move focus, space selects, shift extends, a selects all safe, enter expands, / filters, 1–4 regroup, s sorts, l lands, d abandons, r removes, ? opens the shortcut sheet, esc backs out one level. Actions never fire on enter or double-click. Every action is also a typed page command, so it reaches the command palette with its key shown, and every list state (group, sort, filter, selection, open row) lives in the URL.
8. Phone 390 px: the row becomes two lines (name + reason; counters + size), the grouping and sorting collapse into one "Reason ▾" sheet, selection happens through a top count bar and a bottom action bar, previews are full-screen sheets with the destructive action separated from the scroll path, and no fact is dropped — only decoration.
9. States: not read yet, reading (the previous numbers dimmed, never an empty box), read-and-nothing (one sentence and one action), failed (the error with the fix and a retry), a kind that could not be listed (named, with the plugin to enable), and a filtered-empty with "clear filters".
10. It reads one cached scan; opening never runs a version-control command per row, detail loads lazily, and freshness is shown per group ("as of 4 min ago"). A scan nobody asked for runs at most once per grace period.
11. The panel sits beside a separate disk-usage panel that measures bytes (volume free space, thresholds, shared package stores, per-copy unique vs shared bytes, reclaim receipts). The two must not be two lists of the same copies, so we split by question rather than by object: the leftovers panel owns eligibility and decides land / abandon / remove (it never measures bytes itself, it reads the disk panel's per-path numbers and shows "?" when that panel is off); the disk panel owns measurement and reclaim bytes, and for a workspace it delegates the last mile to the same eligibility preview and the same removal operation. They cross-link both ways. We rejected a single merged panel because the two need different headers, different defaults and different units (roots, stores and unattributed bytes are not leftovers; processes, runs and artifacts have no bytes), and because either plugin being switched off must degrade the other's screen rather than break it.

Questions:

1. What would you change in this default, and why? Name the two or three changes that matter most.
2. What in your own round-1-style answer do you now drop or downgrade?
3. Is the ownership split between the two panels right, or does it create the very duplication we are trying to avoid?

```

## Round 2 — Sol (codex, GPT Sol)

```

OUGABOUGA

## SHOWCASE

1. ⚠ **Change—safety:** Keep one reason for grouping, but show unique work even on “in use” rows. Define “safe” by reachability from durable refs; a patch-equivalent commit in another abandoned copy is not enough. Recheck the stable copy ID before acting, and reopen the receipt if its state changed.
2. ⚠ **Change—phone:** Add a mobile fact-priority rule. Two lines cannot show every listed fact at 390 px. Name what stays visible for comparison and what moves into the expanded row.
3. ⚠ **Drop/downgrade:** Drop a separate overview dashboard and generic confirmation modals; the list and receipts cover those jobs. Keep warnings to the blocker’s next action.
4. ⚠ **Ownership split:** Keep it. Use one stable copy ID and one shared eligibility receipt/removal operation across both panels; let the disk panel own measured and reclaimable bytes.

```diff
- patch-equivalent → already landed
- execute receipt from cached scan
+ patch-equivalent → equivalent; safe only if protected by a durable ref
+ recheck copy ID and state; refresh receipt if either changed
```

⋯ Mobile visibility rule is the missing design element.

```

## Round 2 — Flash (DeepSeek 4.1, mathias; low reasoning effort)

```

**1) What I’d change most**

- **Split “reason” into blocker + work evidence.** Keep one _action state_ group (`blocked`, `needs review`, `safe to remove`) but do not collapse unique commits and ignored files into a single exclusive reason. Precedence as written hides “in use **and** has 3 unlanded commits” inside the in-use group and makes “safe” bulk selection less trustworthy.
- **Add cross-copy dedupe and action-time revalidation.** For parallel sessions, the same patch/commit may exist in several copies. Group sibling copies, dedupe Land, and show “same work also in copy X.” Before Land/Abandon/Remove, re-check process liveness, path identity, and whether the work is still unique; the cached-scan receipt must invalidate visibly if the world changed.
- **Make disposition a small plan, not one primary verb.** A copy may need “Land then remove” or “archive ignored files then remove.” Missing element: an archive/export action for ignored files that exist nowhere else. Also, typed confirmation should apply to any irreversible bulk **Remove**, not only something labeled “bulk discard.”

**2) What I’d drop or downgrade from my usual answer**

- Drop the instinct for **one unified cleanup list** as the default; split-by-question is better if the disk panel does not become a second copy list.
- Downgrade **eager per-row byte measurement** and “show exact size always”; cached numbers with `?` are correct.
- Drop **default preselection / one-click safe sweep**; no preselection + ranked suggestion + receipt is right.
- Drop **modal confirmations and long red warning prose**; inline expansion and generated receipts are better.
- Downgrade **auto-stopping running sessions from the cleanup panel**; show the blocker and owner, but don’t make “kill process” a casual row action.

**3) Is the two-panel ownership split right?**
Right at the **ownership** level, risky at the **UI** level. Leftovers should own copy identity, eligibility, verbs, and receipts. Disk should own roots, stores, unattributed bytes, and per-path measurement. The duplication appears if disk also renders an actionable per-copy list. Fix: disk shows only aggregate “leftover copies” plus a link; per-copy byte numbers appear in the leftovers expansion. If disk needs a workspace drilldown, use the same read-only row component and “open in leftovers,” not a second set of verbs. Missing shared element: **canonical copy ID + one shared receipt/action contract**.

```

```
