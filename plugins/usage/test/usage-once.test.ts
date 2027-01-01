import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type UsageEntry, type UsageRecordInput, usageRecord, usageReport } from '@notrecode/runtime-contracts/usage'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { archiveUsage, pruneArchivedUsage } from '../src/usage-archive.ts'
import { usagePlugin } from '../src/usage-plugin.ts'
import { memoryUsageStore, UsageStore } from '../src/usage-store.ts'
import { sqlUsageStore } from '../src/usage-store-sql.ts'

/** Two readers of one CLI session each see the same report; the name of the report, not the reader, is what is counted. */
const spend: UsageRecordInput = {
  provider: 'scripted',
  model: 'm/a',
  thread: 't1',
  inputTokens: 10,
  outputTokens: 4,
  cachedTokens: 0,
  costMicros: 3,
  measured: true,
}

/** One call the store records, at a time a 30-day archive window reaches: what its `once` name counted. */
const call: UsageEntry = {
  provider: 'scripted',
  model: 'm/a',
  participant: 'agent:a',
  thread: 't1',
  account: null,
  project: null,
  inputTokens: 10,
  outputTokens: 4,
  cachedTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  costMicros: 3,
  measured: true,
  purpose: 'agent',
  outcome: 'succeeded',
  durationMs: null,
  ttftMs: null,
  reason: null,
  at: Date.UTC(2026, 9, 5, 8),
}

const totals = { groupBy: 'thread' } as const

const database = Layer.provideMerge(sqlUsageStore, SqliteClient.layer({ filename: ':memory:' }))

describe('one spend recorded twice', () => {
  it.effect('is counted once by its name and said to be a repeat; a spend without a name always counts', () =>
    Effect.gen(function* () {
      const sql = sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename: ':memory:' })))
      for (const store of [memoryUsageStore, sql])
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([usagePlugin])
          const answers = yield* Effect.forEach(['line-1', 'line-1', 'line-2'], once => kernel.invoke(usageRecord, { ...spend, once }))
          assert.deepStrictEqual(
            answers.map(entry => entry.repeated),
            [undefined, true, undefined],
          )
          yield* kernel.invoke(usageRecord, spend)
          yield* kernel.invoke(usageRecord, spend)
          const report = yield* kernel.invoke(usageReport, totals)
          assert.deepStrictEqual(
            report.groups.map(group => [group.key, group.calls, group.outputTokens]),
            [['t1', 4, 16]],
          )
        }).pipe(Effect.provide(store))
    }),
  )

  it.effect('a name leaves with the call it counted: the same line counts once more after its call is pruned', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-usage-once-' }), 'archive', 'usage')
      const sql = yield* SqlClient.SqlClient
      const store = yield* UsageStore
      const names = sql`SELECT once, call FROM usage_once ORDER BY once`
      const stored = sql`SELECT id FROM usage_entries ORDER BY id`
      assert.isTrue(yield* store.append(call, 'line-1'))
      // A name already recorded adds nothing while its call is stored.
      assert.isFalse(yield* store.append(call, 'line-1'))
      assert.deepStrictEqual(yield* names, [{ once: 'line-1', call: 1 }])
      yield* archiveUsage({ olderThanDays: 30, now: Date.UTC(2026, 11, 20, 12), directory })
      assert.deepStrictEqual(yield* pruneArchivedUsage({ directory }), { segments: 1, deleted: 1 })
      assert.deepStrictEqual(yield* names, [])
      assert.deepStrictEqual(yield* stored, [])
      // The name left with the call it named: the same line counts again, rather than being lost for good.
      assert.isTrue(yield* store.append({ ...call, at: Date.UTC(2026, 11, 19, 8) }, 'line-1'))
      const [again] = yield* stored
      assert.deepStrictEqual(yield* names, [{ once: 'line-1', call: again?.id }])
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('is counted once by two servers on one database file', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-usage-once-' }), 'usage.db')
      const server = Effect.gen(function* () {
        const store = yield* Layer.build(sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename }))))

        return yield* makeKernel([usagePlugin]).pipe(Effect.provideContext(store))
      })
      const servers = [yield* server, yield* server]
      yield* Effect.forEach(servers, kernel => kernel.invoke(usageRecord, { ...spend, once: 'line-1' }), { concurrency: 'unbounded' })
      for (const kernel of servers)
        assert.deepStrictEqual(
          (yield* kernel.invoke(usageReport, totals)).groups.map(group => group.calls),
          [1],
        )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
