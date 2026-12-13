import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Effect, FileSystem, Option, Path } from 'effect'
import type { TestProject } from 'vitest/node'
import { TestLeaks } from '../../../tooling/test-leaks/leaks.ts'
// The `servedBundleRun` key `provide` writes is declared beside its reader, `servedBundle`.
import type {} from '@notrecode/web-testing'

const prefix = 'notrecode-served-bundle-'
const ownedName = /^notrecode-served-bundle-(\d+)-/u
/** A run directory that names no owner predates owner names; one older than this belongs to no run still going. */
const ownerlessMs = 24 * 60 * 60 * 1000

/**
 * The run directories, named after the vitest process that owns them. vitest answers SIGINT and SIGTERM with
 * `process.exit()` and skips every global teardown, so an interrupted or killed run cannot remove its own: the next run
 * removes each one whose owner is gone.
 */
export class ServedBundleRuns {
  static prefixFor(owner: number) {
    return `${prefix}${owner}-`
  }

  /**
   * Removes the run directories under `root` whose owning pid is not in `live`, and the ownerless ones older than a day;
   * answers what it removed.
   */
  static readonly sweep = Effect.fn('served bundle sweep')(function* (options: {
    readonly root: string
    readonly live: ReadonlySet<number>
    readonly now: number
  }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const orphaned = (name: string) =>
      Effect.gen(function* () {
        if (!name.startsWith(prefix)) return false
        const owner = ownedName.exec(name)?.[1]
        if (owner !== undefined) return !options.live.has(Number(owner))
        const info = yield* fs.stat(path.join(options.root, name)).pipe(Effect.option)

        return Option.isSome(info) && Option.isSome(info.value.mtime) && options.now - info.value.mtime.value.getTime() >= ownerlessMs
      })
    const orphans = (yield* Effect.filter(yield* fs.readDirectory(options.root), orphaned)).toSorted().map(name => path.join(options.root, name))
    yield* Effect.forEach(orphans, orphan => fs.remove(orphan, { recursive: true, force: true }), { discard: true })

    return orphans
  })
}

/**
 * Gives the system run one empty directory, outside the checkout, for the served web proofs' shared `notre` bundle, and
 * removes it when the run ends; first it removes what interrupted runs left. The build itself stays lazy: the first file
 * that needs the bundle builds it, so a run with no served proof pays nothing.
 */
export const setup = async (project: TestProject) => {
  const run = await Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const created = yield* fs.makeTempDirectory({ prefix: ServedBundleRuns.prefixFor(process.pid) })
      yield* ServedBundleRuns.sweep({ root: path.dirname(created), live: yield* TestLeaks.pids, now: yield* Clock.currentTimeMillis })

      return created
    }).pipe(Effect.provide(NodeServices.layer)),
  )
  project.provide('servedBundleRun', run)
  return () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(run, { recursive: true, force: true })
      }).pipe(Effect.provide(NodeServices.layer)),
    )
}
