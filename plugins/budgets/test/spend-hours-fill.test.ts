/**
 * The calls a ledger holds before its hours exist are copied into them by the migration, a range of sequences at a time,
 * with a marker that says which ones the copy still owns. These are that copy's rules, and what the hours cost in rows.
 */
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { SpendHours } from '../src/spend-hours.ts'
import { everyRow, hourMillis, hours, ledger, scopes, seeded, start } from './ledger.ts'

/** Puts the ledger back the way the migration finds it: no hours yet, the marker holding what it has to copy. */
const rewind = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    yield* sql`DELETE FROM budget_spend_hours`
    yield* sql`INSERT INTO budget_spend_hours_fill (bound, filled) SELECT MAX(seq), 0 FROM budget_spend`
  })

/** Every scope's hours against the calls they add up. */
const sameAsTheLedger = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    for (const { scope, column } of scopes) assert.deepStrictEqual(yield* hours(sql)(scope), yield* ledger(sql)(column))
  })

describe('the calls a ledger stored before its hours', () => {
  it.live(
    'adds up each call it found exactly once, and takes over from the marker when it is done',
    () =>
      seeded(1_000, (store, sql) =>
        Effect.gen(function* () {
          yield* rewind(sql)
          // A call corrected while it is not in the hours yet: the copy must count it once, at what it says by then.
          yield* sql`UPDATE budget_spend SET cost_micros = cost_micros + 1_000 WHERE seq = (SELECT MAX(seq) FROM budget_spend)`
          yield* SpendHours.fill({ after: 0, upTo: 500 })
          yield* SpendHours.fill({ after: 500, upTo: 200_000 })
          assert.deepStrictEqual(yield* sql`SELECT bound, filled FROM budget_spend_hours_fill`, [], 'the marker is gone once the copy is done')
          yield* sameAsTheLedger(sql)
          for (const from of [start, start + 7 * hourMillis + 3_000]) {
            const [old] = yield* everyRow(sql, from)
            assert.deepStrictEqual(yield* store.totals({ column: null, key: null, from }), {
              costMicros: old?.cost ?? 0,
              tokens: old?.tokens ?? 0,
              calls: old?.calls ?? 0,
            })
          }

          // With no marker left, a correction moves the hours the call belongs to.
          yield* sql`UPDATE budget_spend SET cost_micros = cost_micros + 7, tokens = tokens + 2 WHERE seq = 500`
          yield* sameAsTheLedger(sql)
        }),
      ),
    120_000,
  )

  it.live(
    'keeps one row per hour and subject, far fewer than the calls they add up',
    () =>
      seeded(20_000, (_store, sql) =>
        Effect.gen(function* () {
          const [kept] = yield* sql<{ readonly rows: number }>`SELECT COUNT(*) AS rows FROM budget_spend_hours`
          const [calls] = yield* sql<{ readonly rows: number }>`SELECT COUNT(*) AS rows FROM budget_spend`
          assert.isBelow(kept?.rows ?? Number.POSITIVE_INFINITY, calls?.rows ?? 0, 'one row per hour and subject, not one per call')
        }),
      ),
    120_000,
  )
})
