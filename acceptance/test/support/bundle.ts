import { Effect, FileSystem, Path, Schedule } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { repoRoot, run, succeeded } from './processes.ts'

/**
 * The `mao` Node bundle every acceptance test runs, built once per run.
 *
 * `apps/cli/build.ts` also embeds the web UI, which serializes on `apps/web/dist` through a build lock: twelve files each
 * building their own copy queued on that lock and paid the whole build again (measured 28 s per build on a loaded laptop
 * against 8 s quiet, 12 builds back to back). One directory per run, keyed by `NOTRECODE_ACCEPTANCE_RUN`, built by the
 * project's `globalSetup` (`acceptance/support/bundle-teardown.ts`) before any test file starts, so no test pays the build
 * inside its own timeout, and claimed with `mkdir` so a run started by hand without that setup builds its own.
 */
const claimed = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    // The claim is the leaf `mkdir`, so its parent has to exist first: a fresh checkout (CI) has no `acceptance/.runtime`,
    // and an `ENOENT` there used to read as "another worker claimed it", so nothing was ever built and the first test file
    // found no `mao.mjs`.
    yield* fs.makeDirectory(yield* Effect.map(Path.Path, path => path.dirname(directory)), { recursive: true })
    return yield* fs.makeDirectory(directory).pipe(
      Effect.as(true),
      Effect.catch(error =>
        error.reason._tag === 'AlreadyExists'
          ? Effect.succeed(false)
          : Effect.die(new Error(`could not claim the run's bundle directory ${directory}: ${error.message}`)),
      ),
    )
  })

/** The run's one bundle directory, built by whoever reaches it first and complete once its `mao.mjs` exists. */
export const buildRunBundle: Effect.Effect<
  { readonly directory: string; readonly cli: string },
  unknown,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* repoRoot
  // One stamp for the whole run: vitest.config.ts puts it on the process env (globalSetup) and on every worker's env.
  const stamp = process.env['NOTRECODE_ACCEPTANCE_RUN'] ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const directory = path.join(root, 'acceptance', '.runtime', `cli-${stamp}`)
  const cli = path.join(directory, 'mao.mjs')
  if (yield* claimed(directory)) {
    yield* succeeded(yield* run('node', [path.join(root, 'apps/cli/build.ts'), '--out-dir', directory, '--no-binaries'], { cwd: root }), 'apps/cli/build.ts')
    return { directory, cli }
  }
  // The globalSetup, or another worker, holds the claim and is building: its `mao.mjs` is the signal that the bundle is
  // complete. Two minutes is the slowest build measured on a loaded machine (28 s) with room for a run that queues behind
  // the web UI's lock.
  yield* Effect.retry(fs.exists(cli).pipe(Effect.filterOrFail(Boolean, () => new Error(`the worker that claimed ${directory} has not written mao.mjs yet`))), {
    schedule: Schedule.spaced('200 millis'),
    times: 600,
  }).pipe(Effect.mapError(error => new Error(`${error.message}; it is still missing after two minutes, so that build failed`)))
  return { directory, cli }
})
