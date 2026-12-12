import { SqlitePlatform } from '@maocode/storage/platform-sqlite'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { LkgManifest, MigrationRef } from './store.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

const withDatabase = <A, E>(options: { readonly filename: string; readonly use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E> }) =>
  Effect.service(SqlClient.SqlClient).pipe(Effect.flatMap(options.use), Effect.provide(SqlitePlatform.open({ filename: options.filename, readonly: true })))

const noMigrations: ReadonlyArray<MigrationRef> = []

const Row = Schema.Struct({ plugin: Schema.String, id: Schema.String })

/** The `_migrations` rows of a database, opened read-only. A missing file or table is an empty list. */
const readMigrations = (filename: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(filename))) return noMigrations
    return yield* withDatabase({
      filename,
      use: sql =>
        Effect.gen(function* () {
          const tables = yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_migrations'`
          if (tables.length === 0) return noMigrations
          const rows = yield* sql`SELECT plugin, id FROM _migrations ORDER BY plugin, id`
          return yield* Schema.decodeUnknownEffect(Schema.Array(Row))(rows)
        }),
    })
  })

/**
 * Copies a live database through SQLite itself (`VACUUM INTO` on a read-only connection): a consistent snapshot even
 * while another `mao` writes, and the live file is never opened for writing.
 */
const snapshotDatabase = (options: { readonly from: string; readonly to: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(options.to), { recursive: true })
    yield* withDatabase({ filename: options.from, use: sql => sql.unsafe(`VACUUM INTO '${options.to.replaceAll("'", "''")}'`) })
  })

/**
 * Migrations in the data that a build does not know, for the plugins the build does know. Migrations are forward-only:
 * a build older than its data would run against tables it never created. A plugin the build lacks entirely is not a
 * conflict; the build never opens its tables.
 */
const migrationsNewerThan = (options: { readonly data: ReadonlyArray<MigrationRef>; readonly known: ReadonlyArray<MigrationRef> }) => {
  const plugins = new Set(options.known.map(row => row.plugin))
  const known = new Set(options.known.map(row => `${row.plugin}/${row.id}`))
  return options.data.filter(row => plugins.has(row.plugin) && !known.has(`${row.plugin}/${row.id}`))
}

/** Where the installation keeps its database: the runtime's own config resolution, else the default location. */
const liveDatabase = (home: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fallback = path.join(home, 'data', 'maocode.sqlite')
    const runtime = yield* Effect.promise(() => import('@maocode/runtime'))
    return yield* runtime.loadConfig({ project: null }).pipe(
      Effect.map(config => config.sqlite),
      Effect.orElseSucceed(() => fallback),
    )
  })

/**
 * The warning a stored build prints when the installation's data moved past it, with the way out. Empty when compatible.
 */
const dataWarning = (options: { readonly manifest: LkgManifest; readonly data: ReadonlyArray<MigrationRef> }) => {
  const newer = migrationsNewerThan({ data: options.data, known: options.manifest.migrations })
  if (newer.length === 0) return []
  const listed = newer
    .slice(0, 5)
    .map(row => `${row.plugin}/${row.id}`)
    .join(', ')
  return [
    `warning: last known good ${options.manifest.id} is older than this installation's data (${TextKit.plural({ count: newer.length, one: 'newer migration' })}: ${listed}${newer.length > 5 ? ', …' : ''}).`,
    'hint: migrations are forward-only, so plugins with newer tables may fail here. Promote a build that knows them (`mao lkg promote` from a working checkout), or run this one on a separate home: NOTRECODE_HOME=$(mktemp -d) mao-lkg …',
  ]
}

/** The installation's data as the store sees it: migrations, snapshots and compatibility with a stored build. */
export class LkgData {
  static readonly readMigrations = readMigrations
  static readonly snapshotDatabase = snapshotDatabase
  static readonly migrationsNewerThan = migrationsNewerThan
  static readonly liveDatabase = liveDatabase
  static readonly dataWarning = dataWarning
}
