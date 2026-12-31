import { isSqlError } from 'effect/sql/SqlError'
import { callerIsPerson, callerRootedAtOwner, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Clock, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Migration, migrate, PluginKvQuotaBytes } from './index.ts'

/**
 * A small key-value store a plugin keeps its few values in (a last choice, a cache of names, a list of snippets), so a
 * small plugin does not write its own tables or migrations for a handful of keys. It is for values a plugin reads back
 * on its own: there is no live fan-out, and a plugin that needs live sharing between open views uses a shared panel
 * instead. Values are JSON; keys are strings; `scan` pages through one prefix in key order.
 *
 * `makePluginKv(plugin)` returns a handle bound to that plugin's id, so no call names another plugin's keys. Every value
 * is scoped to an owner: the installation (one value for the whole install) or a project, thread or person by id. Administrative transfers stay separate from the plugin handle.
 */

/** What a plugin's value is stored under: the installation as a whole, or one project, thread or person. */
export const PluginKvOwner = Schema.Union([
  Schema.Struct({ scope: Schema.Literal('installation') }),
  Schema.Struct({ scope: Schema.Literals(['project', 'thread', 'person']), id: Schema.String }),
])
export type PluginKvOwner = typeof PluginKvOwner.Type

/** One stored value and its key. */
interface PluginKvEntry {
  readonly key: string
  readonly value: Schema.Json
}

/** A page of a prefix scan. `next` is the last key returned when more keys remain, and is absent on the last page. */
interface PluginKvPage {
  readonly entries: ReadonlyArray<PluginKvEntry>
  readonly next?: string
}

export class PluginKvFailure extends Schema.TaggedError<PluginKvFailure>()('PluginKvFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class PluginKvQuotaExceeded extends Schema.TaggedError<PluginKvQuotaExceeded>()('PluginKvQuotaExceeded', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const decodeUsage = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ bytes: Schema.Int })]))

const hint = 'Run the call again. If it keeps failing, run `notre doctor` to check the database.'

const failed = (what: string) => (error: { readonly message: string }) =>
  new PluginKvFailure({ message: `the plugin key-value store could not ${what}: ${error.message}`, hint })

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-plugin-kv',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE plugin_kv (plugin TEXT NOT NULL, scope TEXT NOT NULL, owner TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (plugin, scope, owner, key))`,
      ),
    ),
  },
]

const Row = Schema.Struct({ key: Schema.String, value: Schema.String })
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const decodeOwner = Schema.decodeUnknownEffect(PluginKvOwner)
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))
const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Json))

/** The owner as the table stores it: the installation has scope `installation` and an empty owner id. */
const columnsOf = (owner: PluginKvOwner) =>
  decodeOwner(owner).pipe(
    Effect.mapError(failed('read the owner')),
    Effect.map(decoded => (decoded.scope === 'installation' ? { scope: decoded.scope, owner: '' } : { scope: decoded.scope, owner: decoded.id })),
  )

const decodeStored = (value: string) => decodeJson(value).pipe(Effect.mapError(failed('read a stored value')))

export interface PluginKvKeyInput {
  readonly owner: PluginKvOwner
  readonly key: string
}

export interface PluginKvSetInput extends PluginKvKeyInput {
  readonly value: Schema.Json
}

export interface PluginKvScanInput {
  readonly owner: PluginKvOwner
  readonly prefix: string
  readonly after?: string | undefined
  readonly limit?: number | undefined
}

export interface PluginKv {
  readonly get: (input: PluginKvKeyInput) => Effect.Effect<Option.Option<Schema.Json>, PluginKvFailure>
  readonly set: (input: PluginKvSetInput) => Effect.Effect<void, PluginKvFailure | PluginKvQuotaExceeded>
  readonly delete: (input: PluginKvKeyInput) => Effect.Effect<void, PluginKvFailure>
  readonly scan: (input: PluginKvScanInput) => Effect.Effect<PluginKvPage, PluginKvFailure>
}

const checkOwner = Effect.fn('plugin-kv guard')(function* (owner: PluginKvOwner) {
  const { scope, participant } = yield* CurrentInvocation
  const allowed =
    owner.scope === 'installation'
      ? (yield* callerIsPerson) && (yield* callerRootedAtOwner)
      : owner.scope === 'person'
        ? owner.id === (scope.user ?? (participant.kind === 'human' ? participant.id : undefined))
        : owner.id === scope[owner.scope]
  if (!allowed)
    return yield* new PluginKvFailure({
      message: 'This owner is outside the current call.',
      hint: 'Choose your own person, current project or current thread.',
    })
})

/** Capture the database at setup, never the setup invocation. Open the table only on first use. */
export const pluginKvBinder = Effect.gen(function* () {
  const connection = yield* Effect.serviceOption(SqlClient.SqlClient)
  const quota = yield* PluginKvQuotaBytes

  return (plugin: string) =>
    Effect.gen(function* () {
      const open = yield* Effect.cached(
        Option.isNone(connection)
          ? Effect.fail(new PluginKvFailure({ message: 'Plugin storage is unavailable.', hint: 'Retry on the server with storage enabled.' }))
          : makePluginKv(plugin).pipe(Effect.provideService(SqlClient.SqlClient, connection.value), Effect.provideService(PluginKvQuotaBytes, quota)),
      )
      const access = (owner: PluginKvOwner) => Effect.andThen(checkOwner(owner), open)
      const store: PluginKv = {
        get: input => Effect.flatMap(access(input.owner), kv => kv.get(input)),
        scan: input => Effect.flatMap(access(input.owner), kv => kv.scan(input)),
        set: input => Effect.flatMap(access(input.owner), kv => kv.set(input)),
        delete: input => Effect.flatMap(access(input.owner), kv => kv.delete(input)),
      }

      return store
    })
})

const defaultPageSize = 100
const maxPageSize = 1000

/**
 * A handle to `plugin`'s values in this database, after its table is in place. Opening a second handle, for the same
 * plugin or another one, runs nothing new: the migration is recorded once for the whole store.
 */
export const makePluginKv = Effect.fn('plugin-kv open')(function* (plugin: string) {
  const sql = yield* SqlClient.SqlClient
  const quota = yield* PluginKvQuotaBytes
  yield* migrate({ plugin: 'plugin-kv', migrations }).pipe(Effect.mapError(failed('open its table')))

  const kv: PluginKv = {
    get: Effect.fn('plugin-kv get')(function* (input: PluginKvKeyInput) {
      const where = yield* columnsOf(input.owner)
      const rows = yield* sql<{ readonly key: string; readonly value: string }>`SELECT key, value FROM plugin_kv
          WHERE plugin = ${plugin} AND scope = ${where.scope} AND owner = ${where.owner} AND key = ${input.key}`.pipe(Effect.mapError(failed('read a value')))
      const [row] = yield* decodeRows(rows).pipe(Effect.mapError(failed('read a value')))

      return row === undefined ? Option.none() : Option.some(yield* decodeStored(row.value))
    }),

    set: Effect.fn('plugin-kv set')(function* (input: PluginKvSetInput) {
      const where = yield* columnsOf(input.owner)
      const text = yield* encodeJson(input.value).pipe(Effect.mapError(failed('encode a value')))
      const updatedAt = yield* Clock.currentTimeMillis
      // Measure after the upsert so a replacement counts once. Failing here rolls back the entire write.
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO plugin_kv (plugin, scope, owner, key, value, updated_at)
            VALUES (${plugin}, ${where.scope}, ${where.owner}, ${input.key}, ${text}, ${updatedAt})
            ON CONFLICT (plugin, scope, owner, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            const rows = yield* sql`SELECT SUM(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))) AS bytes
            FROM plugin_kv WHERE plugin = ${plugin}`
            const [usage] = yield* decodeUsage(rows)
            if (usage.bytes > quota) {
              const recovery = 'Raise the plugin storage limit (storage.pluginKvQuotaBytes) or delete stored values and try again.'

              return yield* new PluginKvQuotaExceeded({ message: `${plugin} exceeds its ${quota}-byte storage limit. ${recovery}`, hint: recovery })
            }
          }),
        )
        .pipe(Effect.mapError(error => (error._tag === 'PluginKvQuotaExceeded' ? error : failed('write a value')(error))))
    }),

    delete: Effect.fn('plugin-kv delete')(function* (input: PluginKvKeyInput) {
      const where = yield* columnsOf(input.owner)
      yield* sql`DELETE FROM plugin_kv
          WHERE plugin = ${plugin} AND scope = ${where.scope} AND owner = ${where.owner} AND key = ${input.key}`.pipe(
        Effect.mapError(failed('delete a value')),
        Effect.asVoid,
      )
    }),

    scan: Effect.fn('plugin-kv scan')(function* (input: PluginKvScanInput) {
      const where = yield* columnsOf(input.owner)
      const pageSize = Math.min(Math.max(Math.trunc(input.limit ?? defaultPageSize), 1), maxPageSize)
      // One extra row tells whether more keys follow. The prefix test is exact: `substr` compares characters, where a
      // LIKE pattern would read `%` and `_` as wildcards. `key >= prefix` lets the primary key bound the read.
      const rows = yield* sql<{ readonly key: string; readonly value: string }>`SELECT key, value FROM plugin_kv
          WHERE plugin = ${plugin} AND scope = ${where.scope} AND owner = ${where.owner}
            AND key >= ${input.prefix} AND substr(key, 1, length(${input.prefix})) = ${input.prefix}
            AND (${input.after ?? null} IS NULL OR key > ${input.after ?? null})
          ORDER BY key LIMIT ${pageSize + 1}`.pipe(Effect.mapError(failed('scan keys')))
      const decoded = yield* decodeRows(rows).pipe(Effect.mapError(failed('scan keys')))
      const page = decoded.slice(0, pageSize)
      const entries = yield* Effect.forEach(page, row => decodeStored(row.value).pipe(Effect.map(value => ({ key: row.key, value }))))
      const last = page.at(-1)

      return decoded.length > pageSize && last !== undefined ? { entries, next: last.key } : { entries }
    }),
  }

  return kv
})

export const PluginKvData = Schema.Array(
  Schema.Struct({
    plugin: Schema.String,
    owner: PluginKvOwner,
    key: Schema.String,
    value: Schema.Json,
  }),
)

/** Administrative operations span owners. Keep them off the handle given to a plugin.
 * Reads must not create the table in a home that has never used the store. */
export const pluginKvTransfer = Effect.gen(function* () {
  const connection = yield* Effect.serviceOption(SqlClient.SqlClient)
  const quota = yield* PluginKvQuotaBytes
  const unavailable = new PluginKvFailure({ message: 'Plugin storage is unavailable.', hint: 'Retry on the server with storage enabled.' })
  const exists = Effect.gen(function* () {
    if (Option.isNone(connection)) return false
    const sql = connection.value
    const rows = yield* sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name='plugin_kv'`.pipe(Effect.mapError(failed('inspect the table')))

    return rows.length > 0
  })

  return {
    export: Effect.fn('plugin-kv export')(function* (plugins?: ReadonlyArray<string>) {
      if (Option.isNone(connection) || !(yield* exists)) return []
      const sql = connection.value
      const rows = yield* sql<{
        plugin: string
        scope: string
        owner: string
        key: string
        value: string
      }>`SELECT plugin,scope,owner,key,value FROM plugin_kv ORDER BY plugin,scope,owner,key`.pipe(Effect.mapError(failed('export values')))

      return yield* Effect.forEach(
        rows.filter(row => plugins === undefined || plugins.includes(row.plugin)),
        row =>
          Effect.gen(function* () {
            const owner = yield* decodeOwner({ scope: row.scope, id: row.owner }).pipe(Effect.mapError(failed('read the owner')))

            return { plugin: row.plugin, owner, key: row.key, value: yield* decodeStored(row.value) }
          }),
      )
    }),
    import: Effect.fn('plugin-kv import')(function* <A, E, R>(data: typeof PluginKvData.Type, commit: Effect.Effect<A, E, R>) {
      if (!data.length) return yield* commit
      if (Option.isNone(connection)) return yield* unavailable
      const sql = connection.value
      const stores = new Map<string, PluginKv>()
      for (const { plugin } of data)
        if (!stores.has(plugin))
          stores.set(
            plugin,
            yield* makePluginKv(plugin).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.provideService(PluginKvQuotaBytes, quota)),
          )
      return yield* sql
        .withTransaction(
          Effect.andThen(
            Effect.forEach(
              data,
              row =>
                Effect.gen(function* () {
                  const store = stores.get(row.plugin)
                  if (store === undefined) return yield* unavailable
                  yield* store.set(row)
                }),
              { discard: true },
            ),
            commit,
          ),
        )
        .pipe(Effect.mapError(error => (isSqlError(error) ? failed('import values')(error) : error)))
    }),
    remove: Effect.fn('plugin-kv removal')(function* (input: { readonly id: string; readonly deleteData?: boolean }) {
      if (Option.isNone(connection)) {
        if (input.deleteData === true) return yield* unavailable
        return { count: null, deleted: false }
      }
      if (!(yield* exists)) return { count: 0, deleted: false }
      const sql = connection.value
      const deleted = input.deleteData === true
      const rows = yield* (
        deleted ? sql`DELETE FROM plugin_kv WHERE plugin=${input.id} RETURNING 1` : sql`SELECT 1 FROM plugin_kv WHERE plugin=${input.id}`
      ).pipe(Effect.mapError(failed('inspect or remove keys')))

      return { count: rows.length, deleted }
    }),
  }
})
