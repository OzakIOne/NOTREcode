/**
 * The ledger the totals tests spend on: calls at known times and subjects, and the sums the calls themselves answer.
 * Every test declares its own store, because the hours are kept by triggers on the calls it writes.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeStore, type Store } from '../src/store.ts'

/** Hour-aligned, so a window that starts on it cuts no hour: 2026-01-01T00:00Z. */
export const start = Date.UTC(2026, 0, 1)
export const hourMillis = 3_600_000
/** 25 s apart: about 144 calls an hour, so the one hour a total reads is a small share of the ledger. */
export const perRow = 25_000

export interface Total {
  readonly subject: string
  readonly cost: number
  readonly tokens: number
  readonly calls: number
}

/** Calls over 30 days, on invented threads, projects, agents, triggers and run trees, some with no attribution. */
const seed = (rows: number) => (sql: SqlClient.SqlClient) =>
  sql.unsafe(`
    WITH RECURSIVE spend(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM spend WHERE i < ${rows})
    INSERT INTO budget_spend (at, run_id, root_run, trigger_id, project, thread, participant, agent, model, cost_micros, tokens)
    SELECT ${start} + i * ${perRow}, 'run-' || (i % 400), 'root-' || (i % 40),
      CASE WHEN i % 17 = 0 THEN NULL ELSE 'trigger-' || (i % 3) END,
      CASE WHEN i % 11 = 0 THEN NULL ELSE 'project-' || (i % 4) END,
      'thread-' || (i % 5),
      'agent:' || (i % 3),
      CASE WHEN i % 13 = 0 THEN NULL ELSE 'agent-' || (i % 2) END,
      'model', 100 + (i % 97), 10 + (i % 13)
    FROM spend`)

export const seeded = <A, E>(rows: number, use: (store: Store, sql: SqlClient.SqlClient) => Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    const store = yield* makeStore
    const sql = yield* SqlClient.SqlClient
    yield* seed(rows)(sql)

    return yield* use(store, sql)
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: ':memory:' }))))

/** The old total: every call of the window, summed; a subject of one column, or the whole ledger. */
export const everyRow = (sql: SqlClient.SqlClient, from: number, column: string | null = null, key: string | null = null) =>
  sql.unsafe<Total>(
    `SELECT '' AS subject, COALESCE(SUM(cost_micros), 0) AS cost, COALESCE(SUM(tokens), 0) AS tokens, COUNT(*) AS calls FROM budget_spend
      WHERE at >= ?${column === null || key === null ? '' : ` AND ${column} = ?`}`,
    column === null || key === null ? [from] : [from, key],
  )

/** The scopes a budget counts, and the column of the ledger each one reads. */
export const scopes = [
  { scope: 'installation', column: null },
  { scope: 'project', column: 'project' },
  { scope: 'thread', column: 'thread' },
  { scope: 'agent', column: 'agent' },
  { scope: 'participant', column: 'participant' },
  { scope: 'trigger_id', column: 'trigger_id' },
  { scope: 'root_run', column: 'root_run' },
] as const

/** What one scope adds up to the way `budget_spend_hours` keeps it: one row per subject, its hours summed. */
export const hours = (sql: SqlClient.SqlClient) => (scope: string) =>
  sql.unsafe<Total>(
    `SELECT subject, SUM(cost_micros) AS cost, SUM(tokens) AS tokens, SUM(calls) AS calls FROM budget_spend_hours
      WHERE scope = '${scope}' GROUP BY subject ORDER BY subject`,
  )

/** The same total, summed over the calls themselves. */
export const ledger = (sql: SqlClient.SqlClient) => (column: string | null) =>
  column === null
    ? sql<Total>`SELECT '' AS subject, SUM(cost_micros) AS cost, SUM(tokens) AS tokens, COUNT(*) AS calls FROM budget_spend`
    : sql.unsafe<Total>(
        `SELECT ${column} AS subject, SUM(cost_micros) AS cost, SUM(tokens) AS tokens, COUNT(*) AS calls FROM budget_spend
          WHERE ${column} IS NOT NULL GROUP BY ${column} ORDER BY subject`,
      )
