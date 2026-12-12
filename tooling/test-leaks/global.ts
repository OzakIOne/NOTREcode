import * as NodeServices from '@effect/platform-node/NodeServices'
import { testOwnerVariable } from '@maocode/host'
import { Effect, FileSystem, Option } from 'effect'
import { TestLeaks, TestLeakScanFailed } from './leaks.ts'

/**
 * The vitest global teardown every unit and system run ends with: a process still alive after the run whose command line
 * names a test temporary home the run created is a leak, and so is a temporary home the run created and never removed. One
 * night of test runs left 39 orphaned supervisor daemons (~3 GB) that way, one per deleted `NOTRECODE_HOME`, so a run that
 * leaves either behind must not look green.
 *
 * It reports and never kills or deletes (executor rule 10): the message names each pid and path, and the exact recovery. A
 * scan that cannot read the process list or a temporary root fails the run with its reason instead of passing blind — the
 * "doubt is a blocker" rule.
 *
 * What predates the run is another run's leftover. A directory that appeared during the run is blamed only when nothing
 * alive names it and it is older than the grace period: a parallel test run's home is young and has its own processes, so
 * the check never fails a run on someone else's work. Both are still named, as warnings, so they stay visible. A process
 * whose own files sit in another checkout is that run's leak for the same reason: several agents run their web tests in
 * their own worktrees on this machine, and each names a `maocode-web-…` home of the shape ours makes.
 *
 * Every run also makes its temporary directories in a root of its own: setup points TMPDIR (and `NOTRECODE_TEST_RUN_TMPDIR`)
 * at a fresh `mtr-…` directory before any worker or child starts, so a home left in it is this run's, however young, and
 * no shard or checkout sharing the machine's temporary root is ever blamed for it (2026-12-07: shards on the lander failed
 * on homes nobody could place). The root is removed at the end when it is empty, and kept for inspection when it is not.
 */

/** `tooling/test-leaks/global.ts` → `tooling/test-leaks` → `tooling` → the repository root. */
const repoRoot = [import.meta.dirname ?? '.', '..', '..'].join('/')

/** A directory younger than this belongs to a run that may still be finishing: never blamed on this one. */
const graceMs = 60_000

const runFailure = (what: string) => (error: TestLeakScanFailed) => new Error(`${what}: ${error.message} ${error.hint}`.trim())

const runRootVariable = 'NOTRECODE_TEST_RUN_TMPDIR'

/**
 * The projects of one run share one root: each project's setup runs in this main process, so the first one makes it and
 * the last teardown removes it. Kept on `globalThis`, not in the environment: a test that starts a nested vitest passes
 * its environment on, and that run must make a root of its own inside this one.
 */
const runRootKey = Symbol.for('maocode.test-leaks.run-root')
interface RunRoot {
  readonly path: string
  users: number
}
// SAFETY: only this module writes the key, always a RunRoot, and an absent key reads as undefined as the type says.
const shared = globalThis as typeof globalThis & { [runRootKey]?: RunRoot }

const claimRunRoot = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const held = shared[runRootKey]
      if (held !== undefined) {
        held.users += 1
        return held.path
      }
      const fs = yield* FileSystem.FileSystem
      const path = yield* fs.realPath(yield* fs.makeTempDirectory({ prefix: 'mtr-' }))
      shared[runRootKey] = { path, users: 1 }
      globalThis.process.env[runRootVariable] = path
      globalThis.process.env['TMPDIR'] = path
      // Every `mao serve` and dev server a test spawns watches this pid and stops once it is gone: a run killed before its
      // finalizers ran left them reparented to init, ~6 GB in swap for days (2026-12-10).
      globalThis.process.env[testOwnerVariable] = String(globalThis.process.pid)
      return path
    }).pipe(
      Effect.mapError(error => new Error(`the test-leak check could not make this run's temporary root: ${error.message} Check TMPDIR and free space.`)),
      Effect.provide(NodeServices.layer),
    ),
  )

/** The last project's teardown removes the run's root when nothing is left in it; a root holding a leak stays to be read. */
const releaseRunRoot = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const held = shared[runRootKey]
      if (held === undefined) return
      held.users -= 1
      if (held.users > 0) return
      const fs = yield* FileSystem.FileSystem
      const left = yield* fs.readDirectory(held.path)
      if (left.length === 0) yield* fs.remove(held.path, { recursive: true })
    }).pipe(Effect.ignore, Effect.provide(NodeServices.layer)),
  )

/** The pids and the harness-prefixed directories that exist right now, or a failure naming what could not be read. */
const snapshot = () =>
  Effect.runPromise(
    Effect.all([TestLeaks.pids, TestLeaks.homesUnder(repoRoot)], { concurrency: 'unbounded' }).pipe(
      Effect.map(([pids, homes]) => ({ pids, homes: new Set(homes.map(home => home.path)) })),
      Effect.mapError(runFailure('the test-leak check cannot read what the run started with')),
      Effect.provide(NodeServices.layer),
    ),
  )

/** The directories that outlived the run, out of the ones that appeared during it. */
const leftoverHomes = (fresh: ReadonlyArray<string>, namedByLiveProcess: ReadonlySet<string>, runRoot: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const now = Date.now()
      const judged = yield* Effect.forEach(
        fresh,
        path =>
          // A home in this run's own root is this run's, however young: only one outside it gets the grace period.
          path.startsWith(`${runRoot}/`)
            ? fs.exists(path).pipe(
                Effect.map(old => ({ path, old })),
                Effect.orElseSucceed(() => ({ path, old: false })),
              )
            : fs.stat(path).pipe(
                Effect.map(info => ({
                  path,
                  // An unknown age is not proof of an old home: only a proven one is blamed (a parallel run's home is young).
                  old: Option.match(info.mtime, { onNone: () => false, onSome: date => now - date.getTime() >= graceMs }),
                })),
                // A path that vanished (another run removed it between the two listings) was never a leftover of this one.
                Effect.orElseSucceed(() => ({ path, old: false })),
              ),
        { concurrency: 8 },
      )
      return judged.filter(home => home.old && !namedByLiveProcess.has(home.path)).map(home => ({ path: home.path }))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

const judge = async (known: Awaited<ReturnType<typeof snapshot>>, runRoot: string) => {
  const now = await snapshot()
  const fresh = [...now.homes].filter(home => !known.homes.has(home))
  const found = await Effect.runPromise(
    TestLeaks.scan({ repoRoot, createdByRun: new Set(fresh) }).pipe(
      Effect.mapError(runFailure('the test-leak check could not finish')),
      Effect.provide(NodeServices.layer),
    ),
  )
  const leaked = found.leaked.filter(entry => !known.pids.has(entry.pid))
  const stale = found.leaked.filter(entry => known.pids.has(entry.pid))
  const namedByLive = new Set([...found.leaked, ...found.foreign].map(entry => entry.home))
  const leftovers = await leftoverHomes(fresh, namedByLive, runRoot)
  const reports = [...(leftovers.length > 0 ? [TestLeaks.homeReport(leftovers)] : []), ...(leaked.length > 0 ? [TestLeaks.leakReport(leaked)] : [])]
  if (reports.length > 0) throw new Error(reports.join('\n\n'))
  // Old leaks are named so they stay visible, but they are not this run's failure: no test run can clean a process that
  // predates it, and failing every run on a shared machine would hide the leak that this run actually added.
  if (stale.length > 0)
    console.warn(
      `[test-leaks] ${stale.length} process(es) from earlier runs still name a test temporary home (pids: ${stale
        .slice(0, 5)
        .map(entry => entry.pid)
        .join(', ')}${stale.length > 5 ? ', …' : ''}); this run did not leak one.`,
    )
  // A parallel agent's run in another worktree names temp homes of the same shape, and this machine runs several at
  // once: those pids are that run's to stop, so they are named here and never fail this one.
  if (found.foreign.length > 0)
    console.warn(
      `[test-leaks] ${found.foreign.length} process(es) from another checkout name a test temporary home this run saw appear (pids: ${found.foreign
        .slice(0, 5)
        .map(entry => entry.pid)
        .join(', ')}${found.foreign.length > 5 ? ', …' : ''}); that run leaked them, not this one.`,
    )
}

export const setup = async () => {
  const runRoot = await claimRunRoot()
  // Taken before the first test runs: another run's leftover is not this run's leak, and its pid must not be blamed.
  const before = snapshot()
  return async () => {
    try {
      await judge(await before, runRoot)
    } finally {
      await releaseRunRoot()
    }
  }
}
