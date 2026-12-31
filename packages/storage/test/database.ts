import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path, type PlatformError, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'

/** The SQLite test platform, for a test that opens a specific file instead of the kit's fresh one. */
export { SqlitePlatform }

/**
 * A fresh SQLite file per test: its filename, inside a temporary directory the test's scope removes. The `.db` name is
 * the only thing a caller chooses, so a change to the scoping or the pragmas lands here instead of in every suite.
 */
export const temporaryDatabaseFile = (name: string): Effect.Effect<string, PlatformError.PlatformError, Scope.Scope> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return path.join(yield* fs.makeTempDirectoryScoped(), name)
  }).pipe(Effect.provide(NodeServices.layer))

/** A layer over a fresh SQLite file, for the test that provides it. */
export const temporaryDatabase = (name: string): Layer.Layer<SqlClient.SqlClient, PlatformError.PlatformError | SqlError> =>
  Layer.unwrap(Effect.map(temporaryDatabaseFile(name), filename => SqlitePlatform.node({ filename })))

/** Runs `use` on a fresh database file that stays on disk for the whole effect, including any kernel restarted on it. */
export const withDatabaseFile = <A, E>(
  name: string,
  use: (filename: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.scoped(
    Effect.gen(function* () {
      return yield* use(yield* temporaryDatabaseFile(name))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
