import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Duration, Effect, FileSystem, Path } from 'effect'
import { Land } from '../jj.ts'

describe('landing writes', () => {
  it.effect('checks the index lock before jj can even open the repository', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const cwd = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(cwd, '.git'))
      const lock = path.join(cwd, '.git', 'index.lock')
      yield* fs.writeFileString(lock, 'held')
      const error = yield* Effect.flip(Land.describe({ cwd, retries: 1, retryDelay: Duration.zero }, '@-', 'feat: parent'))
      assert.include(error.message, 'index.lock')
      assert.include(error.message, 'not started')
      assert.strictEqual(yield* fs.readFileString(lock), 'held')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
