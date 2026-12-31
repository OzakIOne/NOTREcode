import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { temporaryDatabase, temporaryDatabaseFile, withDatabaseFile } from './database.ts'

describe('the shared SQLite test kit', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('gives every test its own file and removes the directory when that test ends', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const first = yield* Effect.scoped(temporaryDatabaseFile('isolated.db'))
        const second = yield* Effect.scoped(temporaryDatabaseFile('isolated.db'))

        assert.notStrictEqual(first, second, 'two tests must not share one file')
        assert.match(first, /isolated\.db$/u)
        assert.isFalse(yield* fs.exists(first), 'the test scope owns the directory: closing it removes the file')
      }),
    )

    it.effect('builds a layer over a file no other build shares', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const first = yield* Layer.build(temporaryDatabase('layer.db'))
          yield* Effect.provideContext(
            Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => sql`CREATE TABLE marker (x INTEGER)`),
            first,
          )

          const second = yield* Layer.build(temporaryDatabase('layer.db'))
          const marker = yield* Effect.provideContext(
            Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'marker'`),
            second,
          )
          assert.deepStrictEqual(marker, [], 'the second build opened a different file')
        }),
      ),
    )

    it.effect('keeps a named file on disk for the whole effect, so two connections can reopen it', () =>
      withDatabaseFile('restart.db', filename =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          assert.match(filename, /restart\.db$/u)
          assert.isTrue(yield* fs.exists(path.dirname(filename)), 'the directory lives until the effect ends')
        }),
      ),
    )
  })
})
