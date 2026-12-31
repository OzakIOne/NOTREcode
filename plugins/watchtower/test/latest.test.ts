import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { watchtowerPlugin } from '../src/plugin.ts'
import { makeStore } from '../src/store.ts'
import { database, temporaryDirectory } from './harness.ts'

it.effect('the newest scan and report need no sort, even when timestamps tie', () =>
  Effect.gen(function* () {
    const home = yield* temporaryDirectory
    yield* makeKernel([watchtowerPlugin({ home })])
    const sql = yield* SqlClient.SqlClient
    const scans = yield* sql`EXPLAIN QUERY PLAN SELECT id, at FROM watchtower_scans ORDER BY at DESC, rowid DESC LIMIT 1`
    const reports = yield* sql`EXPLAIN QUERY PLAN SELECT id, at, scan_id, featuremap FROM watchtower_reports ORDER BY at DESC, rowid DESC LIMIT 1`
    assert.deepStrictEqual(
      scans.map(row => row.detail),
      ['SCAN watchtower_scans USING INDEX watchtower_scans_by_at'],
    )
    assert.deepStrictEqual(
      reports.map(row => row.detail),
      ['SCAN watchtower_reports USING INDEX watchtower_reports_by_at'],
    )
    yield* sql`INSERT INTO watchtower_scans (id, at) VALUES ('first', 2), ('second', 2), ('older', 1)`
    assert.strictEqual((yield* makeStore(sql).lastScan())?.id, 'second')
  }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
)
