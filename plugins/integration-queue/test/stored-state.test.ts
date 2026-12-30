import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { ChecksOutput } from '../src/plugin.ts'
import { makeEntryStore } from '../src/store.ts'
import { boot, database, platform, seededEntry, seedEntries } from './harness.ts'

/**
 * What an installation written before the result cache plugin left on disk must still read. The cache plugin is gone;
 * its stored data is not: a queue entry's note, a gate answer kept by a durable run, and the cache's own table in the
 * same database file all stay as they were, and the queue starts on that file without the plugin.
 */

/** Runs `effect` with a SQL client on `filename`, so a test writes the rows an earlier build wrote. */
const withSql = <A, E>(filename: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.scoped(effect.pipe(Effect.provide(SqlitePlatform.node({ filename }))))

describe('stored state from before the result cache plugin', () => {
  it.live('a queue entry noted "cached from m1" still reads with that note', () =>
    Effect.gen(function* () {
      const filename = yield* database
      // Booting creates the queue's tables; the entry is then written the way the queue wrote it before the cache left.
      yield* boot({ filename })
      const entry = { ...seededEntry({ id: 'stored-m1-entry', thread: 'thread-stored' }), status: 'landed' as const, note: 'cached from m1' }
      yield* seedEntries(filename, [entry])
      const read = yield* withSql(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          return yield* makeEntryStore(sql).get('stored-m1-entry')
        }),
      )
      assert.strictEqual(read?.note, 'cached from m1', 'the note the entry was settled with reads back unchanged')
      assert.strictEqual(read?.status, 'landed')
    }).pipe(Effect.provide(platform)),
  )

  it('a gate answer stored with cachedFrom still decodes, and the field is dropped', () => {
    const stored = {
      verdict: 'passed',
      checkRunId: 'run-from-m1',
      reason: 'cached from m1',
      cachedFrom: 'm1',
      flaky: [],
      failed: [],
      firstLine: '',
      advice: null,
      rerun: null,
    }
    const decoded = Schema.decodeUnknownSync(ChecksOutput)(stored)
    assert.strictEqual(decoded.verdict, 'passed')
    assert.strictEqual(decoded.checkRunId, 'run-from-m1')
    assert.isFalse('cachedFrom' in decoded, 'the field no longer exists in the answer the queue reads')
  })

  it('a gate answer stored with the removed topCommit field still decodes, and the field is dropped', () => {
    const stored = {
      verdict: 'passed',
      checkRunId: 'run-with-top-commit',
      reason: '',
      topCommit: 'a1b2c3d4e5f6',
      flaky: [],
      failed: [],
      firstLine: '',
      advice: null,
      rerun: null,
    }
    const decoded = Schema.decodeUnknownSync(ChecksOutput)(stored)
    assert.strictEqual(decoded.checkRunId, 'run-with-top-commit')
    assert.isFalse('topCommit' in decoded, 'the field no longer exists in the answer the queue reads')
  })

  it.live('a database that held the cache table starts the queue without the plugin, and the table is untouched', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-stored-cache-' }), 'queue.db')
      // The table and row the cache plugin wrote (its migrations 001 and 002), created as they were.
      yield* withSql(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`CREATE TABLE cache_entries (key TEXT PRIMARY KEY, body TEXT NOT NULL, stored_at INTEGER NOT NULL, seq INTEGER NOT NULL DEFAULT 0)`
          yield* sql`INSERT INTO cache_entries (key, body, stored_at, seq) VALUES ('kept-key', '{"ok":true}', 1798000000000, 7)`
        }),
      )
      yield* boot({ filename })
      const rows = yield* withSql(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          return yield* sql<{ readonly key: string; readonly body: string; readonly seq: number }>`SELECT key, body, seq FROM cache_entries`
        }),
      )
      assert.deepStrictEqual(rows, [{ key: 'kept-key', body: '{"ok":true}', seq: 7 }], 'the row written before the removal is still there, byte for byte')
    }).pipe(Effect.provide(platform)),
  )
})
