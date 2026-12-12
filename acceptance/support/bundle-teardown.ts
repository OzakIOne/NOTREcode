import * as NodeServices from '@effect/platform-node/NodeServices'
import { Config, Effect, FileSystem, Option, Path } from 'effect'
import { buildRunBundle } from '../test/support/bundle.ts'

/**
 * The acceptance run's one `mao` bundle is built here, before any test file starts, and removed when the run ends.
 *
 * Both halves need `NOTRECODE_ACCEPTANCE_RUN`, which `vitest.config.ts` puts on this process's env as well as on every
 * worker's: `vitest.config.ts`'s `test.env` reaches the workers only, so a teardown that read it alone found nothing and
 * every run left its bundle behind, and a build inside a test file paid the build out of that file's own timeout. It is
 * keyed by the run, so this run never removes another run's bundle.
 */
export const setup = () => Effect.runPromise(buildRunBundle.pipe(Effect.provide(NodeServices.layer), Effect.asVoid))

/** Removes this run's bundle, if it is still there. */
export const teardown = async () => {
  const stamp = Option.getOrUndefined(await Effect.runPromise(Config.option(Config.String('NOTRECODE_ACCEPTANCE_RUN'))))
  if (stamp === undefined) return
  await Effect.runPromise(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      yield* fs.remove(path.join(path.resolve(import.meta.dirname, '..', '.runtime', `cli-${stamp}`)), { recursive: true, force: true })
    }).pipe(Effect.provide(NodeServices.layer)),
  )
}
