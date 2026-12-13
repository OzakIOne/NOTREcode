# Beyond the watchtower: ideas from software nobody benchmarks a harness against (2026-12-05)

Question (owner round 20, item 5): which software that is **not** on the watchtower list
([plugins/watchtower](../plugins/watchtower/README.md)), not in [plans/15-inspiration.md](../plans/15-inspiration.md)
or [COMPARISON.md](../COMPARISON.md), and not a mainstream UX darling (Linear, Figma, Notion, Raycast, Arc…) has an
idea worth stealing for a plugin-first multi-agent harness?

Method. Candidates came from live programming, notebooks, durable-execution dashboards, automation tools,
observability, game-engine inspectors, music software and CI. Each source below was fetched on 2026-12-05 and the cited
claim was found in the page text; fetched pages were treated as data. `web_search` was unavailable in this session
(its API key alias did not resolve), so sources are the products' own documentation, fetched directly. Candidates whose
docs could not be confirmed are listed at the end and make no claim.

Ranking. Leverage for NOTREcode (how many plugins and surfaces one idea improves) × gap (how far notrecode is today) ÷ cost.
"notrecode today" names only what this checkout's READMEs show; `⚠` marks a guess to check before planning.

## Top 8

### 1. Contextual views per value, not per screen — Glamorous Toolkit (moldable development)

What they do. Glamorous Toolkit argues "there is no single representation of anything in a software system": every
object carries many small views, and "tools should come to where you are, instead of you invoking them explicitly…
tools are associated to the contexts in which they are relevant and they activate only when you interact with that
context". Its built-in agent harness passes "live objects into the conversation and get structured objects back, each
with contextual views", and it ships over 6000 such micro-tools ([gtoolkit.com](https://gtoolkit.com/)).

Steal. A `views` contribution keyed by an operation's **output Schema** (or a Schema annotation), not by a page: any
plugin can register "render a `RunTimeline` as a swimlane", "render a `Diff` as a stat bar", "render a `CostReport` as a
sparkline". Every place a value appears (op result in the palette, tool result in a transcript, an inspector panel, the
TUI, an MCP resource) picks the views registered for its Schema, with the raw JSON view always last. Agents get the same
views as text renderers, so an agent's tool result and a person's panel are one artifact.

Why first. It is golden rule 1 (every region is a slot) pushed down from regions to values, and golden rule 12 (thin
view over operation results) made generic: one contribution kind covers web, TUI and agent output. notrecode today: views
are panels and parts per feature; no Schema-keyed value-view registry `⚠`.

### 2. Rerun from a step with edited input, and pinned outputs while developing — Inngest + n8n

What they do. Inngest: "A rerun from a selected step restores saved outputs from earlier steps, then runs the selected
step and later steps again. Some steps let you replace JSON-serializable input before rerunning"
([rerun a run](https://www.inngest.com/docs/platform-and-operations/rerun-a-run)); bulk replay is named after the
incident and filtered by function, time range and status
([replay in bulk](https://www.inngest.com/docs/platform-and-operations/replay-runs-in-bulk)). n8n: "Data pinning means
saving the output data of a node and using the saved data instead of fetching fresh data in future workflow executions",
pinned data is editable, copyable from a past execution, flagged with a "This data is pinned" banner, and "isn't
available for production workflow executions" ([pin and mock data](https://docs.n8n.io/build/work-with-data/pin-and-mock-data.md)).

Steal. (a) `runs.fork { runId, fromStep, replaceInput? }`: a new run pinned to the same plan that reuses committed
activities before `fromStep` and runs the rest, optionally with an edited step input; the original run stays intact.
(b) `pins`: a development-only `around` contribution that returns a saved output for a named operation or tool call
(a provider response, a webhook, an expensive `shell.run`), shown with a visible "pinned" marker in every surface and
refused in a production profile. For agent work this is the cheapest way to iterate on a prompt or plugin without
re-paying tokens or hitting live systems.

notrecode today: `runs.retry` replays a failed run, `runs.skip` replaces one pending activity, and `runs.replay` exists
([plugins/runs](../plugins/runs/README.md)); a fork-from-step with edited input and dev-only pinned outputs are not
listed there.

### 3. "What changed this, and why" from the changed thing — Home Assistant activity and traces

What they do. An entity's Activity entry says what caused a change ("By automation:", "By" a person, "Via" an
integration) with **View trace** to the run that did it; an Action history lists everything performed in a date range;
**Related** lists every automation that uses the entity; when nothing was recorded the UI says "No cause was recorded"
and gives the next checks ([troubleshooting](https://www.home-assistant.io/docs/automation/troubleshooting/)). Traces
show the path through triggers, conditions and actions with "Changed variables" per step and the config as it was at run
time; triggers that noticed a change but did not start the automation keep separate **"Did not trigger"** traces
([testing automations](https://www.home-assistant.io/docs/automation/testing/)). In the editor each condition shows live
whether it passes now, and any single condition or action can be tested alone.

Steal. (a) Cause links on every user-visible state (a file, a jj bookmark, a setting, a plugin generation, a thread
status): "changed by run X / agent Y / person Z via operation W", one click to its trace, and an honest "no cause
recorded" with next steps. (b) Near-miss records for triggers, guards and schedules: "evaluated, did not fire, because
condition C was false", kept apart from real runs so they never evict them. (c) A live pass/fail dot on each guard in
the plugin and policy views, computed for the current context. notrecode today: `explain`, the `DecisionLog` ring and
traces exist; cause attribution from the _changed object_ back to the run, and near-miss trigger records, are not
described `⚠`.

### 4. Argument menus generated per command, remembered — Magit's Transient

What they do. Transient separates a **prefix** (opens the menu), **infix** commands (set arguments and switches shown in
the menu) and **suffix** commands (act with those arguments); values can be saved per prefix and groups are declared
data ([Transient manual 0.13.8](https://docs.magit.vc/transient/); [Magit](https://magit.vc/) is its origin).

Steal. Every exposed operation already has a Schema that generates CLI flags. Generate the same thing for web and TUI:
a palette row opens a transient-style panel whose infixes are the op's optional fields (with their current saved
values), and whose suffixes are the op and its siblings in the same group. Saved infix values become a per-project
preset, exportable like any config (golden rule 5). This makes "every op is on every channel" (golden rule 3) usable
from a keyboard without forms. notrecode today: palette actions exist; argument menus with remembered infixes `⚠`.

### 5. Failures grouped into issues, with breadcrumbs and a suspect revision — Sentry

What they do. Events are grouped into issues by fingerprint; fingerprint rules regroup by error type or value, e.g. all
`DatabaseUnavailable`/`ConnectionError` become one `system-down` issue
([fingerprint rules](https://docs.sentry.io/concepts/data-management/event-grouping/fingerprint-rules/)). Breadcrumbs
show the trail of events before an error ([breadcrumbs](https://docs.sentry.io/product/issues/issue-details/breadcrumbs/)).
Suspect commits name the commit likely to have introduced an issue, and "if an issue has not been assigned and a suspect
commit is found, Sentry assigns it to the commit author"
([suspect commits](https://docs.sentry.io/product/issues/suspect-commits/)).

Steal. A `failures` view over operation failures and failed runs: fingerprint by `(op id, error tag, plugin content
hash)` with rule contributions to regroup; breadcrumbs are the last N spans of the same correlation id; the suspect is
the plugin version hash or jj revision that first produced the fingerprint, and the owner is that revision's or plugin's
owner (golden rule 13). It gives self-improve and the steward one deduplicated queue instead of raw traces. notrecode
today: [plugins/self-improve](../plugins/self-improve/README.md) records friction signals; grouping by fingerprint with
a suspect revision `⚠`.

### 6. "What is different about the bad ones" — Honeycomb BubbleUp

What they do. BubbleUp highlights unusual events, isolates "the dimensions that explain them" by comparing a selection
against the baseline, and advises a narrow time range to cut unrelated variation
([identify outliers](https://docs.honeycomb.io/investigate/analyze/identify-outliers/)).

Steal. Select slow, expensive or failed runs (by brushing a cost or duration chart) and get a ranked list of attributes
that differ from the rest: model, account, host, plugin generation hash, skill set, prompt fingerprint, tool count,
compaction count. It turns evals and traces into answers ("80 % of failed runs used plugin X generation 7") without
writing a query, and it is a pure query operation over spans notrecode already stores. notrecode today: traces and evals
exist; attribute-diff against a baseline `⚠`.

### 7. Build the handler from the request that had none — Darklang trace-driven development

What they do. Darklang's documented workflow records incoming requests as traces, shows live values from a selected
trace inside the code, and offers play buttons and a "Replay Entire Trace" button
([trace-driven development](https://docs.darklang.com/discussion/trace-driven-development)).

Steal. When a call has no implementation (an unknown operation id, a tool an agent asked for that no plugin offers, a
webhook with no trigger, a seam a plugin author wished existed), record it as a trace and offer "scaffold a contribution
from this call": a plugin skeleton whose Schema is inferred from the recorded input and whose first test replays it.
This turns the did-you-mean dead end (golden rule 11) into a plugin-authoring entry point, and it gives agents a
grounded way to extend notrecode. notrecode today: did-you-mean for unknown commands and operations; recording the unmet
call as a scaffold seed `⚠`.

### 8. Launch parallel takes in a grid, then record the keepers into one line — Ableton Live

What they do. Session View lets you launch clips in any order outside a fixed timeline, scenes launch a whole row, and
"Recording Sessions into the Arrangement" commits what was played into the linear timeline
([Session View](https://www.ableton.com/en/manual/session-view/)). Follow Actions decide "what happens to" other clips
after one plays, in order or at random ([launching clips](https://www.ableton.com/en/manual/launching-clips/)).

Steal. A session grid for multi-agent work: rows are tasks, columns are agents/models/presets, each cell a run you can
launch, stop or relaunch; a scene launches a whole row (best-of-N across columns); a follow action says what happens
after a cell finishes (review it, launch the next row, stop the siblings). "Record into arrangement" squashes the chosen
cell of each row into the linear jj history. notrecode today: [plugins/best-of](../plugins/best-of/README.md) and
workflows exist; a launch grid with follow actions and a commit-the-takes step `⚠`.

## Also worth taking (ranked 9–20)

| #   | Source                                                                                                                                                                                                       | Idea                                                                                                                 | Steal for NOTREcode                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9   | Buildkite [block step](https://buildkite.com/docs/pipelines/configure/step-types/block-step), [dynamic pipelines](https://buildkite.com/docs/pipelines/configure/dynamic-pipelines)                          | A block step pauses for a person and collects typed fields into build metadata; a running step uploads more steps    | `awaitApproval` with a Schema form whose answers feed later steps; a run step that appends steps to its own pinned plan, journaled                                                       |
| 10  | marimo [running cells](https://docs.marimo.io/guides/reactivity/)                                                                                                                                            | Dependents rerun on change, or a lazy runtime marks them stale instead                                               | When an input changes (a plan, a skill, a config), mark derived artifacts (reviews, summaries, evals) stale with the cause, rerun on demand                                              |
| 11  | Unison [the big idea](https://www.unison-lang.org/docs/the-big-idea/)                                                                                                                                        | Definitions identified by hash of their syntax tree: non-breaking renames, type-based search                         | Extend plugin content hashes to prompts, skills, agent presets and workflows: rename without breaking references, "who uses hash X", eval results keyed by definition hash               |
| 12  | org-mode [agenda views](https://orgmode.org/manual/Agenda-Views.html), [Babel](https://orgmode.org/worg/org-contrib/babel/intro.html)                                                                        | TODOs scattered across files gathered into one agenda; code blocks executed with inputs from other blocks and tables | One agenda over every waiting item (approvals, questions, TODO lines in plans, parked runs) across threads and projects; docs blocks that run against a scratch home and feed each other |
| 13  | Argo CD [diffing](https://argo-cd.readthedocs.io/en/stable/user-guide/diffing/)                                                                                                                              | Desired state vs live state, OutOfSync status                                                                        | `config.diff` between exported/declared config and the live installation, per plugin, with "sync" and "adopt live" as the two commands                                                   |
| 14  | Erlang [supervision principles](https://www.erlang.org/doc/system/sup_princ.html), [observer](https://www.erlang.org/doc/apps/observer/observer_ug.html)                                                     | Supervisors restart children by declared strategy; observer shows the live process tree                              | Declared restart strategy per agent group (one-for-one, one-for-all, rest-for-one) and a live owner tree of every process/worktree (golden rule 13)                                      |
| 15  | Home Assistant [blueprints](https://www.home-assistant.io/docs/blueprint/)                                                                                                                                   | An automation with parts marked configurable, instantiated many times                                                | Packs that carry parameterized triggers/workflows; each instance keeps its inputs and shows "from blueprint" in its trace                                                                |
| 16  | Temporal [message passing](https://docs.temporal.io/encyclopedia/workflow-message-passing), [CLI reset points](https://docs.temporal.io/cli/workflow)                                                        | Queries never add to the event history; Signals and Updates do; auto-reset points on a workflow                      | A read-only `runs.query` into a live run's state that never journals; named reset points per run kind                                                                                    |
| 17  | Godot [exported properties](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/gdscript_exports.html)                                                                                       | `@export var` puts a script property in the inspector; inspector plugins customize editing                           | Validates the Schema-to-settings direction; add per-field inspector contributions (a color, a cron, a secret picker)                                                                     |
| 18  | Apple [Shortcuts](https://support.apple.com/guide/shortcuts/intro-to-shortcuts-apdf22b0444c/ios), [App Intents](https://developer.apple.com/documentation/appintents)                                        | Apps declare actions once; users chain them, output to input, and see the actions inside a shortcut                  | A person-facing chain editor over exposed operations (output piped to the next input), saved as a workflow; validates golden rule 3                                                      |
| 19  | tldraw [agent starter kit](https://tldraw.dev/starter-kits/agent)                                                                                                                                            | An agent reads and edits canvas shapes; the multiplayer kit builds multi-user agent environments                     | Spaces whose whiteboard is operation-addressable shapes an agent can read and write, with the same presence as people                                                                    |
| 20  | Retool [workflows](https://docs.retool.com/workflows/), Replit [checkpoints](https://docs.replit.com/replitai/checkpoints-and-rollbacks), Jupyter [server](https://jupyter-server.readthedocs.io/en/latest/) | Query blocks + schedules; agent checkpoints with rollback; front end separated from kernels over a wire protocol     | Already covered by NOTREcode workflows, the checkpoints plugin and the kernel/transport split: confirms direction, no new idea                                                           |

## Considered, not confirmed this round

No claim is made for these; a later pass with working search should confirm or drop them.

1. Elm's debugger (export/import of message history as a bug report): the page renders client-side and its text could not
   be read.
2. Grafana Explore correlations (a field in one data source linked to a query in another): the docs page text did not
   contain the claim when fetched.
3. Observable Framework data loaders and reactivity: rate-limited (HTTP 429).
4. Airtable Interface Designer (several interfaces over one base): the overview URL returned 404.
5. Pharo's live system browser: the features page returned no readable text.

## Where these would land

Each top-8 idea is a plugin or a contribution, not a kernel change: (1) a `views` contribution kind in the web/TUI view
layer, (2) `runs.fork` in `plugins/runs` plus a dev-only `pins` plugin, (3) cause links in `activity`/`observability`
and near-miss records in `triggers`, (4) a palette part generated from op Schemas, (5) and (6) query operations over
stored spans in `observability`/`self-improve`, (7) a `scaffold` operation in `plugin-manager`, (8) a grid view over
`best-of` and `workflows`. Promoting any of them needs a `CANDIDATE` row in
[plans/15-inspiration.md](../plans/15-inspiration.md) first.
