# @notrecode/leftovers

The installation's leftovers as one preview and one removal: orphaned processes, thread workspaces whose thread is archived or
gone, parked runs, expired artifacts, and anything a starter recorded as owned whose owner is gone. `leftovers.list` shows what
can go, `leftovers.remove` removes only ids that a fresh `leftovers.list` still shows as removable. Each kind removes through
the operation that owns it (`processes.stop`, `workspaces.remove`, `runs.cancel`, `artifacts.remove`); the ownership ledger
is the one place this package ends a process or deletes a folder itself, and only on the proof the record carries.

## What it provides

| Operation             | Kind     | Notes                                                                                                                                                                                                         |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `leftovers.list`      | query    | The preview, over the configured kinds, and one report per kind: `ok`, `unavailable` (no owner loaded) or `failed` (with why), plus the reasons, counters, size and holder of each item and the read's `asOf` |
| `leftovers.inspect`   | query    | One row's detail: the held commits, the ignored files, the bookmark land would use                                                                                                                            |
| `leftovers.preview`   | query    | The receipt of `land`, `abandon`, `rescue` or `remove`: items, counts, bytes, the token a write takes back                                                                                                    |
| `leftovers.land`      | mutation | Person-only: integrates the work onto a durable ref through each owner's `leftovers.landWork` seam                                                                                                            |
| `leftovers.abandon`   | mutation | Person-only: drops the held commits through each owner's `leftovers.abandonWork` (reversible with `vcs.undo`)                                                                                                 |
| `leftovers.rescue`    | mutation | Person-only: copies the ignored files out into `<home>/leftovers/rescued/<id>`                                                                                                                                |
| `leftovers.remove`    | mutation | `confirm: true` and the receipt's `expectedToken`; only the ids the receipt said would act are touched, and a person must have asked                                                                          |
| `leftovers.scan`      | query    | Internal seam: owners contribute an impl matched on the kind                                                                                                                                                  |
| `leftovers.reap`      | mutation | Internal seam: owners remove only the ids a fresh scan lists as removable                                                                                                                                     |
| `leftovers.own`       | mutation | Internal seam: a starter records what it leaves running, under the thread, run, test or person that owns it, with the proof removal needs                                                                     |
| `leftovers.disown`    | mutation | Internal seam: the owner stopped what it started, so the record goes                                                                                                                                          |
| `leftovers.ownerGone` | query    | Internal seam: whether the owner recorded for a leftover is gone (an archived or purged thread, a dead test or CLI pid); an unanswered key is unknown                                                         |

The default kinds are `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned` and `worker-run`. Each is contributed by the plugin
that owns it, only when that plugin is loaded; a kind with no owner shows `unavailable` and hides no other kind. Every item
names the `owner` it was started for (thread, participant, test run, pid, since) and `ownerGone`, judged in one place by
`leftovers.ownerGone`: an owner nobody can judge is a doubt, so the item is listed without claiming it is an orphan.

## Kinds

| Kind           | Owner          | What it lists                                                                                             | Removal goes through                   |
| -------------- | -------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `process`      | `processes`    | A process the supervisor recorded `orphaned`: alive, its output no longer captured                        | `processes.stop`                       |
| `workspace`    | `workspace-jj` | A recorded thread workspace whose thread is archived, or whose thread record is gone (purged)             | `workspaces.remove` (without `force`)  |
| `jj-workspace` | `workspace-jj` | A JJ workspace no thread record owns (`agent-<name>`), gone or older than the threshold                   | `jj workspace forget`, then its folder |
| `run`          | `runs`         | A run parked in `waitingApproval`, `waiting` or `paused` longer than the threshold                        | `runs.cancel`                          |
| `artifact`     | `artifacts`    | An unpinned artifact past its `expiresAt`                                                                 | `artifacts.remove`                     |
| `worker-run`   | `fleet`        | A run directory a connected worker reported idle (no shard or command in it) and older than the threshold | the worker's Release                   |

`worker-run` lists only directories on a worker connected right now: nobody here can delete one on a disconnected
machine, and its next start prunes it. `process` ignores the age: an orphaned process is a leftover as soon as its output is lost. `artifact` ignores it too (its own
`expiresAt` is the grace period), and `jj-workspace` keeps a workspace whose `@` still carries changes nothing else keeps (the
blocker says to land or abandon them), or whose folder holds files `.gitignore` ignores that are not a regenerable cache, such
as a copied `.env` or a local config: deleting the folder would lose them, so the blocker names up to five and says to move or
delete them first. `node_modules`, `dist`, `build`, `.turbo`, `.cache`, `coverage`, `.vite`, `target`, `.next`, `__pycache__` and
`.venv` never block. A folder the scan cannot read, or a `jj file list` too large to compare, is a blocker too: a doubt keeps the
folder. A kind the installation cannot list
(`leftovers.kinds` names it but its owner is off) reports `unavailable` with the plugin to enable; a kind whose scan throws reports
`failed` with the error, and the others are still listed.

## The ownership ledger

Every starter that leaves something behind records it with `leftovers.own` in `<home>/leftovers/owners.json`:
`processes.start` and the verification scratch instance do it today — the first through the operation, the second through
`makeOwners` when it has no kernel, and `processes.stop` or `down` drops the record again. Two starters write the row
themselves, because each runs before it could have a kernel: the shared server daemon (`notre server run`) records the login
whose terminal started it, its own pid and the command line removal proves, and drops the row on the clean stop a drain
is; the CLI test harness records every scratch home it makes (kind `scratch`, the test file vitest names and the worker's
pid, a marker inside the root), so a home a crashed worker left behind is a leftover instead of an orphan. A record names
what it is (`process`, `server`, `daemon`, `job`, `workspace`, `scratch`), the thread, run, test or person that owns it,
the pid and command line it can prove later, or the directory and the marker file written inside it. A record is listed
once its owner is gone (an archived or purged thread, a dead pid) and after the grace period.

Removal of an `owned` record never trusts the record alone: a pid is signalled only while `ps -p <pid> -o command=` still
contains the command line recorded at start, and a directory is deleted only while its marker file still holds the record's
id. A pid that was handed to another program, a folder without the marker, a record with neither, and a ledger that cannot be
read are refusals naming the next step, never a guess.

## Configuration

`plugins.builtin.leftovers.config`:

| Field                     | Default                                                                          | Meaning                                                            |
| ------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `kinds`                   | `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned`, `worker-run` | The kinds to fan out over                                          |
| `olderThanDays`           | `7`                                                                              | Grace period: a younger leftover is left alone                     |
| `autoScan`                | `false`                                                                          | Answer the last scan while it is fresh instead of scanning on open |
| `autoScanIntervalMinutes` | `60`                                                                             | How long a scan stays fresh with auto-scan on                      |

Nothing runs until an operation is called: loading the plugin registers the operations and the Settings section only.

## Removing

`leftovers.remove` cannot be undone and takes `confirm: true` with no default. It groups the ids by kind, reaps each kind, and
answers one outcome per id. A stale or guessed id, an unknown kind, or a blocker answers `removed: false` with what to do:
`leftovers.list` again, or resolve the blocker it names. Removing a thread workspace that still holds unintegrated changes is
refused by `workspaces.remove` and reported as that refusal.

## TUI

`/leftovers` (and the palette row) opens the same preview: one row per item, sections `owner gone`, `removable` and
`blocked`, and `x` asks once, then calls `leftovers.remove` with `confirm: true` for that row's id. The module is declared in
`notrecode.tui` and loaded the first time the screen opens.

## The Leftovers panel

The list lives in its own panel (`src/ui/panel.ts`, panel kind `leftovers`), not in Settings (owner round 84; layout after GitHub's branches page: the name leads the row with one status beside it, per-copy facts
in a drawer, one state-dependent verb at the row's end; no sidebar, avatars or pull-request column). A search, one filter with a
count per state, then one card per section — grouped by **the reason it needs a decision** (`Holds work`, `In use`,
`Holds ignored files`, `Could not be read`, `Safe to remove`) or by kind or project, sortable by size, age or name. A row
shows the copy's name and path, when it was last written, what it holds in words (`2 commits`, `Used by node 4321`,
`nothing`), its size with a bar scaled to the largest copy (`not measured` when nothing measured it, never `0`), and its
one verb with that verb's consequence under it. Opening a row reads `leftovers.inspect` and draws the held commits
(subject, change, age, lines, whether a bookmark already keeps it) and the ignored files as headed rows. An artifact is a
blob, not a folder: its own `size` is the bytes removing it frees, so its row names a real size and the Storage walk is
only asked about the folders nothing else measured.

Four verbs, each behind a receipt (`leftovers.preview`): **land** (a thread workspace through `workspaces.integrate`, a
stray JJ workspace through a `leftovers/<name>` bookmark), **abandon** (through `vcs.abandon`, which Undo brings back),
**save files** (copies the ignored files out before a removal) and **remove** (through each owner's own reap). A write
takes the receipt's token back, so a selection that moved returns a fresh receipt and changes nothing. A receipt folds
identical items into one `×N` row (a scan lists `system-prompt.md` once per run), prints a fact only when it is not zero
and names the bytes it frees only when its owner measured them. `j`/`k` walk the
rows, `x` selects the open one, `a` selects the group, `l`/`d`/`r` open that verb's receipt, `Esc` closes it; the row
actions, the selection bar and the receipt are also typed page commands, so the palette reaches them. Grouping, sorting,
the reason filter, the search, the selection and the `path` a cross-link carries live in the address bar.

`Settings › Leftovers` keeps only the settings: the grace period, the kinds and auto-scan, plus one button that opens the
panel. A folder's size column and the "in use" reason come from `plugins/disk` by operation id — `disk.sizes` (batched,
from its snapshot) and `disk.liveness` — decoded here, so an installation without that plugin shows `?` for a folder and
keeps working; an artifact's size is its own and needs no plugin.

## Design notes

1. **Two operations, not one with a mode.** A scan is a read and a reap is a write, so `leftovers.scan` and
   `leftovers.reap` are separate: an agent calling `leftovers.list` never touches a mutation guard. Both dispatch on the
   kind (`matchKey: input => input.kind`), and an owner contributes its implementation under that key with `whenLoaded`, so
   an owner still loads without this plugin.
2. **The preview owns the ids.** `leftovers.remove` never trusts an id: each owner re-scans with the same criteria and
   touches only what that fresh scan lists `removable: true`. Anything else answers `{ removed: false, message }`.
3. **Every channel from one declaration.** The exposures and the Settings entry live in `src/exposures.ts` and are turned
   into contributions by the runtime built-in, because this package may not depend on `@notrecode/mcp` or
   `@notrecode/docklayout` (both reach `@notrecode/runs`, which depends on this package).
4. **A kind never hides the others.** `leftovers.list` answers one report per kind: `ok` with its count, `unavailable` when
   no owner is loaded (naming the plugin to enable), or `failed` with the message.

## Tests

`pnpm exec vitest run plugins/leftovers` covers the fan-out, an unavailable kind, forged ids, the required `confirm`, the
exposures and the Settings module; `test/owned.test.ts` covers the ledger itself against real pids and real folders (a live
owner is not listed, a dead one is, a reused pid is refused, a folder without the marker is kept, an unreadable ledger fails
its kind). `packages/runtime/test/leftovers-builtin.test.ts` covers the built-in wiring (all four
channels and the served page), and `apps/tui/test/screen-leftovers.test.ts` renders the screen in the TUI's real loop: the
sections, the armed `x` and the reload after the removal result. Each owner's `test/leftovers*.test.ts` covers its own kind
against the real operation; the `system` ones start a real supervisor, a real JJ repository and real workspaces.

## Open

1. **`project` narrows only some kinds.** A recorded workspace and a process carry a project; a run names a thread and an
   artifact has no project, so those two answer for the whole installation even when `project` is passed.
