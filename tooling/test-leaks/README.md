# test-leaks

The vitest global teardown that fails a unit or system run which leaves a test process or a temporary home behind. One
night of test runs left 39 orphaned `plugins/processes/src/supervisor/daemon.ts` processes (~3 GB) after their temporary
`NOTRECODE_HOME` directories were deleted; the supervisor fix stops that one daemon, and this check makes sure the next kind
of leak is named instead of accumulating.

## What it does

1. `setup` snapshots the live pids and the harness-prefixed directories under the temporary roots before the first test
   runs (`global.ts`).
2. `teardown` reads `ps -A -ww -o pid= -o command=` and keeps the processes whose `--home` names a temporary home this
   repo's test harnesses made. A process that appeared during the run and names one is a leak whether that home was
   deleted or is still there; one that predates the run is another session's, and one whose files sit in another checkout
   (`/home/…/wt/other/apps/web/src/dev.ts`) is that run's — several agents test in their own worktrees on this machine,
   and their web dev servers name `maocode-web-…` homes of exactly the shape ours make. A command that names no checkout
   at all stays this run's, because it may well have started here: the scan fails closed, never silent.
3. It lists the temporary directories that appeared during the run and still exist, and fails on the ones nothing alive
   names that are older than a minute — a parallel run's home is young and has its own processes, so the check never
   blames someone else's work.
4. It fails the run with every pid and path, why it matters, and the exact recovery: `ps -p <pid> -o command=` then
   `kill <pid>` for the pids you started, and `rm -rf <path>` for each named directory. It never signals or deletes
   anything itself (executor rule 10), and it fails closed when `ps`, a temp root or a harness source cannot be read.

The prefixes come from the harness sources at teardown time (`prefix: '…-'` in `*/test/**/*.ts` and
`verification/src/**/*.ts`), so a new test harness is covered without maintaining a list. Only a prefix ending with `-`
counts: `mkdtemp` appends its six random characters with no separator, so a prefix without that boundary would claim
unrelated directories (`prefix: 'm'` on a palette scope made every `/tmp/m…` directory this run's leftover), and the
other `prefix:` keys in a test are other settings. A pid present before the run
belongs to another session on the same machine: the check reports what this run leaked, not other runs' leftovers, and
names those as a warning instead.

## Where it runs

`vitest.config.ts` sets `globalSetup: ['./tooling/test-leaks/global.ts']` on the `unit` and `system` projects. The
`acceptance` project is unchanged: it drives built bundles and its own processes, and a leak check there needs a separate
decision.

## Testing it

The pure parsing and classification live under `TestLeaks` (`leaks.ts`) and are covered by
`test/leaks.test.ts` (`leakedOf` with a run-created home, `temporaryHomes`, `homeReport`, `leakReport`). To prove the
teardown itself fails, add a throwaway test that spawns a detached child with `--home <a temp home you then delete>` (see
the probe described in the commit that added this check), run `pnpm exec vitest run --project unit <that test>`, and
confirm the run exits 1 naming the pid. A second throwaway test that creates a `maocode-cli-…` directory, sleeps past the
grace period and leaves it proves the directory half the same way. Remove both and stop or delete exactly what they
created afterwards.
