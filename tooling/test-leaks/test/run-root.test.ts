import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Config, Effect, FileSystem, Option, Path } from 'effect'

/**
 * Every unit and system run makes its temporary directories in a root of its own (`tooling/test-leaks/global.ts`), so a
 * directory left in it after the run is that run's leak, however young, and never another shard's or another
 * checkout's. A test reads the root through TMPDIR like any child it spawns.
 */
describe('a test run’s own temporary root', () => {
  it.effect('is where a test’s temporary directory lands', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* Config.option(Config.String('NOTRECODE_TEST_RUN_TMPDIR'))
      assert.isTrue(Option.isSome(root), 'the leak globalSetup names this run’s temporary root')
      const probe = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-run-root-probe-' })
      assert.strictEqual(path.dirname(probe), Option.getOrThrow(root))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
