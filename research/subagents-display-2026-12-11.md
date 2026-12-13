# How should a thread show the subagents its turns started, running and finished, and let you follow one?

Owner, 2026-12-11: "seems like i cant see subagents at all?? ongoing/finished etc", then: not "just like dshfiles";
look at dshfiles, t3code, Claude Code's desktop app, Cursor background agents, and note where each puts them.

What notrecode shows today (main, batch `l-subagents-r4`): under each turn, a list of the subagents it started
(notrecode delegations and Claude Code `Agent` calls) with a state glyph, the task, a duration and the outcome; a
"N subagents ↗" link on the composer's Working line. A Claude Code subagent had no live step, nothing to open and,
when it ran in the background on a warm session, could read **Failed** after it succeeded (fixed by `l-x1-wake-answer`).

## References (real pictures)

| Product                            | Where the subagents are                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Picture                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| dshfiles (DSH)                     | 1. a card **docked above the composer** per running child: name, current step in words, model, elapsed, Open thread; opened, "Running a command · tool calls so far: 1", Open beside, Stop subagent. 2. child threads **nested under the parent in the sidebar**. 3. "1 subagent ⌄" in the thread header. 4. the turn's run fold counts background jobs ("3 background jobs · 1 failed · 1 running · 1 done · longest 3m 35s").                                                                      | `dshfiles-dock-and-sidebar.png`, `dshfiles-run-folds.webp`             |
| Claude Code (agent view, terminal) | One list of all sessions **grouped by state** ("Needs input", "Working", "Completed") under a count line "1 awaiting input · 1 working · 2 completed"; one line each: name, what it does now or its result, age. Enter opens, space replies. Ctrl+O is the transcript mode. Source: [agent view docs](https://code.claude.com/docs/en/agent-view).                                                                                                                                                   | `claude-code-agent-view.png`                                           |
| Cursor background agents           | A **list in the side bar** (spinner or check, title, "Just now"); one opens as an editor **tab** (task, changes) while the **right panel streams its transcript** ("Read …", "Planning next moves", "Generating… Stop") with its own follow-up input. Source: [madewithlove, 2025-06](https://madewithlove.com/blog/using-cursor-background-agents/).                                                                                                                                                | `cursor-background-agent-live.png`, `cursor-background-agent-done.png` |
| Codex app                          | Subagents as **child rows under the parent thread in the sidebar**: spinner, task, the agent's colored name, elapsed. Source: [deepakness, 2026-03](https://deepakness.com/raw/codex-subagents/).                                                                                                                                                                                                                                                                                                    | `codex-app-subagents-sidebar.webp`                                     |
| t3code                             | A **subagent card in the conversation**, and "Agents" in the thread; pressing one opens its timeline as a **tab in the right panel** (Cmd-click: main view). A provider-native subagent (Claude's own) opens **read-only**: its composer is replaced by a bar "Runs on its own · Open parent". Source: `~/.references/t3code/docs/user/subagents.md`, `apps/web/src/components/chat/ProviderSubagentBar.tsx`; the picture shows the right-panel surface, not a subagent (none in their docs images). | `t3code-right-panel.webp`                                              |

## Neutral ask (ask-rephrased, round 1)

The need was described without our names or screens (prompt kept beside the answers). Answers verbatim:
flash-mathias, flash-alex,
Sol: see below.

Both Flash seats, independently:

1. **Inline anchor under the step that started them** (Claude Code's Task fold): a summary line, rows expand. We have it.
2. **A persistent dock above the composer** that survives scrolling and coming back (dshfiles' card, Flash's
   "picture-in-picture" strip): the running one's last event and elapsed time, expanding to its view.
3. **Open in a side panel / phone full-screen sheet without losing the thread's place** (Cursor, Slack, t3code); an
   event-only helper opens to a timeline of start → tool call → answer → text → result, auto-following the tail and
   pausing when the reader scrolls up ("N new events").
4. A finished background one: the row and the dock flip to done with a one-line result and an unread mark; never steal
   focus.
5. Row: state glyph, name, current step, elapsed; 44 px on a phone. GitHub Actions' job list for the anatomy.

## Element → best → notrecode today → verdict

| Element                                                      | Best                                     | notrecode today                                                | Verdict                                                                                                     |
| ------------------------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Under the turn that started them                             | Claude Code Task fold, dshfiles run fold | ✓ turn list                                                    | keep                                                                                                        |
| Count line, needs-you first                                  | Claude Code agent view                   | ✓ "3 subagents · 1 failed · 1 running · 1 succeeded"           | keep                                                                                                        |
| Rows grouped by state                                        | Claude Code agent view                   | ✗ start order with a bar (round 1: 7.5)                        | **adopt**: Failed, Running, Succeeded headings                                                              |
| Running row says what it does now                            | Claude Code agent view, dshfiles dock    | ✓ notrecode delegations; ✗ Claude Code subagents               | **build** (data: `agent.subagent` parts → `current`)                                                        |
| Open one, read its work, follow live                         | Cursor right panel, t3code side tab      | ✓ notrecode delegations (Open thread); ✗ Claude Code subagents | **build**: its steps in the opened row, live; side-panel view later                                         |
| Read-only bar instead of a composer for a CLI-owned subagent | t3code                                   | n/a (no view)                                                  | adapt with the side view                                                                                    |
| Persistent strip above the composer with the live step       | dshfiles dock, Flash PiP                 | "3 subagents ↗" link only                                      | **adapt**: name the running one and its step on the dock line                                               |
| Background one finished after its turn: its result           | Cursor, Codex                            | ✗ could read Failed                                            | **fixed** (`l-x1-wake-answer`)                                                                              |
| Nested child rows in the thread sidebar                      | Codex, dshfiles                          | ✗                                                              | skip for now: notrecode delegations already show as threads; CLI subagents have no thread                   |
| Steer a running subagent                                     | Cursor follow-up input                   | notrecode delegation: its thread's composer                    | skip for CLI subagents: Claude Code takes no message for a subagent (t3code also says "message the parent") |

## Pick

1. Keep the turn list as the anchor; a Claude Code subagent row now says its live step ("Running · Run sleep 20; echo
   counted") and, opened, lists its own steps (what it wrote, each tool call with its state), newest last, following
   live; a finished one shows its answer under them once.
2. Next slice (after the council): the composer dock line names the running subagent and its step instead of a bare
   count, and "Open beside" opens the same steps as a right-panel view with t3code's read-only bar.

## Visual council

One scratch fixture for both rounds' notrecode side: a Claude Code turn replaying `three-subagents.ndjson` (beside this file) through the fake CLI,
held mid-turn in stages (`FAKE_CLAUDE_HOLD_AFTER=13,26,28` with `FAKE_CLAUDE_GATE`), so one subagent finished, one
failed and one still runs, with real durations. Light theme, 1280 and 390 px. References: Cursor's background agent
panel (desktop) and Claude Code's agent view (list). Seats: DeepSeek 4.1 Flash ×2 (pixels) and Opus 5.5.

| Round                                                       | notrecode desktop | notrecode phone | Median (notrecode) | Answers                 |
| ----------------------------------------------------------- | ----------------- | --------------- | ------------------ | ----------------------- |
| 1 (one subagent, start order)                               | 8, 8              | 7, 7            | 7.5                | `council-r1-flash-*.md` |
| 2 (grouped by state, CLI failure words, no repeated answer) | 9, 9, 8.5         | 9, 8, 8         | **8.5**            | `council-r2-*.md`       |

Round 2 captures: `notrecode-r2-open-1280.png`, `notrecode-r2-list-390.png`, `notrecode-r2-open-390.png`,
`notrecode-r2-list-1280.png`. Follow-ups the seats named, not blockers: a one-line task title on a phone (whole once
opened), Show its call as a quiet link rather than the only bordered button.

## What none of them do that notrecode needs

Two kinds of subagent in one list (a full thread vs. a CLI's event stream) with the same row and the same verbs, each
verb present only where the engine allows it (Stop and Retry for delegations; "ask the turn again" for a CLI one).

## Later the same day: compact rows, and where subagents show while they run

Owner, 2026-12-11: the "2 subagents · 2 succeeded" card stays under the Working line for the rest of a long turn; the
rows are two lines each and read the prompt, not the name; subagents should sit in the thread list under their parent
(dshfiles) and in the floating cards above the composer (t3code, Claude Code); dshfiles' compact Live work rows (model,
open in a new tab) are the reference, our opened row is kept.

### References studied

1. **dshfiles Live work dock** (`~/dev/dshfiles/plugins/@dshfiles/thread-sidebar/src/subagent-provenance/subagent-preview-dock.tsx`):
   working children only, one bordered row each, 32 px (44 px on touch): chevron, status ring, name (medium), current step
   muted and flexible, a fixed 9 rem model column (mark + name), a fixed clock column, a fixed action column whose ↗
   opens the child's thread (words on hover). More than three rows fold into one "N subagents" row. A narrow pane makes
   the row two lines: name, then mark · model · clock · step. Finished children leave the dock.
2. **dshfiles thread list children** (owner screenshots): under a running parent, its children with ring, name, model
   mark and model; "N more…" and "Show less · N finished".
3. **t3code** (`~/.references/t3code/apps/web/src/components/sidebar/SidebarThreadRow.tsx`, `chat/ProviderSubagentBar.tsx`):
   a provider's own subagents are threads with `lineage.relationshipToParent = "subagent"`; the parent row carries a
   "N subagents running" badge from `pendingBackgroundTasks`; a subagent opens as a right-panel tab with a read-only bar
   naming its model.

### Element → best reference → notrecode before → verdict

| Element                              | Best reference            | notrecode before                                | Verdict                                                       |
| ------------------------------------ | ------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| Row shape                            | dshfiles dock row         | two lines: prompt as title, slug tag, outcome   | **copied**: one line, name then step/outcome, phone two lines |
| Model column                         | dshfiles (`RouteModel`)   | none                                            | **copied**: `TurnChild.model`, mark + name in a 9 rem column  |
| Open in a new tab                    | dshfiles ↗ action column  | only inside the opened row                      | **copied**: a ↗ per row (thread, or the CLI's call)           |
| Opened detail                        | ours (owner keeps it)     | task, closing message, Open thread, Stop, Retry | **kept**, task now leads it                                   |
| Settled list under the running turn  | dshfiles: leaves the dock | stayed with every row until the turn ended      | **copied**: drops once all succeeded; a failure keeps it      |
| Settled list under the finished turn | —                         | open                                            | **adapted**: folded to its summary when all succeeded         |
| Running rows in the composer stack   | dshfiles dock, t3code     | a "3 subagents ↗" link (delegations only)       | **proposed**, needs the seam below                            |
| Children in the thread list          | dshfiles, t3code badge    | notrecode delegations only, under a chevron     | **proposed**, needs the seam below                            |

### Data seams found

1. A CLI agent's own subagents (Claude Code `Agent`/`Task` calls) are known to the server only as the parent thread's
   tool rows; `delegation.turnChildren` reads them per turn (`plugins/delegation/src/turn-children.ts`). They are not
   threads and not in `delegation.activity`, so neither the thread list nor the composer dock can list them today.
2. The thread panel's regions hand their items `threadId`, `agent` and `reader`, not the running turn
   (`apps/web/src/web/shell/shell-view.ts`), so a dock item cannot ask `delegation.turnChildren` for the running turn.
3. Smallest seams, proposed: (a) a `delegation.liveChildren { threads: [...] }` query answering, per thread, the running
   children of its newest turn (delegations and CLI calls alike, with model), which the thread list and the dock both
   read; (b) or `runId` in the thread regions' input while a turn runs. (a) serves both places with one read.
