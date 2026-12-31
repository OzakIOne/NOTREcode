import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { madeAtOnce, type Migration, migrate } from '@notrecode/storage'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeTables } from '../src/migrated-tables.ts'

/** A step that runs these statements, and how often it ran. */
const step = (id: string, ...statements: ReadonlyArray<string>) => {
  const ran = { times: 0 }
  const migration: Migration = {
    id,
    run: Effect.gen(function* () {
      ran.times += 1
      const sql = yield* SqlClient.SqlClient
      yield* Effect.forEach(statements, text => sql.unsafe(text), { discard: true })
    }),
  }

  return { ran, migration }
}

/** One empty home whose plugins' lists are made at once where that is possible. */
const home = <A, E>(use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    madeAtOnce(sql, makeTables)

    return yield* use(sql)
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:', disableWAL: true })))

const objects = (sql: SqlClient.SqlClient) =>
  Effect.map(sql<{ readonly name: string }>`SELECT name FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name`, rows =>
    rows.map(row => row.name),
  )

describe('the tables a list of migrations ends with', () => {
  it.effect('are made in each home with their rows, and the steps run once for all of them', () =>
    Effect.gen(function* () {
      const made = step(
        '001-notes',
        'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL, raw BLOB)',
        "INSERT INTO notes VALUES (7, 'kept', x'01ff')",
      )
      const changed = step(
        '002-seen',
        'ALTER TABLE notes ADD COLUMN seen INTEGER NOT NULL DEFAULT 3',
        'CREATE INDEX notes_seen ON notes (seen)',
        'CREATE TABLE log (id INTEGER)',
        'CREATE TRIGGER notes_log AFTER INSERT ON notes BEGIN INSERT INTO log VALUES (new.id); END',
      )
      const list = { plugin: 'tables-kept', migrations: [made.migration, changed.migration] }
      for (const _ of [1, 2, 3]) {
        const found = yield* home(sql =>
          Effect.gen(function* () {
            assert.deepStrictEqual(yield* migrate(list), ['001-notes', '002-seen'])
            assert.deepStrictEqual(yield* migrate(list), [], 'the steps are on record')
            assert.deepStrictEqual(yield* sql`SELECT * FROM log`, [], 'the trigger did not see the rows a step wrote before it')

            return { objects: yield* objects(sql), rows: yield* sql`SELECT * FROM notes` }
          }),
        )
        assert.deepStrictEqual(found, {
          objects: ['log', 'notes', 'notes_log', 'notes_seen'],
          rows: [{ id: 7, body: 'kept', raw: Uint8Array.of(1, 255), seen: 3 }],
        })
      }
      assert.deepStrictEqual([made.ran.times, changed.ran.times], [1, 1])
    }),
  )

  it.effect('are left to the steps when another plugin made a table they need', () =>
    Effect.gen(function* () {
      const first = step('001-base', 'CREATE TABLE base (id INTEGER)', 'INSERT INTO base VALUES (1)')
      const reads = step('001-copy', 'CREATE TABLE copied AS SELECT id FROM base')
      for (const _ of [1, 2]) {
        const rows = yield* home(sql =>
          Effect.gen(function* () {
            yield* migrate({ plugin: 'tables-base', migrations: [first.migration] })
            assert.deepStrictEqual(yield* migrate({ plugin: 'tables-reader', migrations: [reads.migration] }), ['001-copy'])

            return yield* sql`SELECT id FROM copied`
          }),
        )
        assert.deepStrictEqual(rows, [{ id: 1 }])
      }
      assert.strictEqual(reads.ran.times, 3, 'tried alone once, then once in each home')
    }),
  )

  it.effect('are left to the steps when a table of that name is there, and nothing of the attempt stays', () =>
    Effect.gen(function* () {
      const mine = step('001-both', 'CREATE TABLE IF NOT EXISTS early (id INTEGER)', 'CREATE TABLE IF NOT EXISTS shared (id INTEGER)')
      const found = yield* home(sql =>
        Effect.gen(function* () {
          yield* sql`CREATE TABLE shared (id INTEGER, older TEXT)`
          assert.deepStrictEqual(yield* migrate({ plugin: 'tables-shared', migrations: [mine.migration] }), ['001-both'])

          return { objects: yield* objects(sql), columns: yield* sql`SELECT name FROM pragma_table_info('shared')` }
        }),
      )
      assert.deepStrictEqual(found, { objects: ['early', 'shared'], columns: [{ name: 'id' }, { name: 'older' }] })
    }),
  )

  it.effect('are left to the steps for a filled search index and a used counter, and an empty search index is made', () =>
    Effect.gen(function* () {
      const cases = [
        { plugin: 'tables-filled-index', text: ['CREATE VIRTUAL TABLE words USING fts5(text)', "INSERT INTO words VALUES ('found')"], ran: 2 },
        {
          plugin: 'tables-counter',
          text: ['CREATE TABLE words (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT)', "INSERT INTO words (text) VALUES ('found')"],
          ran: 2,
        },
        { plugin: 'tables-empty-index', text: ['CREATE VIRTUAL TABLE words USING fts5(text)'], ran: 1 },
      ]
      for (const { plugin, text, ran } of cases) {
        const filled = step('001-words', ...text)
        const found = yield* home(sql => Effect.andThen(migrate({ plugin, migrations: [filled.migration] }), sql`SELECT text FROM words`))
        assert.deepStrictEqual(found, text.length === 2 ? [{ text: 'found' }] : [], plugin)
        assert.strictEqual(filled.ran.times, ran, plugin)
      }
    }),
  )

  it.effect('are not taken from steps written again under the same ids', () =>
    Effect.gen(function* () {
      const tablesOf = (table: string) =>
        home(sql =>
          Effect.andThen(migrate({ plugin: 'tables-again', migrations: [step('001-one', `CREATE TABLE ${table} (id INTEGER)`).migration] }), objects(sql)),
        )
      assert.deepStrictEqual([yield* tablesOf('one'), yield* tablesOf('other')], [['one'], ['other']])
    }),
  )

  it.effect('a second list of a plugin is made at once too', () =>
    Effect.gen(function* () {
      const [one, two] = [step('001-one', 'CREATE TABLE one (id INTEGER)'), step('010-two', 'CREATE TABLE two (id INTEGER)')]
      for (const _ of [1, 2])
        assert.deepStrictEqual(
          yield* home(sql =>
            migrate({ plugin: 'tables-lists', migrations: [one.migration] }).pipe(
              Effect.andThen(migrate({ plugin: 'tables-lists', migrations: [two.migration] })),
              Effect.andThen(objects(sql)),
            ),
          ),
          ['one', 'two'],
        )
      assert.deepStrictEqual([one.ran.times, two.ran.times], [1, 1])
    }),
  )

  it.effect('are nothing for a plugin with an empty list', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* home(sql => Effect.andThen(migrate({ plugin: 'tables-none', migrations: [] }), objects(sql))), [])
    }),
  )
})
