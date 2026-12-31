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
 * is scoped to an owner: the installation (one value for the whole install) or a project, thread or person by id. Export and removal, and the read-only agent query come in later slices (plan 40 K3 to K4).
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

class PluginKvFailure extends Schema.TaggedError<PluginKvFailure>()('PluginKvFailure', {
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

interface PluginKv {
  readonly get: (input: PluginKvKeyInput) => Effect.Effect<Option.Option<Schema.Json>, PluginKvFailure>
  readonly set: (input: PluginKvSetInput) => Effect.Effect<void, PluginKvFailure | PluginKvQuotaExceeded>
  readonly delete: (input: PluginKvKeyInput) => Effect.Effect<void, PluginKvFailure>
  readonly scan: (input: PluginKvScanInput) => Effect.Effect<PluginKvPage, PluginKvFailure>
}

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
