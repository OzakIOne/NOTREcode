/**
 * 2026-12-31: `budgets.status` without a thread answers one total, and summed it by reading every `budget_spend` row of the
 * window, so each call grew with the ledger. The hours kept beside the ledger
 * (`spend-hours.ts`) answer the same numbers from a few rows, plus the one hour the window cuts.
 */
import { assert, describe, it } from '@effect/vitest'
import { statementPlans } from '@notrecode/storage/testing'
import { Effect } from 'effect'
import { everyRow, hourMillis, perRow, seeded, start } from './ledger.ts'

/** One subject of each column a budget's scope counts, on the calls `ledger.ts` writes. */
const subjects = [
  { column: 'thread', key: 'thread-2' },
  { column: 'project', key: 'project-1' },
  { column: 'agent', key: 'agent-1' },
  { column: 'participant', key: 'agent:2' },
  { column: 'trigger_id', key: 'trigger-1' },
  { column: 'root_run', key: 'root-7' },
] as const

const answers = (old: { readonly cost: number; readonly tokens: number; readonly calls: number } | undefined) => ({
  costMicros: old?.cost ?? 0,
  tokens: old?.tokens ?? 0,
  calls: old?.calls ?? 0,
})

describe('the spend of one window', () => {
  it.live(
    'answers what summing every row of the window answered, at each edge the windows cut',
    () =>
      seeded(100_000, (store, sql) =>
        Effect.gen(function* () {
          // The epoch, a window start, an hour in, 40 s into an hour, a call's own time, and past the last call.
          const edges = [0, start, start + 23 * hourMillis, start + 23 * hourMillis + 40_000, start + 777 * perRow, start + 100_000 * perRow + 1]
          for (const from of edges) {
            const [old] = yield* everyRow(sql, from)
            assert.deepStrictEqual(yield* store.totals({ column: null, key: null, from }), answers(old))
          }
        }),
      ),
    120_000,
  )

  it.live(
    'answers a subject of every scope a budget counts the same way',
    () =>
      seeded(20_000, (store, sql) =>
        Effect.gen(function* () {
          // 12 s and 345 ms into an hour: the window cuts it, and the hours before it are summed.
          const from = start + 300 * hourMillis + 12_345
          for (const { column, key } of subjects) {
            const [old] = yield* everyRow(sql, from, column, key)
            assert.deepStrictEqual(yield* store.totals({ column, key, from }), answers(old))
          }
        }),
      ),
    120_000,
  )

  it.live(
    'reads a few hours and only the one hour the window cuts, never every row of the window',
    () =>
      seeded(20_000, (store, sql) =>
        Effect.gen(function* () {
          // A window that starts on an hour, as every calendar window does.
          const from = start + 100 * hourMillis
          const plans = yield* statementPlans(sql, store.totals({ column: null, key: null, from }), statement => statement.includes('FROM budget_spend'))
          const steps = plans.flatMap(plan => plan.steps)
          assert.isNotEmpty(steps, 'the total sent no statement')
          assert.isTrue(
            steps.some(step => step.startsWith('SEARCH budget_spend_hours USING PRIMARY KEY (scope=? AND subject=? AND hour>?)')),
            steps.join('\n'),
          )
          // The window's own rows no longer bound the read: one hour of the ledger does.
          assert.isTrue(
            steps.some(step => /^SEARCH budget_spend USING (?:COVERING )?INDEX budget_spend_at \(at>\? AND at<\?\)/u.test(step)),
            steps.join('\n'),
          )
          assert.isFalse(
            steps.some(step => /^SCAN budget_spend\b/u.test(step)),
            steps.join('\n'),
          )
          assert.isFalse(
            steps.some(step => /INDEX budget_spend_at \(at>\?\)/u.test(step)),
            steps.join('\n'),
          )

          const [cut] = yield* sql<{ readonly rows: number }>`SELECT COUNT(*) AS rows FROM budget_spend
            WHERE at >= ${from} AND at < ${from + hourMillis}`
          const [window] = yield* sql<{ readonly rows: number }>`SELECT COUNT(*) AS rows FROM budget_spend WHERE at >= ${from}`
          assert.isAtMost(cut?.rows ?? Number.POSITIVE_INFINITY, 200, 'the hour it reads is a small share of the window')
          assert.isAtLeast(window?.rows ?? 0, 5_000)
        }),
      ),
    120_000,
  )
})
