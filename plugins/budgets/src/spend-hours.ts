import { type Migration, rewriteInBatches } from '@notrecode/storage'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * `budget_spend_hours`: what the ledger adds up to, one row for each hour and subject a budget can count. `budgets.status`
 * answers a window by summing one row per hour of it (`store.totals`) instead of reading every call in it through
 * `budget_spend_at`, which grows with the ledger and ran for every `budgets.status` call.
 *
 * The triggers below carry every write of the ledger over, so nothing that writes a call has to know this table: an
 * insert, a correction of its amounts and a run's move to the root of its tree all land in the hour and subject they
 * belong to, in the same transaction. A call's attribution can change after it was written (`putLink`), so a change takes
 * the amounts out of the buckets it left and puts them in the ones it moved to.
 *
 * The ledger already holds calls when this table is made: `fill` copies them a range of sequences at a time, and the
 * marker in `budget_spend_hours_fill` says which rows are still the fill's. A row at or below `bound` is the fill's until
 * `filled` passes it, so a correction it has not copied yet is counted once, at what it says by then; a row after `bound`
 * landed while the triggers existed and is theirs from its first change. The marker is deleted when the fill is done, and
 * every row is the triggers' from then on.
 */

export const hourMillis = 3_600_000

const fillPlace = 'budget_spend_hours_fill'

/** The whole ledger, then one bucket for each column a budget's scope counts. */
const buckets = [
  { scope: 'installation', column: null },
  { scope: 'project', column: 'project' },
  { scope: 'thread', column: 'thread' },
  { scope: 'agent', column: 'agent' },
  { scope: 'participant', column: 'participant' },
  { scope: 'trigger_id', column: 'trigger_id' },
  { scope: 'root_run', column: 'root_run' },
] as const

/** The bucket a total reads: the whole ledger, or one subject of one column. */
export const bucketOf = (column: string | null, key: string | null) =>
  column === null || key === null ? { scope: 'installation', subject: '' } : { scope: column, subject: key }

const summed = 'cost_micros = cost_micros + excluded.cost_micros, tokens = tokens + excluded.tokens, calls = calls + excluded.calls'

/** A row is in the buckets: the fill copied it, or it landed after the fill's bound and never will be. */
const inBuckets = (row: 'NEW' | 'OLD') =>
  `NOT EXISTS (SELECT 1 FROM ${fillPlace}) OR ${row}.seq <= (SELECT filled FROM ${fillPlace}) OR ${row}.seq > (SELECT bound FROM ${fillPlace})`

/** A row landed while the triggers existed: the fill never copies it, so a trigger counts it from its first change. */
const afterTheFill = (row: 'NEW' | 'OLD') => `NOT EXISTS (SELECT 1 FROM ${fillPlace}) OR ${row}.seq > (SELECT bound FROM ${fillPlace})`

/** What one bucket adds for one row of the ledger; `sign` -1 takes a row's amounts out again. */
const bucketStatement = (input: { readonly bucket: (typeof buckets)[number]; readonly row: 'NEW' | 'OLD'; readonly sign: 1 | -1; readonly when: string }) => {
  const { bucket, row, sign, when } = input

  return `INSERT INTO budget_spend_hours (scope, subject, hour, cost_micros, tokens, calls)
    SELECT '${bucket.scope}', ${bucket.column === null ? "''" : `${row}.${bucket.column}`}, ${row}.at / ${hourMillis},
      ${sign} * ${row}.cost_micros, ${sign} * ${row}.tokens, ${sign}
    WHERE ${bucket.column === null ? '1 = 1' : `${row}.${bucket.column} IS NOT NULL`} AND (${when})
    ON CONFLICT (scope, subject, hour) DO UPDATE SET ${summed}`
}

/** Copies the calls of one sequence range into the buckets, adding to what an earlier range already put there. */
const copyStatement = (bucket: (typeof buckets)[number]) => {
  const group = bucket.column === null ? `at / ${hourMillis}` : `${bucket.column}, at / ${hourMillis}`

  return `INSERT INTO budget_spend_hours (scope, subject, hour, cost_micros, tokens, calls)
    SELECT '${bucket.scope}', ${bucket.column ?? "''"}, at / ${hourMillis}, SUM(cost_micros), SUM(tokens), COUNT(*)
    FROM budget_spend WHERE seq > ? AND seq <= ?${bucket.column === null ? '' : ` AND ${bucket.column} IS NOT NULL`}
    GROUP BY ${group}
    ON CONFLICT (scope, subject, hour) DO UPDATE SET ${summed}`
}

/** The ledger's writes, in statements a trigger runs: an added call, a corrected or moved one, a removed one. */
const triggers = [
  `CREATE TRIGGER budget_spend_hours_added AFTER INSERT ON budget_spend BEGIN
    ${buckets.map(bucket => bucketStatement({ bucket, row: 'NEW', sign: 1, when: afterTheFill('NEW') })).join(';\n')};
  END`,
  `CREATE TRIGGER budget_spend_hours_changed AFTER UPDATE ON budget_spend BEGIN
    ${buckets
      .flatMap(bucket => [
        bucketStatement({ bucket, row: 'OLD', sign: -1, when: inBuckets('OLD') }),
        bucketStatement({ bucket, row: 'NEW', sign: 1, when: inBuckets('OLD') }),
      ])
      .join(';\n')};
  END`,
  `CREATE TRIGGER budget_spend_hours_removed AFTER DELETE ON budget_spend BEGIN
    ${buckets.map(bucket => bucketStatement({ bucket, row: 'OLD', sign: -1, when: inBuckets('OLD') })).join(';\n')};
  END`,
]

/** Copies the calls of one range of sequences, one transaction with the place it reached. */
const fill = Effect.fn('budgets spend hours fill')(function* (rows: { readonly after: number; readonly upTo: number }) {
  const sql = yield* SqlClient.SqlClient
  const [place] = yield* sql<{ readonly bound: number; readonly filled: number }>`SELECT bound, filled FROM ${sql(fillPlace)}`
  if (place === undefined) return
  const upTo = Math.min(rows.upTo, place.bound)
  if (upTo > rows.after) {
    yield* Effect.forEach(buckets, bucket => sql.unsafe(copyStatement(bucket), [rows.after, upTo]), { discard: true })
    yield* sql`UPDATE ${sql(fillPlace)} SET filled = ${upTo}`
  }
  // Nothing before `bound` is left to copy: what comes after it is the triggers', and the marker has said all it can.
  if (rows.upTo >= place.bound) yield* sql`DELETE FROM ${sql(fillPlace)}`
})

/** The table, the triggers that keep it and the marker of the fill, then the calls the ledger already holds. */
const migration = rewriteInBatches({
  id: '005-spend-hours',
  table: 'budget_spend',
  // A range costs one pass over the buckets per range, so a batch stays well inside the write lock's 100 ms.
  batchSize: 5_000,
  prepare: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* Effect.forEach(
      [
        `CREATE TABLE budget_spend_hours (
          scope TEXT NOT NULL,
          subject TEXT NOT NULL,
          hour INTEGER NOT NULL,
          cost_micros INTEGER NOT NULL,
          tokens INTEGER NOT NULL,
          calls INTEGER NOT NULL,
          PRIMARY KEY (scope, subject, hour)
        ) WITHOUT ROWID`,
        `CREATE TABLE budget_spend_hours_fill (bound INTEGER NOT NULL, filled INTEGER NOT NULL)`,
        // An empty ledger leaves no marker: everything that follows it is the triggers' from its first change.
        `INSERT INTO ${fillPlace} (bound, filled) SELECT MAX(seq), 0 FROM budget_spend HAVING MAX(seq) IS NOT NULL`,
        ...triggers,
      ],
      statement => sql.unsafe(statement),
      { discard: true },
    )
  }),
  rewrite: fill,
})

export class SpendHours {
  static readonly migration: Migration = migration
  static readonly fill = fill
}
