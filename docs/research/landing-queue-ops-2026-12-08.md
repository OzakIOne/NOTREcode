# Landing queue operations: moving `landq.sh` into maocode, step 1

Question: the lead's landing queue lives only in shell scripts (`lead-tools/land-queue.txt`, `landq/ledger.tsv`,
`landq.sh`, `qadd.sh`). The owner approved moving the lead's landing scripts into plugins, step 1: make it visible and
drivable inside maocode. What does maocode already have, what is missing, and which system should grow?

## What exists

1. **`plugins/integration-queue`** is maocode's landing queue: `integrations.enqueue | list | cancel | retry | move |
   watch`, a SQLite-backed store, a per-target claim, batches stacked on a scratch bookmark, the project checks as a
   gate, and a **Landing queue** web panel / TUI screen. It lands _thread workspaces_ into a project's base; its entries
   are threads, its files are maocode's own. Off by default (`plugins.builtin.integration-queue.enabled`).
2. **`workstream.board`** already carries a per-row `queue` field (`{ position, status }`), filled today from
   `integrations.list` for a built row's threads (`plugins/workstream/src/plugin.ts`, `plugins/workstream/src/board.ts`).
   It is the contract a person reads on the Work panel, not a second queue.
3. **`tooling/land-queue/`** is the fleet's queue, owner-decided in `plans/09-decisions.md` (2026-12-06): one consumer,
   an append-only `ledger.tsv`, a `consumer.lock` with a heartbeat, two lanes, failover across landers, and
   `land-queue.txt` as `<id12> <bookmark>` lines. `lead-tools/qadd.sh` (a wrapper over `qadd.ts`) is the only supported
   enqueue: it validates the commit through jj, runs the precheck, then appends under
   `lead-tools/.qadd.lock` (`mkdir` lock, 5-minute stale takeover). `landq.sh status --json` is the only view of it.
4. **`plans/31-deferred.md`** (WH25) already decided the _in-harness_ queue consumes Workstream trailers; nothing there
   covers the fleet's file queue.

## The gap

The queue a person actually waits on is the fleet's, and maocode cannot see it: `landq.sh status --json` has to be run
by hand on the queue host, its result has no schema, the ledger's verdicts (gate time, first red, lane, lander) are only
readable by `landq.sh stats`, and `workstream.board`'s `queue` field shows nothing for a row whose thread was landed
through the fleet. The two systems do not disagree yet, but nothing keeps them consistent either: the queue's file format
and its lock are unverified knowledge outside the repository.

## The pick

Extend **`plugins/integration-queue`**; do not add a second queue plugin. The two queues remain different objects — one
lands thread workspaces in maocode's own storage and the other is a plain file the shell consumer drains — so the
extension is a _source_ inside the one landing-queue plugin, not a second install, panel family or rendering.

1. **Slice 1 (this change, read side, off by default).** A `fleet: { queue, ledger, qadd?, repo? }` option (absolute
   paths, no defaults, no home assumptions) turns on `landing.queue` (ordered lines: 12-hex id, bookmark, position, last
   verdict with time, detail, lane, lander) and `landing.history` (settled verdicts newest first: gate seconds, first
   red, lane, lander, whole detail). Both are exposed as data (`exposeTools`), so the CLI gets `mao landing queue`,
   `mao landing history` with renderings declared once, the MCP server and the palette get the same tools, and a new
   **Fleet landing queue** panel kind (`integration-queue-fleet`, its own island, `multiple: true`) draws them:
   the running line on top with `lane N · lander`, the waiters in pop order, a refusal's reason folded behind "Why".
   `workstream.board`'s `queue` field fills from it when a built row's thread workspace carries the queued bookmark.
2. **Slice 2 (this change, write side, person or agent-when-asked).** `landing.enqueue` hands `<id12> <bookmark>` to the
   configured `qadd.sh` with `QADD_QUEUE`/`QADD_JJ_REPO`, so the precheck and the refusals stay one implementation (rule
   27: queue only on a green precheck). `landing.reorder` and `landing.drop` edit the same file under the same
   `.qadd.lock` `mkdir` and a temp-file rename, the way `qadd`/`land-runner` do, so a pop and an append never disagree.
   Every write answers the queue it leaves.
3. **Next (not this change).** A consumer: `landq.sh run` driven as a durable run, so the `status`/`cancel`/`wait`
   surface moves too, and the precheck's own steps become an operation. Until then the shell consumer stays the only
   writer of the ledger, and the panel says so.

## Borrowed behaviour

1. **GitHub's merge queue** and **Buildkite's queue** _(recall, and mirrored in this repository's own Landing queue
   panel, `docs/research/panels-b14-2026-12-06.md`)_: what runs now at the top with its worker, then the line in pop
   order; a failed entry keeps its reason.
2. **Mergify / Graphite** _(recall)_: a verdict chip per row and the first red as the reason, not the full log.
3. **maocode's own Landing queue panel**: one shared list/row/section vocabulary (`panelClasses`, `PanelParts`), so the
   fleet view reads as the same product. Two panels of it keep their own folds (plugin rule 7).

## Verification

Failing-first on fixtures only (`plugins/integration-queue/test/fixtures/fleet/`): `fleet-queue.test.ts` (read
projection, malformed ledger rows, off-by-default refusal, reorder/drop under the lock, a locked queue, enqueue through a
stand-in `qadd` script), `fleet-queue.ui.effect.test.ts` (running on top, folded refusal, two instances, empty vs failed
read). `workstream.board`'s fleet fill is unit-tested through its pure projection. Never the live queue files.
