import type { Migration } from '@maocode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * What a swarm leaves outside its run journal: the one landing it made, so `swarm.status` keeps answering after the
 * scratch bookmarks are dropped and a resumed `swarm.land` never moves the base twice. Layers and tasks are read from
 * the bookmarks, the run's children and the workspaces themselves; this row is only the receipt of the single move.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-swarm',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE swarm_landings (
          run_id TEXT PRIMARY KEY,
          base TEXT NOT NULL,
          base_commit TEXT NOT NULL,
          top_commit TEXT NOT NULL,
          top_change_id TEXT NOT NULL,
          landed_commit TEXT NOT NULL,
          review_id TEXT,
          review_thread TEXT,
          read_only_join_run TEXT,
          landed_at INTEGER NOT NULL
        )`,
      ),
    ),
  },
  {
    // What each accepted task actually changed, frozen at acceptance: after `workspaces.stack` rebases a unit onto its
    // predecessor's tip, a live diff from the layer's input would count the predecessor's files as this task's changes.
    id: '002-swarm-acceptance',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE swarm_acceptances (
            run_id TEXT NOT NULL,
            task_key TEXT NOT NULL,
            layer INTEGER NOT NULL,
            input_revision TEXT NOT NULL,
            changed_paths TEXT NOT NULL,
            escaped TEXT NOT NULL,
            accepted_at INTEGER NOT NULL,
            PRIMARY KEY (run_id, task_key)
          )`,
          sql`CREATE TABLE swarm_layers (
            run_id TEXT NOT NULL,
            layer INTEGER NOT NULL,
            top_commit TEXT NOT NULL,
            top_change_id TEXT NOT NULL,
            accepted_at INTEGER NOT NULL,
            PRIMARY KEY (run_id, layer)
          )`,
        ]),
      ),
    ),
  },
]

/** One task's claim as it stood at acceptance: the frozen evidence `swarm.status` reports after the stack rebased it. */
export interface AcceptanceRecord {
  readonly runId: string
  readonly key: string
  readonly layer: number
  readonly inputRevision: string
  readonly changedPaths: ReadonlyArray<{ readonly path: string; readonly previousPath: string | null; readonly status: string }>
  readonly escaped: ReadonlyArray<string>
  readonly acceptedAt: number
}

/** One layer's stacked tip, recorded at acceptance: the next layer's input and what `swarm.status` reads after the drop. */
export interface LayerRecord {
  readonly runId: string
  readonly layer: number
  readonly topCommit: string
  readonly topChangeId: string
  readonly acceptedAt: number
}

const AcceptanceRow = Schema.Struct({
  run_id: Schema.String,
  task_key: Schema.String,
  layer: Schema.Int,
  input_revision: Schema.String,
  changed_paths: Schema.String,
  escaped: Schema.String,
  accepted_at: Schema.Number,
})
const LayerRow = Schema.Struct({
  run_id: Schema.String,
  layer: Schema.Int,
  top_commit: Schema.String,
  top_change_id: Schema.String,
  accepted_at: Schema.Number,
})
const ChangedPath = Schema.Struct({ path: Schema.String, previousPath: Schema.NullOr(Schema.String), status: Schema.String })
const ChangedPathsJson = Schema.fromJsonString(Schema.Array(ChangedPath))
const StringsJson = Schema.fromJsonString(Schema.Array(Schema.String))
const encodePaths = Schema.encodeSync(ChangedPathsJson)
const encodeStrings = Schema.encodeSync(StringsJson)
const decodePaths = Schema.decodeUnknownSync(ChangedPathsJson)
const decodeStrings = Schema.decodeUnknownSync(StringsJson)
const decodeAcceptanceRows = Schema.decodeUnknownEffect(Schema.Array(AcceptanceRow))
const decodeLayerRows = Schema.decodeUnknownEffect(Schema.Array(LayerRow))

const LandingRow = Schema.Struct({
  run_id: Schema.String,
  base: Schema.String,
  base_commit: Schema.String,
  top_commit: Schema.String,
  top_change_id: Schema.String,
  landed_commit: Schema.String,
  review_id: Schema.NullOr(Schema.String),
  review_thread: Schema.NullOr(Schema.String),
  read_only_join_run: Schema.NullOr(Schema.String),
  landed_at: Schema.Number,
})

/** One swarm's landing receipt, as the status reports it. */
export interface LandingRecord {
  readonly runId: string
  readonly base: string
  readonly baseCommit: string
  readonly topCommit: string
  readonly topChangeId: string
  readonly landedCommit: string
  readonly reviewId: string | null
  readonly reviewThread: string | null
  readonly readOnlyJoinRun: string | null
  readonly landedAt: number
}

const toRecord = (row: typeof LandingRow.Type): LandingRecord => ({
  runId: row.run_id,
  base: row.base,
  baseCommit: row.base_commit,
  topCommit: row.top_commit,
  topChangeId: row.top_change_id,
  landedCommit: row.landed_commit,
  reviewId: row.review_id,
  reviewThread: row.review_thread,
  readOnlyJoinRun: row.read_only_join_run,
  landedAt: row.landed_at,
})

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(LandingRow))

export const makeStore = (sql: SqlClient.SqlClient) => {
  /** A run's one landing, if it landed; a resumed `swarm.land` reads it before touching the base. */
  const landingOf = (runId: string) =>
    sql`SELECT * FROM swarm_landings WHERE run_id = ${runId}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(rows => Option.map(Option.fromUndefinedOr(rows[0]), toRecord)),
    )

  /** Records the landing before the scratch bookmarks drop: the row is what a resumed call and a status read. */
  const saveLanding = (record: LandingRecord) =>
    sql`INSERT OR REPLACE INTO swarm_landings (
      run_id, base, base_commit, top_commit, top_change_id, landed_commit, review_id, review_thread, read_only_join_run, landed_at
    ) VALUES (
      ${record.runId}, ${record.base}, ${record.baseCommit}, ${record.topCommit}, ${record.topChangeId},
      ${record.landedCommit}, ${record.reviewId}, ${record.reviewThread}, ${record.readOnlyJoinRun}, ${record.landedAt}
    )`.pipe(Effect.asVoid)

  /** The read-only join's run, recorded once it started, so a resumed call does not start it twice. */
  const setReadOnlyJoin = (runId: string, run: string) => sql`UPDATE swarm_landings SET read_only_join_run = ${run} WHERE run_id = ${runId}`.pipe(Effect.asVoid)

  /** The claims frozen when one task was accepted: read back for a status after the stack moved its workspace. */
  const saveAcceptance = (record: AcceptanceRecord) =>
    sql`INSERT OR REPLACE INTO swarm_acceptances (run_id, task_key, layer, input_revision, changed_paths, escaped, accepted_at)
      VALUES (${record.runId}, ${record.key}, ${record.layer}, ${record.inputRevision}, ${encodePaths(record.changedPaths)}, ${encodeStrings(record.escaped)}, ${record.acceptedAt})`.pipe(
      Effect.asVoid,
    )

  const acceptancesOf = (runId: string) =>
    sql`SELECT * FROM swarm_acceptances WHERE run_id = ${runId}`.pipe(
      Effect.flatMap(decodeAcceptanceRows),
      Effect.map(
        rows =>
          new Map(
            rows.map(row => [
              row.task_key,
              {
                runId: row.run_id,
                key: row.task_key,
                layer: row.layer,
                inputRevision: row.input_revision,
                changedPaths: decodePaths(row.changed_paths),
                escaped: decodeStrings(row.escaped),
                acceptedAt: row.accepted_at,
              } satisfies AcceptanceRecord,
            ]),
          ),
      ),
    )

  /** One accepted layer's stacked tip, so the next layer's input and a post-landing status both know it. */
  const saveLayer = (record: LayerRecord) =>
    sql`INSERT OR REPLACE INTO swarm_layers (run_id, layer, top_commit, top_change_id, accepted_at)
      VALUES (${record.runId}, ${record.layer}, ${record.topCommit}, ${record.topChangeId}, ${record.acceptedAt})`.pipe(Effect.asVoid)

  const layersOf = (runId: string) =>
    sql`SELECT * FROM swarm_layers WHERE run_id = ${runId}`.pipe(
      Effect.flatMap(decodeLayerRows),
      Effect.map(rows => new Map(rows.map(row => [row.layer, row] as const))),
    )

  return { landingOf, saveLanding, setReadOnlyJoin, saveAcceptance, acceptancesOf, saveLayer, layersOf }
}
