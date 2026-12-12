# machine-handoff — a planned move between two machines

Evidence and limits for order HH14: the cross-machine journey in
[`acceptance/test/machine-handoff.system.test.ts`](../../../acceptance/test/machine-handoff.system.test.ts), run for real
by hand against a second machine (the periodic check `fleet/machine-handoff` was removed on 2026-12-04).

## What the journey is

One thread and everything it holds moves off a machine and back, with no push, no patch and no new thread:

| Phase   | What it proves                                                                                                                               |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| probe   | The two hosts run different platforms (Mac ↔ Linux). Two hosts on one platform are refused, never substituted.                               |
| store   | The coordinator's store is the home's: neither worker holds a database of its own.                                                           |
| dirty   | A dirty JJ change (edited file, untracked file) leaves with its **change id** and comes back with the same one.                              |
| collide | A case-sensitive source with `Collision.md` **and** `collision.md` is refused by a case-insensitive target, and the source keeps both files. |
| busy    | `Busy`, set from a second device, makes the target ineligible; clearing it makes it eligible again.                                          |
| move    | `mao fleet drain <from> --to <to> --confirm --request-id … --json` commits, and the status agrees with it.                                   |
| gates   | The bytes, the file count, the move duration and the checkpoint age of each direction are recorded.                                          |
| stop    | A finish-only drain ends with nothing outstanding and leaves no live process on the machine it emptied.                                      |

The gate's rules live in one function, `moveVerdict`: a wrong target (same platform), a busy or draining target, missing
scratch, a cursor behind the checkpoint, a live source writer, and the named trap — a drain that answers `drained` while
it still owes a cleanup receipt is `cleanup-pending`, never `drained`.

## Red, then green

Run on `gh14-cross-host` (WSL2 Linux, Node 24.22.3, jj 0.47.1), no second machine, so the journey returns early:

```sh
pnpm exec vitest run acceptance/test/machine-handoff.system.test.ts   # 2 passed (16.8 s, mostly the acceptance bundle)
```

Red, under the order's named mutation (a drain that answers `drained` is taken at its word — inserted at the top of
`moveVerdict`, then reverted):

```
FAIL acceptance/test/machine-handoff.system.test.ts > … each refuse the move
AssertionError: drained with a pending cleanup receipt is cleanup pending: expected 'drained' to equal 'cleanup-pending'
  at acceptance/test/machine-handoff.system.test.ts:265:14
Tests  1 failed | 1 passed (2)
```

Green again after the revert: `Tests 2 passed (2)`.

## How to run it for real

```sh
NOTRECODE_HANDOFF_TARGET=you@other-machine \
NOTRECODE_HANDOFF_CALLBACK_HOST=192.0.2.10 \
NOTRECODE_HANDOFF_EVIDENCE=verification/artifacts/machine-handoff/handoff.json \
pnpm exec vitest run acceptance/test/machine-handoff.system.test.ts
```

The target needs Node 22+ and `jj` on `PATH`, and must reach this machine at the address it sees in `$SSH_CLIENT`
(`NOTRECODE_HANDOFF_NODE` names another node binary, as `compute/ssh-real` does for its worker). The run writes its
JSON to `NOTRECODE_HANDOFF_EVIDENCE` and requires both directions to read `moved` with every gate true; commit that file with
the change.

## Limits — what this does not prove today

- **Nothing has run on two platforms yet.** No macOS host was reachable from the machine that wrote this, so the gate is
  opt-in and the debt is named: `plans/17-verification-debt.md` needs row **HH1** (the lead adds it; this order's `Own`
  list holds no plan file). The check skips with the reason rather than substituting two same-host workers.
- **The journey's product surface is unverified against a landed build.** It calls the six owner commands the move
  contract names and reads the move record's own fields, but the operations behind them (`fleet.drainPlan`,
  `fleet.drain --to`, `fleet.drainStatus`, `fleet.setBusy`, `fleet.uncordon`) come from the other handoff orders and were
  not in this worktree. Run it once those waves land: the first thing to check is the field names, which are listed once
  each in `field(...)`/`cursorsOf(...)` in the test (`phase`/`state`, `cursor`/`cursors`/`highWater`, `transfer`/
  `bytes`, `checkpoint`/`checkpointRef`, `targetBusy`/`busy`, `pendingCleanup`/`cleanup`), and the `pgrep` proof assumes
  the restored workspace lives under `~/.maocode-handoff/home/workspaces`.
- **A parked approval is carried, not exercised.** The journey proves the thread and its cursor survive; creating a real
  approval-parked run needs the durable-run seam of its own order, so the gate judges the record's approval facts rather
  than opening one.
- **One channel.** The status is read on the CLI and its `--json`; the web Fleet panel, the TUI `/fleet` and the MCP tool
  render the same `MoveStatus` payload, and proving those three needs the channel order's evidence on the running app.
- **No CLI recording, no screenshots.** This order added no user-visible surface of its own (the commands belong to the
  other orders), so `verification/artifacts/machine-handoff/` holds a run's numbers, not a session capture.

## Benchmarks

No duration, byte count or size budget is gated here — nothing has been sampled on two machines yet. A run records, per
direction: `files`, `bytes`, `tookMs` (wall time of the confirmed drain), `checkpointAgeMs`, and the platforms and
versions of both hosts. Those are samples for the change description, and a budget may only be added by a change that
measured why (`plans/03-harness.md#performance-budgets`).
