# Where does a person see every piece of work across threads and projects, by state, with its changelog and asks?

Owner 2026-12-07: "can I see the UI? How is it integrated into the main chat view … Do we also have a panel that shows every workstream of all threads/projects and per category (queued, asked, started/ongoing, done, landed…), with the changelogs etc.? Because we need that."

## Round 1: neutral need (ask-rephrased), answers verbatim

Prompt:

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words.

Product need (a tool that does not exist yet):

A solo developer runs many AI coding agents in parallel. Each agent works in a "thread" (a chat with one agent, in one repository checkout). He has several projects (repositories), each with dozens of threads at once. Work is written down as small typed Markdown nodes: a workstream (big goal) contains optional phases and plans; plans hold checklist items. Separately, every request the person makes ("asks") is tracked through states: open, answered, decided, built, landed, closed-by-person, declined; only the person may close or decline. Landed commits carry trailers naming which items they advanced or finished and one plain-language changelog line each, so "what changed for users" is computed from what actually landed, not from what agents claim. A landing queue merges commits to trunk.

Constraints: web app with a dockable tab/panel layout (VS Code-like) and a thread view (conversation in the middle, a narrow right column of small context cards, composer at the bottom). Must work at 390 px phone width with 44 px targets and keyboard only. Filters/sort/selection must be shareable in the URL; two copies of the same view keep independent filters. Every action is also a CLI/agent command; the view only shows command results. Small radii, quiet, dense, no pill look.

Pain today: he cannot see, across all projects and threads, what is queued, waiting on him, in progress, done, landed; which of his asks were silently dropped; what changed for users this week; and from inside one thread, what that thread is supposed to deliver and whether it landed.

Questions:
1. Which 2-4 products solve this (or something adaptable) with the best UX, and why?
2. What exactly to copy from each, what to skip.
3. Should there be (a) one cross-project "work" view (board, table, changelog), (b) a small per-thread card, (c) a strip just above the message composer? Which, and what each shows. Columns/states to use.
4. One idea we would not think of.
```

### DeepSeek 4.1 Flash (OpenCode Go, mathias)

1. **Linear, GitHub Projects/Issues/PRs, VS Code, Graphite.** Linear has the best dense keyboard triage; GitHub is closest to cross-repo landed truth; VS Code has the right dockable-shell UX; Graphite has a good landing-queue/PR-inbox model.

2. **Copy / skip**

- **Linear:** compact table/board, command menu, keyboard shortcuts, “needs you” triage, URL-encoded filters/saved views. Skip cycles, estimates, roadmap, pill labels.
- **GitHub Projects/Issues/PRs:** cross-repo tables/boards, URL filters, commit/PR links, merge queue, trailers surfaced as first-class. Skip issue forms, notification firehose, heavy PR review UI.
- **VS Code:** dockable tabs/panels, activity bar, command palette, single-column collapse at 390 px. Skip editor/settings complexity.
- **Graphite:** landing-queue status, dense PR/change inbox, keyboard flow. Skip AI review/stacking unless needed.

3. **Use all three, scoped.**
   (a) **Cross-project Work view**: default dense table, optional board. Columns: State, Project, Workstream/phase/plan, Item or Ask, Thread, Next action, Waiting on, Age, Landed/changelog. Lanes: **Queued, Needs you, Agent working, Waiting to land, Landed, Closed/Declined.** Add a **Changelog** tab computed only from landed trailers. Filters: project, thread, ask state, workstream/plan, landed date. URL includes view-instance ID plus filters so duplicated views stay independent.
   (b) **Per-thread card**: this thread’s deliverable (workstream/phase/plan), checklist x/y, current ask state, last landed commit/changelog, next action, link to Work view.
   (c) **Composer strip**: one line only—current ask/action, waiting age, next command/action, link. No board in the composer.

4. **Ask lease + claimed-vs-landed reconciliation.** Every ask gets a deadline and required artifact/link; no state change or linked commit by deadline → automatic “silently dropped.” Landing trailers must name ask/item. A reconciliation view shows agent-claimed done vs actually landed, unparented agent work, and dropped asks.

### DeepSeek 4.1 Flash (OpenCode Go, alex)

1. Adapt **Linear**, **GitHub Projects + merge queue/trailers**, and **VS Code**.

- **Linear**: best dense cross-project issue UX, keyboard command menu, shareable filtered views. Why: maps well to asks/work items.
- **GitHub Projects + PR merge queue/trailers**: cross-repo table, PR↔item links, landing truth, trailer-derived changelog. Why: landed state and changelog should come from git, not agents.
- **VS Code**: dockable tabs/panels, narrow context column, command-driven UI. Why: matches the shell and keyboard-first constraint.

2. Copy/skip:

- **Linear**: copy table/board views, URL-encoded filters, independent view copies, compact rows, small radii, keyboard shortcuts, command palette. Skip cycles, estimates, roadmaps, pill labels, team ceremony.
- **GitHub**: copy merge queue, commit trailers as source of “landed” and user changelog, cross-repo project table, checks. Skip PR noise, notification firehose, heavy YAML/project automation.
- **VS Code**: copy dockable layout, tabs, panel grid, context cards, command-driven actions. Skip editor, extension model, desktop-only assumptions; enforce 390 px and 44 px targets.

3. Use all three, with distinct jobs:

- **Cross-project Work view**: table by default, board toggle, changelog tab. Board columns/states: **Waiting on person** (open/answered/decided needing you), **Agent working**, **Queued to land** (built), **Landed**, **Closed/Declined**, **Stalled** (derived: no state change/no trailer). Show project, thread, ask, workstream/plan item, age, last command, landing SHA/changelog. URL filters; two copies independent.
- **Per-thread card** in right column: workstream/phase/plan checklist, current ask state, expected deliverable, landing status (SHA or not), queue position, next action.
- **Composer strip**: selected ask/item, state, last command result, waiting-on-you close/decline, “copy as CLI.” Not filters.

4. Novel idea: a **silent-drop detector lane**. Every ask gets an expected-response/landing deadline; if no state transition or trailer by then, mark it **Dropped/Orphaned** and offer re-dispatch. Also reconcile commits that mention IDs but never land as **Claimed-not-landed**.

### Mistral Vibe (vibe -p)

**1. Closest products**

- **Linear** — the best existing grammar for dense cross-project work: same data as table or board, keyboard-first, filters and sort in a shareable URL, quiet small radii, an Inbox of "waiting on me".
- **Graphite / GitHub merge queue** — the only real analogue of a landing queue: stacked commits, trailer-driven PR bodies, trunk as truth.
- **Devin / Codex cloud-agent UI** — thread with the plan checklist pinned above the conversation, small side cards, status strip over the composer.
- **Changesets / release-please** — turning landed commits into a weekly, user-facing changelog.

**2. Copy / skip**

- Linear: copy view grammar (one dataset, instant table⇄board switch, URL as state, per-tab independent filters) and the palette as the _only_ write path. Skip cycles, estimates, roadmap, team hierarchy.
- Graphite: copy the queue as a first-class panel and "rebase onto trunk" as the one mutating action. Skip stacking machinery; solo work rarely needs depth >1.
- Devin: copy the pinned plan and one-line thread status. Skip its oversized cards and rounded-pill chrome.
- Changesets: copy "one plain line written at land time", not at review time. Skip the package/versioning model.

**3. All three, unequal**

- **(a) Cross-project Work view is home.** Tabs: Work · Board · Changelog. Table columns: ask, project, thread, state, evidence (last trailer + age), items advanced, changelog line. Board columns: Queued · Agent working · Waiting on you · Built-not-landed · Landed · Closed/Declined. Changelog tab = landed only, grouped by week then project.
- **(b) Per-thread card** renders the delivery contract: workstream → plan items, each with a landed SHA or nothing.
- **(c) Composer strip** is a single 44 px read-only row: current ask state, items touched, landed-or-not. Click opens (b). Not a second board.

**4. Idea**

A **claim-vs-landed ledger**: every non-person state is _derived_ from trailers and inactivity, never typed. Any ask older than a staleness clock with no commit naming it auto-slides into "Suspected dropped" — the only person-settable states are close and decline. Silent drops stop being invisible; they become the default artifact.

### GPT 6.2 Sol (codex exec, read-only)

OUGABOUGA

**SHOWCASE**

1. **Linear** gives you a fast cross-project scan. Copy saved views, compact grouped lists, and the Triage inbox for requests that need a decision. Skip cycles and estimates.
2. **GitHub** makes landing inspectable. Copy merge queue position, the failing check you can open directly, and links to landed commits. Skip release notes generated from PR titles.
3. **VS Code** makes parallel work easy to switch between. Copy editor groups and keyboard commands to move tabs and switch focus. Skip nested splits on phones.
4. **Use all three surfaces.** Make **Work** the cross-project home, with Table as the default and Board and Changelog alongside it. Table columns show project, item, thread, state, next actor, age, and evidence. Board columns go **Ready → In progress → Done → Queued to land → Landed**. Done means built and awaiting enqueue. **Needs you** filters across states. An **Asks** preset surfaces unanswered and unlinked requests and shows open, answered, decided, built, landed, closed-by-person, and declined. Only you can close or decline. Changelog groups this week’s commit-trailer lines by project, using trunk landing time.
5. **Thread card.** In the right column, show the plan breadcrumb, assigned checklist items, and queue position or landed commit for each. Keep it visible during conversation.
6. **Composer strip.** Show one action that needs you in this thread, such as **Decide scope**. Hide it when there’s no pending decision.
7. **Layout and commands.** Key URL filters, sort, and selection by tab instance. At 390 px, show one pane with a context drawer. Use 44 px targets, keyboard access throughout, and restore focus when the drawer closes. Keep rows flat, corners small, and states as text. The UI renders results from the same commands the CLI and agents use.
8. **Queue preview.** Before removing a blocked commit, preview which asks would stay unfinished if the rest landed. Compute it from queued trailers and link each affected ask to the original message.

## Round 2: our default shown, answers verbatim

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words.

Round 2. Same product need as before (solo developer, many AI agents in threads across several repositories; work = typed Markdown items under workstream > phase > plan; person's "asks" with states open, answered, decided, built, landed, closed-by-person, declined; landed commits carry trailers naming items plus one plain "Changelog:" line; a landing queue; dockable VS Code-like web layout; thread view = conversation, narrow right column of context cards, composer at the bottom; 390 px phone, 44 px targets, keyboard; URL state per view instance; every action is also a CLI/agent command).

Round 1 (four models) agreed: Linear's view grammar (one dataset, list/board/changelog over it, URL filters, keyboard), GitHub's landed-truth and queue position, derived states never typed, a "silently dropped"/stalled detector, a per-thread card, and a one-line composer strip only when something needs the person.

Our default, to critique:
1. Work panel (opens as a tab, any number of instances, each with its own filters in the URL). Views: List (default, Linear-style grouped by stage, 32 px rows) | Board (one column per stage) | Changelog.
2. One derived "stage" for items and asks alike: Queued (open, no thread) · Needs you (ask waiting for the person's decision or close) · In progress (linked to a thread) · Built (commit exists, not on trunk) · Landed (on trunk) · Closed (closed-by-person/declined/done-and-closed). "Stalled" is a row marker (amber age) from the stale detector, not a column.
3. Row: kind glyph (item/ask), text, project, workstream > plan crumb, thread name(s) as links, landed commit short name (id only in copy), age.
4. Filters: project, thread, stage, kind, workstream, text; preset "Needs you". Row opens a side sheet: ask's answer, commits with on-trunk check, threads; Close / Decline are person-only buttons (each a command).
5. Changelog: the landed "Changelog:" lines, grouped by week then project, window picker, Copy.
6. Thread card (right column): this thread's linked items/asks with their stage, the landed commit, and "Open in Work" filtered to this thread. When an ask of this thread needs the person, the card is pinned first and the phone status strip shows it.
7. No new composer strip: the pinned card + phone status strip cover it.
8. Phone: List only by default, filters in a sheet, Board as horizontal snap columns.

Questions:
1. What would you change in this default (ranked, concrete)?
2. What from your own round-1 answer do you now drop?
3. Composer strip: yes or no, and why?
4. Score this default /10.
```

### DeepSeek 4.1 Flash (mathias)

1. **Changes, ranked**

- **Split attention from lifecycle.** Keep item stages, but preserve exact ask states (`open`, `answered`, `decided`, `landed`, `closed-by-person`, `declined`). “Needs you” should be a computed attention filter/pin, not a stage. The single stage loses answered/decided and weakens CLI fidelity.
- **Add an explicit Queue view or queue-position column for `Built`.** The default mentions a landing queue only indirectly. Show position, enqueued age, blocker/stalled, commit short id, and on-trunk check in the sheet. This is the landed-truth gap.
- **Complete URL instance state.** Specify view kind, filters, sort/group, selected row/sheet, changelog window, and phone sheet open state—not just filters.
- **Phone ergonomics:** 32 px rows are desktop-only; use 44 px targets on phone. A pinned card plus status strip will crowd 390 px, so make the pinned card a one-line attention strip that opens actions/composer. List default is right; Board snap is fine.
- **Row detail:** add exact ask-state chip; show queue position for `Built`; keep commit id copy-only but make the short name a link/check.

2. **From Round 1, I drop** the standalone “Stalled” lane/view. The amber age marker plus a filter is better: stalled is attention, not a lifecycle column.

3. **Composer strip: yes.** The pinned thread card and phone status strip signal that something needs the person, but they do not let them answer/close/decline quickly. Keep exactly the agreed one-line strip only when something needs the person; expands to answer/Close/Decline, each a CLI/agent command, and hides otherwise. On phone it becomes a bottom action bar above the keyboard.

4. **Score: 7.5/10.** Strong view grammar and thread context, but state conflation, missing queue surface, incomplete URL state, and no action strip cost it.

### DeepSeek 4.1 Flash (alex)

1. **Ranked changes**
   1. **Restore a composer strip.** Pinned card/status strip notify; they don’t let you answer/decide/reply. Show a one-line strip only when “Needs you,” 44 px on phone, dispatching the same CLI/agent command as the buttons.
   2. **Stop forcing one stage taxonomy on items and asks.** Items: Queued / In progress / Built / Landed / Closed. Asks: Open / Answered / Decided / Closed-by-person / Declined, with derived “Needs you” bucket. “Queued” for an open ask is wrong.
   3. **Add landing-queue position** to row/sheet and a Queue preset/view. Landed truth without queue position is incomplete.
   4. **Make side sheet and pinned-card state URL-addressable**, including “Open in Work” preserving thread/filter state.
   5. **Add “Needs attention” preset** = Needs you + stalled/silently dropped. Amber age alone is too weak.
   6. **Touch rules:** keep 32 px desktop rows, but enforce 44 px hit targets on phone; Board as horizontal snap only behind a toggle; Changelog phone should stay list.
   7. **Closed terminal reason badge/filter:** done vs declined vs closed-by-person.

2. **Drop from my round-1 answer:** the unified stage model across items and asks; the assumption that per-thread cards/status strips can substitute for a composer; and treating Board as a co-equal phone view.

3. **Composer strip: yes.** The core ask loop ends in a person action—answer, decide, close, decline. A card that only signals is insufficient. One line, conditional on “Needs you,” keyboard-first, and backed by the same command surface.

4. **7/10.** Strong view grammar, URL state, landed-truth, and derived states, but it under-specifies ask semantics, omits queue position, and breaks the round-1 composer agreement.

### Mistral Vibe

**1. Ranked changes**

1. **State the stage precedence; don't just list stages.** A landed item whose ask is still open has two truths. Declare the rule: attention stages (`Needs you`) win in the panel and thread card; `Landed` wins in the Changelog. Unwritten precedence is the bug report you'll get first.
2. **Add repo and queue position.** "Several repositories" — project is not repo. List needs a repo filter, and the `Built` group must order by landing-queue position. That was half your round-1 agreement and it vanished from the default.
3. **Promote stalled from decoration to data.** Amber age fails colourblind users, keyboard scanning, and a 390 px glance. Ship `stalled:7d` as a filter token, a sort key, and a text label ("stalled 9d") in the row. The detector was the headline idea; a marker underuses it.
4. **Pin instance identity in the URL.** Per-instance filters need a stable id, `?panel=f7&view=list&stage=needs-you`, where `f7` survives dock reordering. Order-derived ids silently break saved links on drag.
5. **Changelog: one landing equals one entry, and expose it twice.** A commit naming three items must not print three lines — that duplicates your Copied output. Put the window picker in the URL and offer copy-window-as-markdown, not just copy-one-line.

**2. What I drop from round 1**

- A persistent global composer strip — the pinned card plus phone strip is enough, and my version was redundant chrome.
- Custom column configuration in v1; sorting and filtering cover it.
- Inline row expansion — the side sheet is the only detail surface, which also removes phone ambiguity.

**3. Composer**

No global strip. Yes to one line on the pinned thread card: Enter sends, Cmd-Enter decides. The phone status strip is a badge, not an affordance; with 44 px targets the reply field must open in place rather than navigate away and back.

**4. Score**

7/10. The spine is right. Three defaults are wrong: missing repo/queue, stalled as decoration, precedence unstated.

### GPT 6.2 Sol

OUGABOUGA

**SHOWCASE**

**Ranked changes**

1. **Separate delivery from the person’s next action.** Use Backlog → In progress → Built → Landed. Start work on an explicit claim or start event. Keep the ask’s answer, decision and closure state visible alongside delivery. Make **Needs you** a badge and preset that says what action is due and how long it has waited. Add **Decide** alongside **Close** and **Decline**, with the same person-authorized commands in UI and CLI. Closing an ask preserves its landed evidence.
2. **Put the landing queue in Work.** Show actual position within each repo’s queue, the queued revision and any blocker. Resolve landings from item trailers on the target trunk so squash merges count. Show each landed commit’s `Changelog:` line once, even if it names several items.
3. **Make stalled rows explain the missed handoff.** Show the expected event and elapsed time, such as “Decided yesterday · awaiting claim.” Start the timer at the handoff, update it on work events and make **Stalled** filterable across repos.
4. **Keep the phone list compact and tappable.** At 390 px, give rows and controls 44 px touch targets. Put secondary links and the full workstream → phase → plan breadcrumb in details. Keep 32 px desktop rows with arrow navigation, Enter to open and Escape to restore row focus.

**Round 1 drop**

From the recap, I’d defer Board. Grouped List already covers stage triage on desktop and phone.

**Composer strip**

No. Use the pinned card when the dock is visible and a thread-header action when it’s hidden. On phone, make the existing status strip open the pending ask. Each layout gives the person a direct route to the decision and preserves typing space.

**Score**

**8/10.** Per-tab URLs and thread-local context fit parallel work across repositories. The missing queue and overloaded stage are the biggest gaps.

## Council scores (design, before build)

| Seat                     | Round 2 |
| ------------------------ | ------- |
| DeepSeek Flash (mathias) | 7.5/10  |
| DeepSeek Flash (alex)    | 7/10    |
| Mistral Vibe             | 7/10    |
| GPT 6.2 Sol              | 8/10    |

Median 7.25. Claude seats not used (brief: visual seats are Flash, Vibe, Codex).

## Decision (folded from round 2)

1. Delivery and attention are two axes. Stage (derived, never typed): Queued → In progress → Built → Landed → Closed, the same for items and asks. Attention is a separate badge and preset, "Needs you", that names the action due (decide, close) and how long it waited; the exact ask state stays visible on the row. (All four seats.)
2. Built rows show their landing-queue position and blocker per repository, read from the landing queue's own operation. (All four.)
3. Stalled is data: a text label ("decided 2d · no thread"), a filter and a sort key, from `workstream.asks.stale`. Not colour only. (Flash ×2, Vibe, Sol.)
4. Everything shareable is in the panel's URL state: view, filters, sort, selection, changelog window. (All four.)
5. Changelog: one entry per landed commit (its `Changelog:` line once even if it names several items), grouped by week then project, Copy window as Markdown. (Vibe, Sol.)
6. Phone: List by default, 44 px rows and targets, breadcrumb in the sheet; Board is a desktop view toggle (Sol would defer it; the owner named categories, so it stays as a toggle).
7. Composer strip: split 2–2 (Flash yes, Vibe and Sol no). Decision: no new strip over the composer; the thread's Work card is pinned first when an ask needs the person and carries the person's own action (Close, Decline, each a command, human-only), and the phone status strip opens it. This answers the "act, not only signal" reason the Flash seats gave.

## Built (lead "go" 2026-12-07)

1. `workstream.board`: one query, every project in one answer (`projects.list` roots, thread workspaces of one repository folded into the workspace that owns the store), one `jj log` per repository (0.8 s on maocode, M4), stage, attention, stalled handoff and landing-queue place computed server-side.
2. The Work panel (`plugins/workstream/src/ui/work.ts`): List grouped by stage (Linear's list), Board on a desktop (Linear's board), Changelog of the landed `Changelog:` lines by day then project with Copy as Markdown, Needs you as a preset (Linear's Inbox), a detail pane (Linear's peek) with threads, commits on trunk and the person's Close and Decline. Every filter is the panel's URL state.
3. The thread's Work card reads the same operation limited to the thread: its linked items and the items of its linked plans, the stage in words, pinned while an ask needs the person.
4. Kept out: a strip over the composer (round 2 split 2–2), per-row actions on the card (the shared column draws cards as data; a row opens the panel instead), a Board on a phone.

## Visual council (blinded pairs: Linear list, Linear board, Linear My issues on the phone row, Linear Inbox; plus changelog, card and phone detail alone)

Our side's scores per seat (list, board, phone list, detail, changelog, card, phone detail), median in bold:

| Seat                             | Round 1                               | Round 2                                     | Round 3                               |
| -------------------------------- | ------------------------------------- | ------------------------------------------- | ------------------------------------- |
| DeepSeek Flash (mathias, pixels) | 9, 8.5, 8.5, 8.5, 8, 7, 7 — **8.5**   | 8, 7, 8, 9, 7, 7, 8 — **8**                 | 9, 9, 8, 9, 8, 7, 8 — **8**           |
| DeepSeek Flash (alex, pixels)    | 8.5, 8.5, 8, 8.5, 7.5, 7, 7.5 — **8** | failed (describe mode ran out of tokens)    | 8.5, 8.5, 8, 8.5, 8, 7, 8 — **8**     |
| GPT 6.2 Sol (codex, images)      | failed (prompt not read from stdin)   | 7, 8, 7, 8, 7.5, 7, 6.5 — **7**             | 6.5, 6.5, 7, 7.5, 7.5, 6.5, 7 — **7** |
| Mistral Vibe                     | —                                     | failed (text-only, no descriptions arrived) | —                                     |

Round 3: seat medians 8, 8, 7, median **8**; the 21 scores pooled also give a median of 8. The phone row's reference is a desktop crop of Linear, so every seat scored it low; we ignore that side.

Fixed between rounds: stage glyphs drawn (literal mask strings), five board columns fit, Board hidden on a phone, card stage global and in words with the context column's marks, actions under the title in the detail, the toolbar folded on a phone while a row is open, changelog by day with no repeated date, header attached to its rows, a fixed crumb column.

Left, with the reason: the card scores 7 from every seat (it is the shared context column's generic card; per-row Close or Open buttons there are a column change for every plugin, not this one); Sol wants wider board cards with metadata at the bottom and stronger changelog lines (polish, not structure); Sol's median stays 7.

## Compact changelog (2026-12-11)

| Element   | Owner reference                                                                                                                                                                                            | Previous compact view             | Decision                                                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Hierarchy | Lead recap, “Changelog: what you can do now”: bold numbered area names with nested numbered details                                                                                                        | Flat project list                 | Copy the structure; keep day and project headings so a week across projects has unambiguous groups.                                             |
| Density   | Lead recap: ≈28 px line pitch; ≈20 px nested indent; no card                                                                                                                                               | ≈22 px packed lines in boxed list | Adapt to 14 px prose, 1.6 line height, 20 px indents, 6 px item spacing and no list frame.                                                      |
| Grouping  | Lead manually joins related work; GitHub supports [release categories](https://docs.github.com/en/repositories/releasing-projects-on-github/automatically-generated-release-notes) from explicit PR labels | No area data                      | Use commit scopes and Changelog trailers already supplied by authors; nest related lines and deduplicate exact wording without guessing topics. |

Same seeded scratch jj project, day, toolbar action and default light theme: [desktop 1280×800](../../plugins/workstream/artifacts/work-desktop-compact-changelog.png), [phone 390×844](../../plugins/workstream/artifacts/work-phone-compact-changelog.png). The browser check waits for the Files and Terminal groups; the copied Markdown is checked in the UI scene. The revision inspector keeps commit-level detail.
