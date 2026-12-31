import { temporaryDatabase, withDatabaseFile as withFreshDatabase } from '@notrecode/storage-test/database'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, type FileSystem, Layer, type Path, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'

/** A fresh SQLite file per test; scoped to the test that created it. */
export const database = temporaryDatabase('prompts.db')

/** A connection to a file the test chose, so a second kernel can reopen the same library. */
export const databaseAt = (filename: string): Layer.Layer<SqlClient.SqlClient, SqlError> => SqlitePlatform.node({ filename })

/** Runs `use` on a fresh database file that stays on disk for the whole effect, including any kernel restarted on it. */
export const withDatabaseFile = <A, E>(use: (filename: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  withFreshDatabase('prompts.db', use)
