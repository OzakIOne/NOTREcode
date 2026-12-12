# Panel audit, 2026-12-05 (owner round 28, items 15 and 16)

Every panel kind `ui.contributions` and the shell register, scored against the `replicate-best` red flags, then the
worst ones rebuilt by replicating the best reference for their job. Evidence: `apps/web/test/every-panel.system.test.ts`
with `NOTRECODE_SCREENSHOTS=1` (run on cachyos, every plugin on, one thread, 1280 and 390 px), the owner's own captures
(`r28-img19`, `r28-img20`), and `apps/web/test/panels-r28.system.test.ts` for the rebuilt views. Sources marked
_(recall)_ were not reopened today (golden rule 19).

## Red flags and score

The `replicate-best` red flags: **RF1** a panel that only lists raw data (ids, operation names, JSON) with no task it
helps finish; **RF2** a form that asks for an opaque id with no picker; **RF3** a panel openable where its data cannot
exist; **RF4** built without opening a reference. Score: 1 = a red flag decides what the person sees; 2 = a red flag
in part of the view; 3 = works, reads as a form or a page of text more than a tool; 4 = matches the shared panel kit
and finishes its task; 5 = a reference would not embarrass it.

## Ranked (worst first; screenshots `apps/web/artifacts/panels/<kind>-desktop.png` and `-phone.png`)

| #   | Kind                                                                                             | Score | Red flags | What the person sees                                                                                   | Outcome                                                    |
| --- | ------------------------------------------------------------------------------------------------ | ----- | --------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| 1   | `compositions.operations`                                                                        | 1     | RF1, RF4  | 900 operation ids in one flat list, `mutation · plugin · 5 contributions`, cut off at 420 px           | Rebuilt as an API reference (below)                        |
| 2   | `problems`                                                                                       | 1     | RF3       | Opens from the rail with no thread: a paragraph of instructions and a `?p.problems.threadId=` hint     | Rebuilt after VS Code's Problems; thread-scoped            |
| 3   | `elsewhere` (Running elsewhere)                                                                  | 1     | RF1, RF4  | A paragraph about what was dialled, a filter over nothing, an empty box whose recovery is a sentence   | Rebuilt after Tailscale's Machines                         |
| 4   | `plugin`                                                                                         | 1     | RF3       | Offered in the palette and the launcher with no plugin: "This panel names no plugin"                   | `PanelKind.needs`: never offered bare                      |
| 5   | `discover`                                                                                       | 1     | RF1       | A second plugin list beside Settings › Plugins, headed "no catalog in this build"                      | Owned by r28-market (agent-93): rebuilt as the marketplace |
| 6   | `policies`                                                                                       | 2     | RF2       | "Operation or agent tool" and "Call input, as JSON" text fields for its rule tester                    | Left: next round (an operation picker + a Schema form)     |
| 7   | `workspaces`                                                                                     | 2     | RF1       | Each card titled `thread-<uuid>`, the absolute path and a raw `jj status` dump                         | Left: title by thread name, status as a diff stat          |
| 8   | `server-clients.clients`                                                                         | 2     | RF1       | Each client's subscriptions as raw operation ids (`threads.watch`, `inbox.watch`…)                     | Left: name what each client watches in words               |
| 9   | `agent-browser`                                                                                  | 2     | RF1       | `thread 6bdbe8f3`, `about:blank`, an empty frame with the controls under it                            | Left                                                       |
| 10  | `side-chat`                                                                                      | 2     | RF1       | The subtitle names the thread by its UUID                                                              | Left: the thread's title                                   |
| 11  | `portals`                                                                                        | 2     | RF2       | An empty Process select and a raw port field                                                           | Left                                                       |
| 12  | `pull-request`                                                                                   | 2     | —         | One mono line of `mao config set …` and nothing else                                                   | Left: the kit's empty state with the command to copy       |
| 13  | `maocode-update`                                                                                 | 2     | —         | The raw `git rev-parse` failure first, "Reading the checkout…" under it (no checkout on the test host) | Left                                                       |
| 14  | `subscriptions`                                                                                  | 2     | —         | A thread select whose value reads "Every panel"                                                        | Left                                                       |
| 15  | `checkpoints`                                                                                    | 3     | —         | One line of text, not the kit's empty state                                                            | Left                                                       |
| 16  | `task-collab.tasks`, `agent-mail.messages`                                                       | 3     | —         | Empty boxes without a glyph or an action                                                               | Left                                                       |
| 17  | `review`, `draft`, `rail-organize`                                                               | 3     | —         | No panel header: the body starts mid-page                                                              | Left                                                       |
| 18  | `inspect`, `approval-mode`, `activity`, `processes`, `prompts`, `team`, `pair-phone`, `terminal` | 3     | —         | Work, but read as forms or prose more than tools (activity's two "hidden from you" notices dominate)   | Left                                                       |
| 19  | every other kind                                                                                 | 4     | —         | The shared panel kit: header, count, toolbar, rows or cards, the four states                           | —                                                          |

Not drawn in that session (plugin off or no data): `watchtower`, `usage`/`traces`/`threads` (they open in the left
rail, outside the crop), `problems` (taken from `r28-img19`). Usage is round-28 item 11 (another helper).

## The rebuilt four

### Problems — VS Code's Problems panel, Linear's grouped lists

1. VS Code _(recall; https://code.visualstudio.com/docs/editing/editingevolved#_errors-warnings)_: the panel's tab
   carries the total; the header has a filter box (text, globs) and a filter menu (Show Errors / Warnings / Infos,
   Show Active File Only); the body is a tree, one 22 px row per file (file icon, name, folder muted, count badge) and
   one 22 px row per problem indented under it (severity codicon, message, source and code muted, `[Ln x, Col y]`);
   Enter or a click opens the file at that position; Collapse All. The status bar's error and warning counts open it.
2. Linear _(recall)_: group headers with a count that fold their rows; empty groups disappear under a filter.

| Element          | Best at                | maocode before         | Verdict                                                                                                                   |
| ---------------- | ---------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Severity filter  | VS Code                | none                   | Copy, as three count toggles (`⊗ 3 ⚠ 1 ⓘ 0`) instead of a menu: one press                                                 |
| Text filter      | VS Code                | none                   | Copy (message and path)                                                                                                   |
| File rows        | VS Code                | path heading in a card | Copy: name, folder muted, count; folds (Linear)                                                                           |
| Problem rows     | VS Code                | `2:1 error message`    | Copy: glyph, message, `Ln, Col`; 28 px (44 on a phone)                                                                    |
| Open at position | VS Code                | none                   | Copy through `page.hostopen.open { editor, path, line }`                                                                  |
| Scope            | VS Code: the workspace | opened with no thread  | Adapt: the focused thread; the kind declares `threadId`, so it is never offered without one, and a kept tab follows focus |

Gaps left: no keyboard arrow navigation inside the tree (Tab and Enter work); no "active file only" (maocode has no
active file); a problem opens in the focused thread's workspace, so a panel pinned to another thread opens there.

### Running elsewhere — Tailscale's Machines, VS Code's Remote Explorer

1. Tailscale admin, Machines _(recall)_: one row per machine with a connected dot, name, address, OS, last seen;
   filters by status above; search.
2. VS Code Remote Explorer _(recall)_: targets grouped by kind (SSH, Containers, Tunnels), each a row with a state
   icon and an open action.

Taken: places grouped by kind (Threads, Servers, Peers, Machines, Workers, Team) with counts; a state dot (running,
idle, unreachable, unknown) and name per 44 px row, why it does not answer under it, state and runs at the end, Open on
a row with a thread; a state segment with counts (from two states on); the search; the empty cached answer offers Check
now itself. Gaps left: no address and no last-seen time per place (`runs.elsewhere` does not answer them).

### Operations — Swagger UI and Stripe's API reference

1. Swagger UI _(recall)_: one folding section per tag with its name; one bar per operation with a coloured method
   badge, the path, the summary; the bar opens in place to its parameters and responses.
2. Stripe API reference _(recall)_: resources grouped, method badge and path per endpoint, prose next to it.

Taken: one folding section per namespace with its count (folded until a filter is set); one 36 px line per operation
with its kind as a method badge (Query, Mutation, Stream), its name, its description and who implements it, `+N` when
plugins extend it; its plan opening inline as a Phase / Contribution / Placed by table; kind and Any / Extended /
Unresolved segments with counts; a search over the description. The panel's frame now fills its pane (every Frame
panel does). Gaps left: no "try it" (Swagger's Execute) — a palette operation form already does that; no deep link to
one operation.

### Plugin — VS Code's extension page

VS Code opens an extension's page from the Extensions list or a link, never from a bare command _(recall)_.
`PanelKind.needs` declares the params a view cannot open without; the palette, the launcher and the rail `+` never
offer such a kind bare, and `page.panel.open` without the param refuses and names it.

## Discover

r28-market (agent-93) rewrote the Discover entry point as the marketplace (search, categories, cards, plugin pages with
screenshots); Settings › Plugins stays the installed list. This audit's redirect was dropped so the two do not fight
over one island.

## Screenshots looked at

Before: the 61 kinds above on cachyos (`apps/web/artifacts/panels/*`), `r28-img19`, `r28-img20`. After:
`apps/web/artifacts/panels-r28/{operations,elsewhere,elsewhere-before-check,problems-unbound,problems-bound}-{desktop,phone}.png`,
`apps/web/artifacts/{desktop,phone}-problems-0{1,2}-*.png`.

## Round 29 re-score (part B)

Owner round 29 rebuilt seven panels: Clients, Landing queue and Workspaces (part A, another helper) and Watchtower,
Runs, Processes and Subscriptions (part B, `panels-r29b-2026-12-05.md`). Scores after part B, from that work's seeded
scenes for the four it rebuilt and from this audit's evidence for the rest (re-read in source on 2026-12-05 for
policies, portals and side-chat; not re-photographed, so a score that moved since without a picture is marked ⚠):

| Kind                                                                                | Before | After | Note                                                                                      |
| ----------------------------------------------------------------------------------- | ------ | ----- | ----------------------------------------------------------------------------------------- |
| `watchtower`                                                                        | 1      | 4     | Feed first, attention strip, sources folded; gaps: release notes, seen cursor             |
| `runs`                                                                              | 2      | 4     | Named by thread, error line, state filter, stuck flag; gap: ⋯ menu                        |
| `processes`                                                                         | 3      | 4     | Named for people, owner thread, port link, finished folded; gap: phone menu               |
| `subscriptions`                                                                     | 2      | 4     | Searchable picker, no empty boxes; gap: add a subscription (needs `threads.subscribe`)    |
| `policies`                                                                          | 2      | 2     | RF2: "Operation or agent tool" and "Call input, as JSON" fields still (`policies.ts:333`) |
| `portals`                                                                           | 2      | 2     | RF2: a process select and a raw port field                                                |
| `agent-browser`                                                                     | 2      | 2     | RF1: `thread <id>`, `about:blank`, the controls under an empty frame                      |
| `maocode-update`                                                                    | 2      | 2     | The raw `git rev-parse` failure leads the panel                                           |
| `pull-request`                                                                      | 2      | 2     | One `mao config set …` line and nothing else                                              |
| `side-chat`                                                                         | 2      | 3 ⚠   | No UUID subtitle found in source any more; not re-photographed                            |
| `checkpoints`, `task-collab.tasks`, `agent-mail.messages`                           | 3      | 3     | Empty states without the kit's glyph and action                                           |
| `review`, `draft`, `rail-organize`                                                  | 3      | 3     | No panel header                                                                           |
| `inspect`, `approval-mode`, `activity`, `prompts`, `team`, `pair-phone`, `terminal` | 3      | 3     | Work, read as forms or prose more than tools                                              |

### The next four

Ranked by red flag first (a person cannot finish the task without knowing an id), then by how often the panel is
opened:

1. **`policies`** — RF2. Replicate VS Code's keybinding / settings search and Linear's filter builder: an operation
   picker searched by name and description (the palette's own rows), then the operation's Schema as a form, never a
   JSON box; the verdict as a row with the rule that decided it.
2. **`portals`** — RF2. Replicate ngrok's and Tailscale Funnel's dashboards and VS Code's Ports view: the thread's
   listening ports detected and listed (from `processes.list` ports), one Share per port, the public URL with Copy,
   expiry as a chip; no free-text port.
3. **`agent-browser`** — RF1. Replicate Playwright's trace viewer and Browserbase's session view: the thread's title,
   the page's title and URL as a tab strip, the last screenshot filling the frame, the actions as a timeline beside
   it; an empty session says which agent tool opens one.
4. **`maocode-update`** — error-first. Replicate VS Code's and Raycast's update panes: the installed version and
   channel first, "Up to date" or the update with its changelog lines and one Update button; a checkout the panel
   cannot read is one line with the command that fixes it, under that.

Quick win outside the four: `pull-request`'s one mono line becomes the kit's empty state with the command to copy.

## Re-score after the next three (2026-12-06)

Portals, Thread browser and Update maocode were rebuilt (`panels-n8-2026-12-06.md`), each from seeded sandbox scenes
photographed at 1280 and 390 (`apps/web/artifacts/scene-{portals,agent-browser,plugin-manager-update}-*`):

| Kind             | Before | After | Note                                                                                                    |
| ---------------- | ------ | ----- | ------------------------------------------------------------------------------------------------------- |
| `portals`        | 2      | 4     | Listening ports with Share, port field only on request, ended folded; gap: no OS-level port detection   |
| `agent-browser`  | 2      | 4     | Thread title, page as a window, blank/off/closed empty states; gaps: no action timeline, opens Chromium |
| `maocode-update` | 2      | 4     | Version first, non-checkout answers `unavailable`, unreadable is one line with Retry; gap: two cards    |
| `side-chat`      | 2      | 3 ⚠   | Unchanged: its scenes are not wired into the viewer, so still not re-photographed                       |

Next: `policies` (RF2, unchanged), `side-chat` (wire its scenes, then judge), the threads panel, `pull-request`'s one
mono line.
