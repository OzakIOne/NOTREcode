import type { Migration } from '@maocode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { Activity, BacklogFailure, Comment, Item, Principal, Receipt } from './contracts.ts'

/**
 * One row per item holding the whole item as JSON (decoded through the contract on every read), plus the columns the
 * store looks rows up by. Comments, activity and receipts are their own tables so they grow without rewriting the item.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-backlog',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE backlog_items (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            ext_source TEXT,
            ext_key TEXT,
            updated_at INTEGER NOT NULL
          )`,
          sql`CREATE UNIQUE INDEX backlog_items_by_external ON backlog_items (ext_source, ext_key) WHERE ext_source IS NOT NULL`,
          sql`CREATE TABLE backlog_links (item TEXT NOT NULL, type TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (type, target, item))`,
          sql`CREATE TABLE backlog_comments (
            id TEXT PRIMARY KEY,
            item TEXT NOT NULL,
            author TEXT NOT NULL,
            body TEXT NOT NULL,
            at INTEGER NOT NULL,
            external_id TEXT
          )`,
          sql`CREATE INDEX backlog_comments_by_item ON backlog_comments (item, at)`,
          sql`CREATE TABLE backlog_activity (
            id TEXT PRIMARY KEY,
            item TEXT NOT NULL,
            at INTEGER NOT NULL,
            actor TEXT NOT NULL,
            kind TEXT NOT NULL,
            text TEXT NOT NULL
          )`,
          sql`CREATE INDEX backlog_activity_by_item ON backlog_activity (item, at)`,
          sql`CREATE TABLE backlog_receipts (
            run_id TEXT PRIMARY KEY,
            item TEXT NOT NULL,
            thread_id TEXT NOT NULL,
            calls INTEGER NOT NULL,
            input_tokens INTEGER NOT NULL,
            output_tokens INTEGER NOT NULL,
            cost_micros INTEGER NOT NULL,
            at INTEGER NOT NULL
          )`,
          sql`CREATE TABLE backlog_sources (id TEXT PRIMARY KEY, last_sync INTEGER, last_error TEXT)`,
        ]),
      ),
    ),
  },
  {
    // The attributed branch of the done rule names the person the actor acted for, and why (`backlog.done`).
    id: '002-backlog-activity-attribution',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all([sql`ALTER TABLE backlog_activity ADD COLUMN on_behalf_of TEXT`, sql`ALTER TABLE backlog_activity ADD COLUMN reason TEXT`], {
        discard: true,
      }),
    ),
  },
]

const ItemJson = Schema.fromJsonString(Item)
const PrincipalJson = Schema.fromJsonString(Principal)
const decodeItem = Schema.decodeUnknownEffect(ItemJson)
const encodeItem = Schema.encodeEffect(ItemJson)
const decodePrincipal = Schema.decodeUnknownEffect(PrincipalJson)
const encodePrincipal = Schema.encodeEffect(PrincipalJson)

const DataRow = Schema.Struct({ data: Schema.String })
const CommentRow = Schema.Struct({
  id: Schema.String,
  item: Schema.String,
  author: Schema.String,
  body: Schema.String,
  at: Schema.Number,
  external_id: Schema.NullOr(Schema.String),
})
const ActivityRow = Schema.Struct({
  id: Schema.String,
  item: Schema.String,
  at: Schema.Number,
  actor: Schema.String,
  kind: Schema.String,
  text: Schema.String,
  on_behalf_of: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
})
const ReceiptRow = Schema.Struct({
  run_id: Schema.String,
  item: Schema.String,
  thread_id: Schema.String,
  calls: Schema.Number,
  input_tokens: Schema.Number,
  output_tokens: Schema.Number,
  cost_micros: Schema.Number,
  at: Schema.Number,
})
const SourceRow = Schema.Struct({ id: Schema.String, last_sync: Schema.NullOr(Schema.Number), last_error: Schema.NullOr(Schema.String) })
const IdRow = Schema.Struct({ item: Schema.String })

const failure = (cause: { readonly message: string }) =>
  new BacklogFailure({
    message: `the backlog could not be read or written: ${cause.message}`,
    hint: 'check that the SQLite database under NOTRECODE_HOME is writable and not locked by another process, then retry; nothing was changed',
  })

export type Store = ReturnType<typeof makeStore>

export const makeStore = (sql: SqlClient.SqlClient) => {
  const rows = <S extends Schema.Top>(schema: S) => Schema.decodeUnknownEffect(Schema.Array(schema))
  const items = (data: ReadonlyArray<{ readonly data: string }>) => Effect.forEach(data, row => decodeItem(row.data))

  const toComment = (row: typeof CommentRow.Type) =>
    Effect.map(decodePrincipal(row.author), (author): Comment => ({
      id: row.id,
      item: row.item,
      author,
      body: row.body,
      at: row.at,
      externalId: row.external_id,
    }))

  return {
    all: () => sql`SELECT data FROM backlog_items`.pipe(Effect.flatMap(rows(DataRow)), Effect.flatMap(items), Effect.mapError(failure)),

    find: (id: string) =>
      sql`SELECT data FROM backlog_items WHERE id = ${id}`.pipe(
        Effect.flatMap(rows(DataRow)),
        Effect.flatMap(items),
        Effect.map(found => Option.fromNullishOr(found[0])),
        Effect.mapError(failure),
      ),

    byExternal: (source: string, key: string) =>
      sql`SELECT data FROM backlog_items WHERE ext_source = ${source} AND ext_key = ${key}`.pipe(
        Effect.flatMap(rows(DataRow)),
        Effect.flatMap(items),
        Effect.map(found => Option.fromNullishOr(found[0])),
        Effect.mapError(failure),
      ),

    /** Items linking to a thread, run, review or workspace. */
    byLink: (type: string, target: string) =>
      sql`SELECT i.data FROM backlog_links l JOIN backlog_items i ON i.id = l.item WHERE l.type = ${type} AND l.target = ${target}`.pipe(
        Effect.flatMap(rows(DataRow)),
        Effect.flatMap(items),
        Effect.mapError(failure),
      ),

    ids: () =>
      sql`SELECT id AS item FROM backlog_items`.pipe(
        Effect.flatMap(rows(IdRow)),
        Effect.map(found => new Set(found.map(row => row.item))),
        Effect.mapError(failure),
      ),

    put: (item: Item) =>
      Effect.gen(function* () {
        const data = yield* encodeItem(item)
        yield* sql`INSERT INTO backlog_items (id, data, ext_source, ext_key, updated_at)
          VALUES (${item.id}, ${data}, ${item.external?.source ?? null}, ${item.external?.key ?? null}, ${item.updatedAt})
          ON CONFLICT (id) DO UPDATE SET data = excluded.data, ext_source = excluded.ext_source, ext_key = excluded.ext_key, updated_at = excluded.updated_at`
        yield* sql`DELETE FROM backlog_links WHERE item = ${item.id}`
        yield* Effect.forEach(
          item.links,
          link => sql`INSERT OR IGNORE INTO backlog_links (item, type, target) VALUES (${item.id}, ${link.type}, ${link.target})`,
          { discard: true },
        )
      }).pipe(sql.withTransaction, Effect.mapError(failure)),

    remove: (id: string) =>
      Effect.all(
        [
          sql`DELETE FROM backlog_items WHERE id = ${id}`,
          sql`DELETE FROM backlog_links WHERE item = ${id}`,
          sql`DELETE FROM backlog_comments WHERE item = ${id}`,
          sql`DELETE FROM backlog_activity WHERE item = ${id}`,
          sql`DELETE FROM backlog_receipts WHERE item = ${id}`,
        ],
        { discard: true },
      ).pipe(sql.withTransaction, Effect.mapError(failure)),

    addComment: (comment: Comment) =>
      Effect.flatMap(
        encodePrincipal(comment.author),
        author =>
          sql`INSERT INTO backlog_comments (id, item, author, body, at, external_id)
            VALUES (${comment.id}, ${comment.item}, ${author}, ${comment.body}, ${comment.at}, ${comment.externalId})`,
      ).pipe(Effect.asVoid, Effect.mapError(failure)),

    setCommentExternal: (id: string, externalId: string) =>
      sql`UPDATE backlog_comments SET external_id = ${externalId} WHERE id = ${id}`.pipe(Effect.asVoid, Effect.mapError(failure)),

    comments: (item: string) =>
      sql`SELECT id, item, author, body, at, external_id FROM backlog_comments WHERE item = ${item} ORDER BY at ASC, id ASC`.pipe(
        Effect.flatMap(rows(CommentRow)),
        Effect.flatMap(found => Effect.forEach(found, toComment)),
        Effect.mapError(failure),
      ),

    addActivity: (activity: Activity) =>
      Effect.flatMap(encodePrincipal(activity.actor), actor =>
        Effect.flatMap(
          activity.onBehalfOf === null || activity.onBehalfOf === undefined ? Effect.succeed(null) : encodePrincipal(activity.onBehalfOf),
          behalf =>
            sql`INSERT INTO backlog_activity (id, item, at, actor, kind, text, on_behalf_of, reason)
              VALUES (${activity.id}, ${activity.item}, ${activity.at}, ${actor}, ${activity.kind}, ${activity.text}, ${behalf}, ${activity.reason ?? null})`,
        ),
      ).pipe(Effect.asVoid, Effect.mapError(failure)),

    activity: (item: string) =>
      sql`SELECT id, item, at, actor, kind, text, on_behalf_of, reason FROM backlog_activity WHERE item = ${item} ORDER BY at ASC, id ASC`.pipe(
        Effect.flatMap(rows(ActivityRow)),
        Effect.flatMap(found =>
          Effect.forEach(found, row =>
            Effect.flatMap(decodePrincipal(row.actor), actor =>
              Effect.flatMap(row.on_behalf_of === null ? Effect.succeed(null) : decodePrincipal(row.on_behalf_of), onBehalfOf =>
                Schema.decodeUnknownEffect(Activity)({
                  id: row.id,
                  item: row.item,
                  at: row.at,
                  actor,
                  kind: row.kind,
                  text: row.text,
                  onBehalfOf,
                  reason: row.reason,
                }),
              ),
            ),
          ),
        ),
        Effect.mapError(failure),
      ),

    putReceipt: (receipt: Receipt) =>
      sql`INSERT INTO backlog_receipts (run_id, item, thread_id, calls, input_tokens, output_tokens, cost_micros, at)
        VALUES (${receipt.runId}, ${receipt.item}, ${receipt.threadId}, ${receipt.calls}, ${receipt.inputTokens}, ${receipt.outputTokens}, ${receipt.costMicros}, ${receipt.at})
        ON CONFLICT (run_id) DO UPDATE SET calls = excluded.calls, input_tokens = excluded.input_tokens,
          output_tokens = excluded.output_tokens, cost_micros = excluded.cost_micros, at = excluded.at`.pipe(Effect.asVoid, Effect.mapError(failure)),

    receipts: (item: string) =>
      sql`SELECT run_id, item, thread_id, calls, input_tokens, output_tokens, cost_micros, at FROM backlog_receipts WHERE item = ${item} ORDER BY at ASC`.pipe(
        Effect.flatMap(rows(ReceiptRow)),
        Effect.map(found =>
          found.map((row): Receipt => ({
            item: row.item,
            runId: row.run_id,
            threadId: row.thread_id,
            calls: row.calls,
            inputTokens: row.input_tokens,
            outputTokens: row.output_tokens,
            costMicros: row.cost_micros,
            at: row.at,
          })),
        ),
        Effect.mapError(failure),
      ),

    sourceState: () =>
      sql`SELECT id, last_sync, last_error FROM backlog_sources`.pipe(
        Effect.flatMap(rows(SourceRow)),
        Effect.map(found => new Map(found.map(row => [row.id, row]))),
        Effect.mapError(failure),
      ),

    recordSync: (source: string, at: number, error: string | null) =>
      sql`INSERT INTO backlog_sources (id, last_sync, last_error) VALUES (${source}, ${at}, ${error})
        ON CONFLICT (id) DO UPDATE SET last_sync = excluded.last_sync, last_error = excluded.last_error`.pipe(Effect.asVoid, Effect.mapError(failure)),
  }
}
