# Panel sweep, 2026-12-06 (owner round 34, item 11)

Every view the web app can show, looked at in its current pictures at 1280 and 390 px, scored and ranked, so bad
panels are fixed in one pass instead of being reported one by one.

## Sources

1. **Scene captures** (`apps/web/artifacts/scene-*-{1280,390}-dark.png`): regenerated with
   `NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run apps/web/test/scene-captures.system.test.ts` on 2026-12-06 (16 plugins, 111
   scenes; the populated and phone scenes of each were looked at).
2. **Generated captures** (`apps/web/artifacts/generated/*-{desktop,phone}.png`): regenerated with
   `NOTRECODE_SCREENSHOTS=1 node --run proofs:generate -- --only web` on a scratch instance with the scripted model (45
   panel kinds and Settings sections, live-like: one scripted thread, no seeded data beyond it).
3. **Feature captures** for the views neither runner reaches (Team, Inspect, Discover, Backlog, Usage): their own
   system tests' pictures (`team-*`, `poc-2026-12-05/inspect/*`, `plugin-manager*`, `backlog-*`, `usage*`), Team and Inspect
   retaken today.

Scores are out of 10: 9–10 replicates the best reference, 7–8 sound with small gaps, 5–6 usable but reads as a
developer tool (raw ids, prose walls, button rows), 3–4 broken at one size or misleading, 1–2 does not work.

## Ranking (worst first)

| #   | View                                                                              | Score | What is wrong                                                                                                                                                                      | Status                                                    |
| --- | --------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 1   | Inspect                                                                           | 2 → 7 | Alt+click and the picker did nothing on 132 of 144 sampled points: a pick resolved only inside a slot item, and panel bodies are none. Details live in a dock tab only.            | Fixed: picks anywhere, popover + Open in panel            |
| 2   | Team                                                                              | 3 → 7 | Pill buttons everywhere, three level buttons per row that never said which level is on, the team name tiny, every section a card, the join box always large.                       | Rebuilt                                                   |
| 3   | Review (thread, no workspace)                                                     | 3 → 7 | One unstyled line of text flush against the pane edge, a raw CLI command in backticks, no empty-state shape.                                                                       | Fixed: panel empty state                                  |
| 4   | Terminal (not the owner)                                                          | 3 → 7 | Same: a lowercase raw sentence with backticks and no padding, no empty-state shape, no way forward from the page.                                                                  | Fixed: panel error + recovery                             |
| 5   | What's new (phone)                                                                | 3     | The phone capture draws an empty body under the tab bar; the desktop draws the empty state.                                                                                        | Open: a generated-capture question, re-checked 2026-12-06 |
| 6   | Reviews scene (1280)                                                              | 3 → — | In the scene viewer at 1280 the change set collapses into a one-word-wide column (file path wraps per letter); the phone scene is fine.                                            | The viewer's, not the panel's: caption over frame         |
| 7   | Settings › Harnesses                                                              | 3 → 7 | Opens on a red error ("no grant on this machine covers web-dev (missing)…") with a raw CLI command, before the person did anything.                                                | Rebuilt: refused read is an empty state + Copy            |
| 8   | Health                                                                            | 4 → 7 | No title; operation ids (`usage.record`, `inbox.observer`) as row titles; backticks raw in hints; three buttons per row plus Re-check all and Run doctor floating.                 | Rebuilt: issue stream + checks list                       |
| 9   | Budgets                                                                           | 4 → 7 | No title; ids as names (`daily-tokens`); `costMicros` as a metric label; `$5.2000 of $5.0000`; the create form's free-text Id; the phone form overflows the right edge.            | Rebuilt: GitHub's budgets page                            |
| 10  | Side chat                                                                         | 4     | Shows the raw thread UUID ("Reads this thread's transcript · db25fc25-…"); on a phone a floating "Back to thread" sits mid-page.                                                   | Open                                                      |
| 11  | VCS graph (no thread)                                                             | 4     | Fetch, Push, Undo and the toolbar stay live with nothing focused; the phone toolbar wraps into two rows of buttons.                                                                | Open                                                      |
| 12  | Update maocode (rebuilt since ⚠ not re-scored), Settings › Fork                   | 4     | "Reading the maocode checkout…" never resolves on a scratch home: no answer, no error, no next step.                                                                               | Open                                                      |
| 13  | Activity (live)                                                                   | 5     | Two prose walls ("Decision activity is hidden from you. Kind decision entries name…") with backticks above three rows; the scene version is a 7.                                   | Open                                                      |
| 14  | Checkpoints                                                                       | 5     | `seq 21` as a title; a red outlined "Rewind to here" on every row is the loudest thing on the page.                                                                                | Open                                                      |
| 15  | Portals (rebuilt since, `panels-n8-2026-12-06.md`, ⚠ not re-scored)               | 5     | "closed" said twice per row; an empty Process select; the open form is a cramped row of four fields.                                                                               | Open                                                      |
| 16  | Subscriptions (thread notify)                                                     | 5     | Turns / Questions / Goals as accent-outlined pill toggles; an empty thread select; Mute and Stop on every row.                                                                     | Open                                                      |
| 17  | Operations                                                                        | 5     | A raw namespace list (645 operations, `agentPresets`, `catchUp`) with no task it helps finish.                                                                                     | Open                                                      |
| 18  | Running elsewhere                                                                 | 5     | "Check now" twice (header and empty state).                                                                                                                                        | Open                                                      |
| 19  | Settings sections (Accounts, Improve, Triggers, WebMCP, Sessions, Profile)        | 5     | One renderer, one problem: plugin descriptions are developer prose ("Load the X plugin…(sessions.*)"), raw option names (`probeDeadlineMs`, "millis"), operation ids in backticks. | Open                                                      |
| 20  | Packs                                                                             | 6     | `builtin · no version · not applied` metadata line; Preview and Install on every card.                                                                                             | Open                                                      |
| 21  | Processes                                                                         | 6     | Stop (red outline), Restart and Logs on every row; the start form is always open below.                                                                                            | Open                                                      |
| 22  | Goals, Invites, Pair a phone, Preview                                             | 6     | Sound empty states; Goals shows a raw CLI line, Invites' header says "Invites" while its tab says "Invite people to this thread".                                                  | Open                                                      |
| 23  | Evals                                                                             | 6     | Task ids as titles, full model routes in every row.                                                                                                                                | Open                                                      |
| 24  | Agent toolkit, Deliverables, Compositions                                         | 6     | Usable; long descriptions truncated mid-word in a table, a "newest files of the whole installation" note above one row.                                                            | Open                                                      |
| 25  | Secrets                                                                           | 6     | Sound; a raw `did:key:z6Mk…` in the request.                                                                                                                                       | Open                                                      |
| 26  | Notifications (inbox)                                                             | 7     | Good; backticks raw in a run's hint, titles indented by an unread gutter that is empty.                                                                                            | Open                                                      |
| 27  | Agents, Clients, Subagents, Reviews, Annotations, Access requests, Agent messages | 7     | Sound list and empty states.                                                                                                                                                       | —                                                         |
| 28  | Runs, Watchtower, Skills                                                          | 7     | Good density; Skills' phone scene is a zoomed crop of a small island.                                                                                                              | —                                                         |
| 29  | Activity (scene), Backlog, Launcher                                               | 8     | Replicate their references (Linear board, Raycast root search).                                                                                                                    | —                                                         |

### Re-check, 2026-12-06 (afternoon)

Against the current captures (`node --run captures:check` clean), the views rebuilt since the ranking (Team, Inspect,
Review, Terminal, Portals, Agent browser, Update maocode, Traces, the Settings editors, Discover) are out of the ranking's head; those this pass did not re-photograph keep their old score marked ⚠. The Reviews
scene's 3 was the scene viewer laying the caption beside the frame (`apps/web/sandbox/styles.ts`, fixed), and What's new
on a phone is the generated capture's empty body, so the next three views rebuilt were Harnesses, Health and Budgets
(`panels-b14-2026-12-06.md`, scenes `ai-accounts-*-harnesses`, `health-*`, `budgets-*`). Next worst still standing:
Side chat, VCS graph (no thread), Settings › Fork (4), then Activity (live) and Checkpoints (5).

## Patterns behind the low scores

1. **Raw text where an empty state belongs** (Review, Terminal, Update maocode, Fork): a plain `p` with a backticked
   command. `PanelParts.empty` with one action exists; these views do not use it.
2. **Ids as titles** (Health, Budgets, Checkpoints, Evals, Operations): the operation or record id is the row's name.
   The row should say what it is in words and keep the id in mono on the second line, as Runs does.
3. **A button row per item** (Health, Processes, Subscriptions, Checkpoints, Packs): every row repeats its actions.
   Linear and GitHub keep one primary per page and put row actions behind a hover or a `…` menu.
4. **Backticks rendered literally** in hints (Inbox, Health, Activity, Review, Terminal): the shared Markdown renderer
   would draw them as code.
5. **Reads that never settle** (Update maocode, Fork): a loading line with no timeout, error or next step.

## Keeping the pictures current

`node --run captures:check` (and the unit-suite test `tooling/capture-freshness/test/freshness.test.ts`) fails when a
plugin's UI files changed since its scene or generated captures were taken, and names the command that retakes them.
The capture runners write the stamps (`apps/web/artifacts/capture-stamps.json`, content hashes of each plugin's
`src/ui/**`, `ui/**` and `src/ui-metadata.ts`), so a refresh is one command and a checkout never fakes freshness. Shared kit
and token changes are not inputs: they would mark every picture stale at once; the scene matrix covers them.

Views neither runner reaches (Team, Inspect, Discover, Backlog, Usage, a panel whose params need more than a thread)
keep their pictures in their own system tests; widening proofs:generate to seed those views is the next step.

Known gap: two proofs:generate runs a minute apart rewrite about 55 of 90 generated PNGs (relative times, run
ids, counts of earlier sessions), above the writer's 0.1 % threshold. A retake therefore keeps only the pictures of the
plugins whose UI changed and restores the rest; freezing the scratch clock and ids in proofs:generate is the fix.
