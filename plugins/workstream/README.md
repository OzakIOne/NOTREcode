# @notrecode/workstream

Work as markdown, with a recap and a changelog computed from what landed ([plans/work/work-hierarchy.md](../../plans/work/work-hierarchy.md)).
One **workstream** per piece of work is the only mandatory layer; phases and plans are optional and many (a plan sits in
zero, one or many phases); checklist lines are the items. On by default since 2026-12-08 (daily-driver report H2): it
spends nothing until someone opens the Workstreams panel or asks for the recap, and the panel is one palette action away
(`Open Workstreams`). `notre plugins disable workstream` switches it off.

## Work files

```md
---
work: plan # workstream | phase | plan
id: pn000001 # 8 characters of Crockford base32
workstream: ws000001 # every phase and plan names its one workstream
phases: [ph000001] # a plan only: zero, one or many
audience: user # optional; items inherit it, ` #internal` on a line overrides
---

# Files panel

- [ ] Highlighted lines ^aaaa0001
```

Front matter decodes through a per-kind Schema that refuses unknown keys; a checklist line carries at most one `^id`
and one `#user` / `#internal`. `node --run plans:check` runs `WorkstreamCheck.run` over `plans/` and the revisions in
`trunk()..@`: malformed files, duplicated ids, dangling `workstream:` / `phases:`, a phase of another workstream,
trailers naming ids no file holds, and an ask whose `rev:` is not an ancestor of trunk.

## Asks

An ask is a line kind beside the checklist item ([WH30](../../plans/work/work-hierarchy.md)). The same checklist row
carries `state:` and the fields that prove it; `plans/work/asks.md` is the seeded ledger, any work file may hold asks.

```md
- [ ] The comment popover layout feels wrong ^k7f2m9qa state:closed-by-owner seen:#42033 answer:#42067 owner:person
- [ ] Files: reveal in Finder ^a4b5c6d7 state:answered answer:#42851 owner:agent
- [ ] Diffs: flat or folder tree ^e8f9a0b1 state:declined reason:"folds into the Review redesign"
```

States: `open`, `answered`, `decided`, `built`, `landed`, `closed-by-owner`, `declined`. A machine writes up to
`landed`; only the person writes the last two, and `workstream.asks.close` refuses an agent caller. Evidence by state:
`answered` / `decided` need `answer:`, `built` / `landed` need `rev:` (the check proves a `landed` commit is an ancestor
of trunk), `declined` needs `reason:`; a state whose evidence is missing is reported `claimed`. `dupe:` points at the
canonical ask, and `owner:` says who acts next (`agent`, `person`, `stakeholder`). `workstream.asks.stale` flags answered
and not built after 12 h, built and not landed after 24 h, landed and not closed after 48 h (one nudge, then weekly, at
most 3 a day), caps an agent context at the 5 lines that moved since its last turn, and proposes `declined` after 14
days without movement.

## Evidence

A landed revision names items in trailers: `Work-Item: <id>` advances, `Work-Done: <id>` finishes, `Work-Revert: <id>`
cancels one item, a `This reverts commit <hash>` line cancels a whole revision, and `Work-Projection: ticks` marks the
lander's tick revision, which the recap skips. A ticked box with no trailer is reported as claimed, never as done.

`Changelog: <sentence>` (several allowed) or `Changelog: none` is the revision's changelog decision, made when it lands
(WH29). `plans:check` warns about a pending revision without one, and land-line prints how many a line is missing.

## Operations

| Operation                 | Kind     | What                                                                                                            |
| ------------------------- | -------- | --------------------------------------------------------------------------------------------------------------- |
| `workstream.recap`        | query    | `{ from, to?, root? }`: every changed item with its state and revisions, unattributed revisions                 |
| `workstream.changelog`    | query    | the window's `Changelog:` sentences by area, subjects of `feat`/`fix`/`perf` revisions with none, and `missing` |
| `workstream.check`        | query    | the `plans:check` rules over the working copy and `trunk()..@`                                                  |
| `workstream.link`         | mutation | a thread works on these workstreams, phases, plans or items (several at once)                                   |
| `workstream.unlink`       | mutation | removes links                                                                                                   |
| `workstream.thread`       | query    | a thread's links; the context column's **Work** card reads it                                                   |
| `workstream.asks.capture` | mutation | proposes asks from owner messages and annotations; `apply: true` appends them to the asks file                  |
| `workstream.asks.stale`   | query    | answered, built and landed asks going stale, the agent's 5 lines, the person's 3 nudges, `medianCloseMs`        |
| `workstream.asks.get`     | query    | one ask with its answer message, commits and threads                                                            |
| `workstream.asks.close`   | mutation | the person's close or decline, with their words; `by: owner` required                                           |
| `workstream.asks.merge`   | mutation | writes `dupe:` and moves evidence onto the canonical ask                                                        |
| `workstream.backends`     | query    | the tracker backends plugins registered, and the work nodes a sync projects onto them                           |
| `workstream.sync`         | mutation | projects the work nodes `from..to` changed onto those backends; previews unless `dryRun: false`                 |

Each is an agent tool, an MCP tool, a `notre workstream …` command and a palette row. The recap reads jj directly
(`src/repo.ts`, read-only): `vcs.log` and `vcs.show` give first lines and changed paths, not whole descriptions of many
revisions or file contents at a revision.

## Trackers

The work files are the one source of truth; a tracker (GitHub Issues first, Linear later) is a **projection** of them with
per-field ownership (WH28, [plans/work/workstream-backends.md](../../plans/work/workstream-backends.md)): the repo owns a
node's title, checklist and status (status comes from landed trailers), the tracker owns assignee, priority and comments,
and a tracker edit to a repo-owned field becomes a proposed work-file change, never an overwrite.

Slice B1 lands the seam, not an adapter. A tracker plugin registers with `defineWorkBackend` (`src/backend.ts`): its
descriptor is listed by `notre workstream backends`, and `notre workstream sync --from <rev>` gives it one `Projection`
(one per workstream, phase or plan file the window changed: title, checklist, folded status) and previews the calls it
would make. `dryRun` defaults to true, so **nothing is written unless the sync passes `--no-dry-run`**; the sync runs from
the main line, never from an agent.

```sh
notre workstream backends                          # [] until a backend plugin is enabled
notre workstream sync --from v2026.12.1            # preview: the changed nodes and the calls it would make
notre workstream sync --from v2026.12.1 --no-dry-run  # write through every registered backend
```

`workstream.backend.apply` is the other half of the seam (internal, matched on the backend id): a sync fans out over the
registered backends and collects their calls. The GitHub Issues adapter (B9, owner decision 2026-12-12: repository
`astahmer/NOTREcode`) builds on the `gh` plumbing in `plugins/backlog/src/trackers/github.ts` rather than a second copy.
