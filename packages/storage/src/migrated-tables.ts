import { SqliteClient } from '@effect/sql-sqlite-node'
import { Array, Clock, Effect, Exit, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type MakeAtOnce, type Migrated, type Migration, migrate, sameStep, transaction } from './index.ts'

const Row = Schema.Record(Schema.String, Schema.NullOr(Schema.Union([Schema.String, Schema.Number, Schema.instanceOf(Uint8Array)])))
const Rows = Schema.Array(Row)

/** What one plugin's migrations leave in a database that holds nothing else. */
interface Made {
  readonly from: Migrated
  readonly tables: ReadonlyArray<string>
  readonly rows: ReadonlyArray<{ readonly table: string; readonly values: Array.NonEmptyReadonlyArray<typeof Row.Type> }>
  /** Indexes, views and triggers, made after the rows so no trigger sees them. */
  readonly rest: ReadonlyArray<string>
}

/** By plugin and step ids, for the life of the process; undefined for a list that has to run step by step. */
const made = new Map<string, Made | undefined>()

const keyOf = (options: Migrated) => `${options.plugin} ${options.migrations.map(step => step.id).join(' ')}`

const Objects = Schema.Array(Schema.Struct({ type: Schema.String, name: Schema.String, sql: Schema.String }))

/** Fails when the list needs what another plugin made, and for what cannot be read back whole: a filled search index, a used counter. */
const read = Effect.fn('migrated tables read')(function* (options: Migrated) {
  const sql = yield* SqlClient.SqlClient
  yield* migrate(options)
  const objects = yield* Schema.decodeUnknownEffect(Objects)(
    yield* sql`SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
      AND name NOT IN ('_migrations', '_migration_cursors')
      AND name NOT IN (SELECT name FROM pragma_table_list WHERE type = 'shadow') ORDER BY rowid`,
  )
  const tables = objects.filter(object => object.type === 'table')
  if ((yield* sql`SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'`).length > 0 && (yield* sql`SELECT 1 FROM sqlite_sequence`).length > 0)
    return yield* Effect.fail('a used counter')
  const rows = yield* Effect.forEach(tables, table =>
    Effect.map(Effect.flatMap(sql`SELECT * FROM ${sql(table.name)}`, Schema.decodeUnknownEffect(Rows)), values => ({ table: table.name, values })),
  )
  const filled = rows.flatMap(({ table, values }) => (Array.isReadonlyArrayNonEmpty(values) ? [{ table, values }] : []))
  if (filled.some(each => /^\s*create\s+virtual/iu.test(tables.find(table => table.name === each.table)?.sql ?? '')))
    return yield* Effect.fail('a filled search index')

  return {
    from: options,
    tables: tables.map(table => table.sql),
    rows: filled,
    rest: objects.filter(object => object.type !== 'table').map(object => object.sql),
  }
})

const learn = Effect.fn('migrated tables learn')(function* (options: Migrated) {
  const alone = SqliteClient.layer({ filename: ':memory:', disableWAL: true })
  const exit = yield* Effect.exit(read(options).pipe(Effect.provide(alone), Effect.scoped))
  const found = Exit.isSuccess(exit) ? exit.value : undefined
  if (found !== undefined && found.tables.length + found.rest.length + found.rows.length === 0)
    return yield* Effect.die(
      new Error(
        `The migrations of ${options.plugin}, run on an empty database, left nothing in it: they write on the client of the boot that declared them. Declare them once at module level and take the SqlClient inside each step.`,
      ),
    )
  made.set(keyOf(options), found)

  return found
})

const put = Effect.fn('migrated tables put')(function* (plugin: string, steps: Array.NonEmptyReadonlyArray<Migration>, what: Made) {
  const sql = yield* SqlClient.SqlClient
  yield* Effect.forEach(what.tables, text => sql.unsafe(text), { discard: true })
  yield* Effect.forEach(what.rows, each => sql`INSERT INTO ${sql(each.table)} ${sql.insert(each.values)}`, { discard: true })
  yield* Effect.forEach(what.rest, text => sql.unsafe(text), { discard: true })
  const at = yield* Clock.currentTimeMillis
  yield* sql`INSERT INTO _migrations ${sql.insert(Array.map(steps, step => ({ plugin, id: step.id, applied_at: at })))}`
})

/**
 * Gives an empty test home the tables a plugin's migrations end with, instead of every step that led there. SQLite reads
 * the whole schema again after each `ALTER TABLE`, so a plugin's 40 steps cost what all the other plugins' tables make
 * them cost: 167 ms for a home (2026-12-31). Here they run once per process, alone in an empty database.
 *
 * A list that fails there (it reads another plugin's tables), or whose tables are already in the home, runs step by step.
 */
export const makeTables: MakeAtOnce = Effect.fn('migrated tables make')(function* (options: Migrated) {
  const { plugin, migrations } = options
  if (!Array.isReadonlyArrayNonEmpty(migrations)) return false
  const key = keyOf(options)
  const known = made.has(key) ? made.get(key) : yield* learn(options)
  // Steps written again for each boot are other steps under the same ids: nothing is known about them.
  const same = known?.from.migrations.every((step, at) => {
    const now = migrations[at]

    return now !== undefined && sameStep(step, now)
  })
  if (known === undefined || same !== true) return false

  return Exit.isSuccess(yield* Effect.exit(transaction(put(plugin, migrations, known))))
})
